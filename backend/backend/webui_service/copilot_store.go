// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

package webui_service

// The copilot's conversations, kept by the NMS (operator 2026-12-08: "the full chat and history, enterprise grade"):
// each user's own, every admin reads all, kept until deleted. Two collections in the NMS database, beside the user
// accounts:
//
//	webconsoleData.copilot.conversations  one per conversation: owner, title, when, how many questions and changes
//	webconsoleData.copilot.messages       each question and each answer: the steps, the answer, every proposed fix
//	                                      and what became of it (who confirmed or dismissed it, when, the result)
//	webconsoleData.copilot.deletions      who deleted which conversation and when (never its content)
//
// Nothing secret is kept: a SIM key or OPc (32 hex digits or more) and the value after password, secret, token, API key
// or OPc are hidden before anything is written, in the text and in a fix's arguments. The page text a question goes
// with is never kept, only the page's name and path.

import (
	"context"
	"fmt"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/TOSSI-Foundation/tossi-nms/dbadapter"
	"github.com/TOSSI-Foundation/tossi-nms/backend/factory"
	"go.mongodb.org/mongo-driver/bson"
	"go.mongodb.org/mongo-driver/mongo"
	"go.mongodb.org/mongo-driver/mongo/options"
)

const (
	chatConvColl = "webconsoleData.copilot.conversations"
	chatMsgColl  = "webconsoleData.copilot.messages"
	chatDelColl  = "webconsoleData.copilot.deletions"
)

type chatConv struct {
	ID    string `bson:"_id" json:"id"`
	Owner string `bson:"owner" json:"owner"`
	Title string `bson:"title" json:"title"`
	// a title its owner gave: the first question no longer names it
	TitleSet  bool     `bson:"title_set" json:"title_set"`
	Pinned    bool     `bson:"pinned" json:"pinned"`
	Created   int64    `bson:"created" json:"created"` // epoch ms
	Updated   int64    `bson:"updated" json:"updated"`
	Questions int      `bson:"questions" json:"questions"`
	Changes   int      `bson:"changes" json:"changes"` // fixes confirmed, and fixes made by itself, that went through
	Pages     []string `bson:"pages" json:"pages"`     // the pages it was asked from, the first ten
	Running   bool     `bson:"running" json:"running"`
	Imported  bool     `bson:"imported,omitempty" json:"imported,omitempty"`
}

type chatMsg struct {
	ID    string `bson:"_id" json:"id"`
	Conv  string `bson:"conversation" json:"conversation"`
	Owner string `bson:"owner" json:"-"`
	Seq   int64  `bson:"seq" json:"-"`
	Role  string `bson:"role" json:"role"` // user | assistant
	Text  string `bson:"text" json:"text"`
	At    int64  `bson:"at" json:"at"`
	Page  string `bson:"page,omitempty" json:"page,omitempty"` // the page's name, as the panel says "on <page>"
	Path  string `bson:"path,omitempty" json:"path,omitempty"`
	Turn  string `bson:"turn,omitempty" json:"turn,omitempty"`
	// an answer: running | done | failed | interrupted
	State    string                    `bson:"state,omitempty" json:"state,omitempty"`
	View     map[string]any            `bson:"view,omitempty" json:"view,omitempty"`
	Failed   map[string]any            `bson:"failed,omitempty" json:"failed,omitempty"`
	Decided  map[string]map[string]any `bson:"decided,omitempty" json:"decided,omitempty"`
	Feedback map[string]any            `bson:"feedback,omitempty" json:"feedback,omitempty"`
}

type chatQuery struct {
	Owner    string // "" = every owner (admins only)
	Q        string // words in the title, a question or an answer
	From, To int64  // epoch ms, by last activity
	Changes  bool   // only those that changed something
	Pinned   *bool
	Before   int64 // the page after: last activity before this
	BeforeID string
	Limit    int
}

type chatStore interface {
	Conv(ctx context.Context, id string) (*chatConv, error) // nil, nil: no such conversation
	PutConv(ctx context.Context, c *chatConv) error
	Msg(ctx context.Context, id string) (*chatMsg, error)
	Msgs(ctx context.Context, conv string) ([]chatMsg, error) // in order
	PutMsg(ctx context.Context, m *chatMsg) error
	List(ctx context.Context, q chatQuery) ([]chatConv, error) // the latest activity first
	Owners(ctx context.Context) ([]string, error)
	Delete(ctx context.Context, id string) error
	Running(ctx context.Context) ([]chatMsg, error) // answers still being followed
	LogDeletion(ctx context.Context, rec map[string]any) error
}

// ---- what is never kept ----

var (
	chatSecretHex = regexp.MustCompile(`\b[0-9a-fA-F]{32,}\b`)
	chatSecretKV  = regexp.MustCompile(`(?i)\b(password|passwd|passphrase|secret|token|api[ _-]?key|opc)(\s*[:=]\s*|\s+is\s+)("[^"]*"|'[^']*'|\S+)`)
	chatSecretKey = regexp.MustCompile(`(?i)pass|secret|token|api_?key|^opc$|^k$|^ki$`)
)

func redact(s string) string {
	s = chatSecretHex.ReplaceAllString(s, "[hidden]")
	return chatSecretKV.ReplaceAllString(s, "$1$2[hidden]")
}

// redactAny: every string in a value hidden as redact does, and the whole value of a key that names a secret
func redactAny(v any) any {
	switch x := v.(type) {
	case string:
		return redact(x)
	case map[string]any:
		out := make(map[string]any, len(x))
		for k, e := range x {
			if _, isStr := e.(string); isStr && chatSecretKey.MatchString(k) {
				out[k] = "[hidden]"
				continue
			}
			out[k] = redactAny(e)
		}
		return out
	case []any:
		out := make([]any, len(x))
		for i, e := range x {
			out[i] = redactAny(e)
		}
		return out
	default:
		return v
	}
}

func clipText(s string, n int) string {
	if len(s) <= n {
		return s
	}
	return s[:n] + "…"
}

// titleOf: a conversation's name, from its first question: its first line, cut at a word near 80 characters
func titleOf(q string) string {
	q = strings.TrimSpace(strings.SplitN(redact(q), "\n", 2)[0])
	if len([]rune(q)) <= 80 {
		return q
	}
	r := []rune(q)[:80]
	if i := strings.LastIndex(string(r), " "); i > 40 {
		return string(r)[:i] + "…"
	}
	return string(r) + "…"
}

func nowMs() int64 { return time.Now().UnixMilli() }

// ---- the NMS database ----

type mongoChatStore struct {
	db   *mongo.Database
	once sync.Once
}

// chatStoreNow: the store when the NMS database is there (it is when sign-in is on), else nil: the copilot still
// answers, its conversations are only not kept. Tests set chatStoreOverride.
var (
	chatStoreOverride chatStore
	chatStoreMu       sync.Mutex
	chatStoreCached   *mongoChatStore
)

func chatStoreNow() chatStore {
	if chatStoreOverride != nil {
		return chatStoreOverride
	}
	chatStoreMu.Lock()
	defer chatStoreMu.Unlock()
	if chatStoreCached != nil {
		return chatStoreCached
	}
	c, ok := dbadapter.WebuiDBClient.(*dbadapter.MongoDBClient)
	if !ok || c == nil || c.Client == nil || factory.WebUIConfig == nil || factory.WebUIConfig.Configuration == nil ||
		factory.WebUIConfig.Configuration.Mongodb == nil || factory.WebUIConfig.Configuration.Mongodb.WebuiDBName == "" {
		return nil
	}
	chatStoreCached = &mongoChatStore{db: c.Client.Database(factory.WebUIConfig.Configuration.Mongodb.WebuiDBName)}
	return chatStoreCached
}

func (s *mongoChatStore) indexes(ctx context.Context) {
	s.once.Do(func() {
		_, _ = s.db.Collection(chatConvColl).Indexes().CreateMany(ctx, []mongo.IndexModel{
			{Keys: bson.D{{Key: "owner", Value: 1}, {Key: "updated", Value: -1}}},
			{Keys: bson.D{{Key: "updated", Value: -1}}},
		})
		_, _ = s.db.Collection(chatMsgColl).Indexes().CreateMany(ctx, []mongo.IndexModel{
			{Keys: bson.D{{Key: "conversation", Value: 1}, {Key: "seq", Value: 1}}},
			{Keys: bson.D{{Key: "state", Value: 1}}},
			{Keys: bson.D{{Key: "owner", Value: 1}}},
		})
	})
}

func (s *mongoChatStore) Conv(ctx context.Context, id string) (*chatConv, error) {
	s.indexes(ctx)
	var c chatConv
	err := s.db.Collection(chatConvColl).FindOne(ctx, bson.M{"_id": id}).Decode(&c)
	if err == mongo.ErrNoDocuments {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &c, nil
}

func (s *mongoChatStore) PutConv(ctx context.Context, c *chatConv) error {
	_, err := s.db.Collection(chatConvColl).ReplaceOne(ctx, bson.M{"_id": c.ID}, c, options.Replace().SetUpsert(true))
	return err
}

func (s *mongoChatStore) Msg(ctx context.Context, id string) (*chatMsg, error) {
	var m chatMsg
	err := s.db.Collection(chatMsgColl).FindOne(ctx, bson.M{"_id": id}).Decode(&m)
	if err == mongo.ErrNoDocuments {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &m, nil
}

func (s *mongoChatStore) Msgs(ctx context.Context, conv string) ([]chatMsg, error) {
	cur, err := s.db.Collection(chatMsgColl).Find(ctx, bson.M{"conversation": conv}, options.Find().SetSort(bson.D{{Key: "seq", Value: 1}}))
	if err != nil {
		return nil, err
	}
	out := []chatMsg{}
	return out, cur.All(ctx, &out)
}

func (s *mongoChatStore) PutMsg(ctx context.Context, m *chatMsg) error {
	_, err := s.db.Collection(chatMsgColl).ReplaceOne(ctx, bson.M{"_id": m.ID}, m, options.Replace().SetUpsert(true))
	return err
}

func (s *mongoChatStore) List(ctx context.Context, q chatQuery) ([]chatConv, error) {
	s.indexes(ctx)
	f := bson.M{}
	if q.Owner != "" {
		f["owner"] = q.Owner
	}
	if q.Changes {
		f["changes"] = bson.M{"$gt": 0}
	}
	if q.Pinned != nil {
		f["pinned"] = *q.Pinned
	}
	upd := bson.M{}
	if q.From > 0 {
		upd["$gte"] = q.From
	}
	if q.To > 0 {
		upd["$lt"] = q.To
	}
	if len(upd) > 0 {
		f["updated"] = upd
	}
	if q.Before > 0 {
		f["$and"] = bson.A{bson.M{"$or": bson.A{
			bson.M{"updated": bson.M{"$lt": q.Before}},
			bson.M{"updated": q.Before, "_id": bson.M{"$lt": q.BeforeID}},
		}}}
	}
	if q.Q != "" {
		// ponytail: a case-blind scan of titles and messages; fine for an NMS's thousands of conversations, a text
		// index when it is not
		rx := bson.M{"$regex": regexp.QuoteMeta(q.Q), "$options": "i"}
		mf := bson.M{"text": rx}
		if q.Owner != "" {
			mf["owner"] = q.Owner
		}
		ids, err := s.db.Collection(chatMsgColl).Distinct(ctx, "conversation", mf)
		if err != nil {
			return nil, err
		}
		or := bson.A{bson.M{"title": rx}}
		if len(ids) > 0 {
			or = append(or, bson.M{"_id": bson.M{"$in": ids}})
		}
		f["$or"] = or
	}
	opts := options.Find().SetSort(bson.D{{Key: "updated", Value: -1}, {Key: "_id", Value: -1}})
	if q.Limit > 0 {
		opts.SetLimit(int64(q.Limit))
	}
	cur, err := s.db.Collection(chatConvColl).Find(ctx, f, opts)
	if err != nil {
		return nil, err
	}
	out := []chatConv{}
	return out, cur.All(ctx, &out)
}

func (s *mongoChatStore) Owners(ctx context.Context) ([]string, error) {
	vs, err := s.db.Collection(chatConvColl).Distinct(ctx, "owner", bson.M{})
	if err != nil {
		return nil, err
	}
	out := []string{}
	for _, v := range vs {
		out = append(out, fmt.Sprint(v))
	}
	sort.Strings(out)
	return out, nil
}

func (s *mongoChatStore) Delete(ctx context.Context, id string) error {
	if _, err := s.db.Collection(chatMsgColl).DeleteMany(ctx, bson.M{"conversation": id}); err != nil {
		return err
	}
	_, err := s.db.Collection(chatConvColl).DeleteOne(ctx, bson.M{"_id": id})
	return err
}

func (s *mongoChatStore) Running(ctx context.Context) ([]chatMsg, error) {
	cur, err := s.db.Collection(chatMsgColl).Find(ctx, bson.M{"state": "running"})
	if err != nil {
		return nil, err
	}
	out := []chatMsg{}
	return out, cur.All(ctx, &out)
}

func (s *mongoChatStore) LogDeletion(ctx context.Context, rec map[string]any) error {
	_, err := s.db.Collection(chatDelColl).InsertOne(ctx, rec)
	return err
}

// ---- in memory: the tests' store ----

type memChatStore struct {
	mu    sync.Mutex
	convs map[string]chatConv
	msgs  map[string]chatMsg
	dels  []map[string]any
}

func newMemChatStore() *memChatStore {
	return &memChatStore{convs: map[string]chatConv{}, msgs: map[string]chatMsg{}}
}

func (s *memChatStore) Conv(_ context.Context, id string) (*chatConv, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	c, ok := s.convs[id]
	if !ok {
		return nil, nil
	}
	return &c, nil
}

func (s *memChatStore) PutConv(_ context.Context, c *chatConv) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.convs[c.ID] = *c
	return nil
}

func (s *memChatStore) Msg(_ context.Context, id string) (*chatMsg, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	m, ok := s.msgs[id]
	if !ok {
		return nil, nil
	}
	return &m, nil
}

func (s *memChatStore) Msgs(_ context.Context, conv string) ([]chatMsg, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := []chatMsg{}
	for _, m := range s.msgs {
		if m.Conv == conv {
			out = append(out, m)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Seq < out[j].Seq })
	return out, nil
}

func (s *memChatStore) PutMsg(_ context.Context, m *chatMsg) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.msgs[m.ID] = *m
	return nil
}

func (s *memChatStore) List(_ context.Context, q chatQuery) ([]chatConv, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := []chatConv{}
	for _, c := range s.convs {
		if q.Owner != "" && c.Owner != q.Owner || q.Changes && c.Changes == 0 || q.Pinned != nil && c.Pinned != *q.Pinned ||
			q.From > 0 && c.Updated < q.From || q.To > 0 && c.Updated >= q.To ||
			q.Before > 0 && !(c.Updated < q.Before || c.Updated == q.Before && c.ID < q.BeforeID) {
			continue
		}
		if q.Q != "" {
			hit := strings.Contains(strings.ToLower(c.Title), strings.ToLower(q.Q))
			for _, m := range s.msgs {
				if m.Conv == c.ID && strings.Contains(strings.ToLower(m.Text), strings.ToLower(q.Q)) {
					hit = true
				}
			}
			if !hit {
				continue
			}
		}
		out = append(out, c)
	}
	sort.Slice(out, func(i, j int) bool {
		return out[i].Updated > out[j].Updated || out[i].Updated == out[j].Updated && out[i].ID > out[j].ID
	})
	if q.Limit > 0 && len(out) > q.Limit {
		out = out[:q.Limit]
	}
	return out, nil
}

func (s *memChatStore) Owners(_ context.Context) ([]string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	seen := map[string]bool{}
	out := []string{}
	for _, c := range s.convs {
		if !seen[c.Owner] {
			seen[c.Owner] = true
			out = append(out, c.Owner)
		}
	}
	sort.Strings(out)
	return out, nil
}

func (s *memChatStore) Delete(_ context.Context, id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.convs, id)
	for k, m := range s.msgs {
		if m.Conv == id {
			delete(s.msgs, k)
		}
	}
	return nil
}

func (s *memChatStore) Running(_ context.Context) ([]chatMsg, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := []chatMsg{}
	for _, m := range s.msgs {
		if m.State == "running" {
			out = append(out, m)
		}
	}
	return out, nil
}

func (s *memChatStore) LogDeletion(_ context.Context, rec map[string]any) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.dels = append(s.dels, rec)
	return nil
}
