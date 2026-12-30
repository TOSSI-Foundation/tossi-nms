// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

package webui_service

// The copilot's conversations, kept (copilot_store.go has what is kept and where). This NMS writes them: each question
// as it is asked, each answer as TOSSI Agents give it, followed here to its end whether or not a browser still looks
// (an answer started before the NMS restarted is followed again, or marked interrupted). The model's earlier turns come
// from here, not from the browser. Who may do what (operator 2026-12-08):
//
//	read      their own conversations; an admin, everyone's
//	continue  their own only
//	rename, pin   their own
//	delete    their own; an admin, any (each deletion is logged: who, which, when; never what was said)
//	kept      until deleted
//
//	GET    /api/copilot/conversations            ?q= &owner= (admins) &from= &to= &changes=1 &before= &before_id= &limit=
//	GET    /api/copilot/conversations/:id        the conversation and every message
//	PATCH  /api/copilot/conversations/:id        {title?, pinned?}
//	DELETE /api/copilot/conversations/:id
//	GET    /api/copilot/conversations/:id/export ?format=md|json
//	POST   /api/copilot/import                   {session, messages}: a conversation an earlier NMS kept in the browser
//	POST   /api/copilot/dismiss                  {session, message, proposal}
//	POST   /api/copilot/feedback                 {session, message, up: true|false|null, note?}

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
)

var chatID = regexp.MustCompile(`^[A-Za-z0-9-]{8,64}$`)

// chatPoll: how often an answer is read from TOSSI Agents while it runs (the tests make it short)
var chatPoll = 1500 * time.Millisecond

const (
	chatTurnMax  = 30 * time.Minute // TOSSI Agents keep a turn 30 min
	chatDownMax  = 2 * time.Minute  // TOSSI Agents not answering this long: the answer is marked interrupted
	chatHistoryN = 10               // the earlier messages the model reads
	chatPageSize = 30
)

type chatHistory struct {
	poll    time.Duration
	mu      sync.Mutex // one writer at a time for a conversation's counters
	follows map[string]bool
}

func newChatHistory() *chatHistory { return &chatHistory{poll: chatPoll, follows: map[string]bool{}} }

func newChatID() string {
	b := make([]byte, 16)
	_, _ = rand.Read(b)
	h := hex.EncodeToString(b)
	return h[:8] + "-" + h[8:12] + "-" + h[12:16] + "-" + h[16:20] + "-" + h[20:]
}

func ctxS(s int) (context.Context, context.CancelFunc) {
	return context.WithTimeout(context.Background(), time.Duration(s)*time.Second)
}

// seq: a message's place in its conversation (the question before its answer, both after everything earlier)
var (
	seqMu   sync.Mutex
	seqLast int64
)

func nextSeq() int64 {
	seqMu.Lock()
	defer seqMu.Unlock()
	n := time.Now().UnixNano()
	if n <= seqLast {
		n = seqLast + 1
	}
	seqLast = n
	return n
}

// turnHistory: the model's earlier turns, from the kept conversation
func turnHistory(msgs []chatMsg) []any {
	out := []any{}
	for _, m := range msgs {
		if m.Failed != nil || m.Text == "" || m.State == "running" {
			continue
		}
		out = append(out, map[string]any{"role": m.Role, "content": clipText(m.Text, 2400)})
	}
	if len(out) > chatHistoryN {
		out = out[len(out)-chatHistoryN:]
	}
	return out
}

// begin: a question asked in a conversation (made when new), kept before it is answered. ok false: the conversation is
// another user's.
func (h *chatHistory) begin(st chatStore, convID, owner, text, page, path string) (conv *chatConv, msgs []chatMsg, q *chatMsg, mine bool, err error) {
	ctx, cancel := ctxS(10)
	defer cancel()
	h.mu.Lock()
	defer h.mu.Unlock()
	conv, err = st.Conv(ctx, convID)
	if err != nil {
		return nil, nil, nil, true, err
	}
	now := nowMs()
	if conv == nil {
		conv = &chatConv{ID: convID, Owner: owner, Title: titleOf(text), Created: now, Pages: []string{}}
	} else if conv.Owner != owner {
		return nil, nil, nil, false, nil
	} else if msgs, err = st.Msgs(ctx, convID); err != nil {
		return nil, nil, nil, true, err
	}
	if conv.Title == "" && !conv.TitleSet {
		conv.Title = titleOf(text)
	}
	conv.Updated, conv.Running = now, true
	conv.Questions++
	if page != "" && len(conv.Pages) < 10 && !contains(conv.Pages, page) {
		conv.Pages = append(conv.Pages, page)
	}
	if err = st.PutConv(ctx, conv); err != nil {
		return nil, nil, nil, true, err
	}
	q = &chatMsg{ID: newChatID(), Conv: convID, Owner: owner, Seq: nextSeq(), Role: "user", Text: clipText(redact(text), 20000),
		At: now, Page: clipText(page, 120), Path: clipText(path, 200)}
	return conv, msgs, q, true, st.PutMsg(ctx, q)
}

func contains(xs []string, s string) bool {
	for _, x := range xs {
		if x == s {
			return true
		}
	}
	return false
}

// answer: an answer kept as it stands (state running, done, failed or interrupted)
func (h *chatHistory) answer(st chatStore, m *chatMsg) {
	ctx, cancel := ctxS(10)
	defer cancel()
	if m.View != nil {
		m.View = redactAny(m.View).(map[string]any)
	}
	m.Text = clipText(redact(m.Text), 20000)
	if err := st.PutMsg(ctx, m); err != nil {
		log.Printf("copilot: an answer was not kept: %v", err)
	}
	if m.State == "running" {
		return
	}
	// the conversation: no longer running; the fixes it made by itself that went through
	h.mu.Lock()
	defer h.mu.Unlock()
	c, err := st.Conv(ctx, m.Conv)
	if err != nil || c == nil {
		return
	}
	c.Running, c.Updated = false, nowMs()
	if steps, _ := m.View["steps"].([]any); steps != nil {
		for _, s := range steps {
			if x, _ := s.(map[string]any); x["kind"] == "auto" && x["state"] == "ok" {
				c.Changes++
			}
		}
	}
	_ = st.PutConv(ctx, c)
}

func (h *chatHistory) saved(turn string) {
	for end := time.Now().Add(5 * time.Second); time.Now().Before(end); time.Sleep(50 * time.Millisecond) {
		h.mu.Lock()
		following := h.follows[turn]
		h.mu.Unlock()
		if !following {
			return
		}
	}
}

// follow: an answer read from TOSSI Agents until it ends, kept at each change, whether or not a browser still looks
func (h *chatHistory) follow(st chatStore, m chatMsg) {
	h.mu.Lock()
	if h.follows[m.Turn] {
		h.mu.Unlock()
		return
	}
	h.follows[m.Turn] = true
	h.mu.Unlock()
	defer func() {
		h.mu.Lock()
		delete(h.follows, m.Turn)
		h.mu.Unlock()
	}()
	end := time.UnixMilli(m.At).Add(chatTurnMax)
	last, down := "", time.Time{}
	for time.Now().Before(end) {
		time.Sleep(h.poll)
		ctx, cancel := ctxS(15)
		code, v, err := agentsCall(ctx, http.MethodGet, "/api/v1/agents/copilot/turn/"+m.Turn, nil)
		cancel()
		if err == nil && code == http.StatusNotFound {
			m.State, m.Failed = "interrupted", map[string]any{"code": "gone", "error": "TOSSI Agents restarted before this answer was finished: ask again"}
			h.answer(st, &m)
			return
		}
		if err != nil || code != http.StatusOK || v == nil {
			if down.IsZero() {
				down = time.Now()
			} else if time.Since(down) > chatDownMax {
				m.State, m.Failed = "interrupted", map[string]any{"code": "agents-down", "error": "TOSSI Agents stopped answering before this answer was finished"}
				h.answer(st, &m)
				return
			}
			continue
		}
		down = time.Time{}
		nmsProposals(v)
		delete(v, "ok")
		b, _ := json.Marshal(v)
		state, _ := v["state"].(string)
		if string(b) == last && state == "running" {
			continue
		}
		last = string(b)
		m.View = v
		if state == "running" {
			m.State = "running"
			h.answer(st, &m)
			continue
		}
		m.State = "done"
		m.Text, _ = v["answer"].(string)
		if state == "failed" {
			m.State = "failed"
			e, _ := v["error"].(string)
			if e == "" {
				e = "the copilot stopped"
			}
			m.Failed = map[string]any{"error": e}
			if m.Text == "" {
				m.Text = e
			}
		}
		h.answer(st, &m)
		return
	}
	m.State, m.Failed = "interrupted", map[string]any{"code": "timeout", "error": "No answer within 30 minutes"}
	h.answer(st, &m)
}

// recover: the answers that were being followed when this NMS stopped, followed again (or marked interrupted)
func (h *chatHistory) recoverRunning() {
	for i := 0; i < 60; i++ { // the NMS database may connect a little after the routes are set
		if st := chatStoreNow(); st != nil {
			ctx, cancel := ctxS(15)
			ms, err := st.Running(ctx)
			cancel()
			if err == nil {
				for _, m := range ms {
					if m.Turn == "" {
						m.State, m.Failed = "interrupted", map[string]any{"error": "the NMS restarted before this answer was finished"}
						h.answer(st, &m)
						continue
					}
					go h.follow(st, m)
				}
				return
			}
		}
		time.Sleep(5 * time.Second)
	}
}

// decide: what became of a proposed fix, on its message (and the conversation's count of changes)
func (h *chatHistory) decide(st chatStore, convID, msgID, proposal string, rec map[string]any, changed bool) {
	if st == nil || msgID == "" || proposal == "" {
		return
	}
	ctx, cancel := ctxS(10)
	defer cancel()
	m, err := st.Msg(ctx, msgID)
	if err != nil || m == nil || m.Conv != convID {
		return
	}
	if m.Decided == nil {
		m.Decided = map[string]map[string]any{}
	}
	m.Decided[proposal] = redactAny(rec).(map[string]any)
	_ = st.PutMsg(ctx, m)
	h.mu.Lock()
	defer h.mu.Unlock()
	if c, err := st.Conv(ctx, convID); err == nil && c != nil {
		if changed {
			c.Changes++
		}
		c.Updated = nowMs()
		_ = st.PutConv(ctx, c)
	}
}

// ---- reading, renaming, pinning, deleting, exporting ----

func chatUnavailable(c *gin.Context) {
	c.JSON(http.StatusServiceUnavailable, gin.H{"ok": false, "code": "not-kept",
		"error": "Conversations are not kept on this NMS: its database is not available"})
}

func addCopilotHistory(engine *gin.Engine, h *chatHistory, caller func(*gin.Context) (string, bool), with func(gin.HandlerFunc) []gin.HandlerFunc) {
	// the conversation a caller may read: theirs, or any for an admin
	readable := func(c *gin.Context) (chatStore, *chatConv, string, bool, bool) {
		st := chatStoreNow()
		if st == nil {
			chatUnavailable(c)
			return nil, nil, "", false, false
		}
		id := c.Param("id")
		name, admin := caller(c)
		if !chatID.MatchString(id) {
			c.JSON(http.StatusBadRequest, gin.H{"ok": false, "error": "not a conversation id"})
			return nil, nil, "", false, false
		}
		ctx, cancel := ctxS(10)
		defer cancel()
		conv, err := st.Conv(ctx, id)
		if err != nil {
			c.JSON(http.StatusServiceUnavailable, gin.H{"ok": false, "error": "the NMS database did not answer"})
			return nil, nil, "", false, false
		}
		if conv == nil || (conv.Owner != name && !admin) {
			c.JSON(http.StatusNotFound, gin.H{"ok": false, "code": "none", "error": "No such conversation"})
			return nil, nil, "", false, false
		}
		return st, conv, name, admin, true
	}
	ms := func(c *gin.Context, k string) int64 {
		v, _ := strconv.ParseInt(c.Query(k), 10, 64)
		return v
	}

	engine.GET("/api/copilot/conversations", with(func(c *gin.Context) {
		st := chatStoreNow()
		if st == nil {
			chatUnavailable(c)
			return
		}
		name, admin := caller(c)
		q := chatQuery{Owner: name, Q: strings.TrimSpace(c.Query("q")), From: ms(c, "from"), To: ms(c, "to"), Changes: c.Query("changes") == "1",
			Before: ms(c, "before"), BeforeID: c.Query("before_id"), Limit: chatPageSize}
		if admin {
			q.Owner = c.Query("owner") // "" = everyone
		}
		if n, _ := strconv.Atoi(c.Query("limit")); n > 0 && n <= 100 {
			q.Limit = n
		}
		ctx, cancel := ctxS(15)
		defer cancel()
		out := gin.H{"ok": true}
		// the caller's pinned ones first, on the first page of their own
		pinned := []chatConv{}
		if q.Before == 0 && (q.Owner == name || q.Owner == "") {
			yes := true
			pq := q
			pq.Owner, pq.Pinned, pq.Limit = name, &yes, 50
			var err error
			if pinned, err = st.List(ctx, pq); err != nil {
				c.JSON(http.StatusServiceUnavailable, gin.H{"ok": false, "error": "the NMS database did not answer"})
				return
			}
		}
		pin := map[string]bool{}
		for _, p := range pinned {
			pin[p.ID] = true
		}
		q.Limit++ // one more: is there a page after
		items, err := st.List(ctx, q)
		if err != nil {
			c.JSON(http.StatusServiceUnavailable, gin.H{"ok": false, "error": "the NMS database did not answer"})
			return
		}
		var next gin.H
		if len(items) == q.Limit {
			items = items[:q.Limit-1]
			last := items[len(items)-1]
			next = gin.H{"before": last.Updated, "before_id": last.ID}
		}
		rest := []chatConv{}
		for _, it := range items {
			if !pin[it.ID] {
				rest = append(rest, it)
			}
		}
		out["pinned"], out["items"], out["next"] = pinned, rest, next
		if admin {
			owners, _ := st.Owners(ctx)
			out["owners"] = owners
		}
		c.JSON(http.StatusOK, out)
	})...)

	engine.GET("/api/copilot/conversations/:id", with(func(c *gin.Context) {
		st, conv, name, _, ok := readable(c)
		if !ok {
			return
		}
		ctx, cancel := ctxS(15)
		defer cancel()
		msgs, err := st.Msgs(ctx, conv.ID)
		if err != nil {
			c.JSON(http.StatusServiceUnavailable, gin.H{"ok": false, "error": "the NMS database did not answer"})
			return
		}
		c.JSON(http.StatusOK, gin.H{"ok": true, "conversation": conv, "messages": msgs, "mine": conv.Owner == name})
	})...)

	engine.PATCH("/api/copilot/conversations/:id", with(func(c *gin.Context) {
		st, conv, name, _, ok := readable(c)
		if !ok {
			return
		}
		if conv.Owner != name {
			c.JSON(http.StatusForbidden, gin.H{"ok": false, "error": "Only its owner renames or pins a conversation"})
			return
		}
		var in struct {
			Title  *string `json:"title"`
			Pinned *bool   `json:"pinned"`
		}
		if err := c.ShouldBindJSON(&in); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"ok": false, "error": "title or pinned is needed"})
			return
		}
		h.mu.Lock()
		defer h.mu.Unlock()
		ctx, cancel := ctxS(10)
		defer cancel()
		cur, err := st.Conv(ctx, conv.ID)
		if err != nil || cur == nil {
			c.JSON(http.StatusServiceUnavailable, gin.H{"ok": false, "error": "the NMS database did not answer"})
			return
		}
		if in.Title != nil {
			t := strings.TrimSpace(redact(*in.Title))
			if t == "" || len([]rune(t)) > 120 {
				c.JSON(http.StatusBadRequest, gin.H{"ok": false, "error": "A title has 1 to 120 characters"})
				return
			}
			cur.Title, cur.TitleSet = t, true
		}
		if in.Pinned != nil {
			cur.Pinned = *in.Pinned
		}
		if err := st.PutConv(ctx, cur); err != nil {
			c.JSON(http.StatusServiceUnavailable, gin.H{"ok": false, "error": "the NMS database did not answer"})
			return
		}
		c.JSON(http.StatusOK, gin.H{"ok": true, "conversation": cur})
	})...)

	engine.DELETE("/api/copilot/conversations/:id", with(func(c *gin.Context) {
		st, conv, name, admin, ok := readable(c)
		if !ok {
			return
		}
		if conv.Owner != name && !admin {
			c.JSON(http.StatusForbidden, gin.H{"ok": false, "error": "Only its owner or an admin deletes a conversation"})
			return
		}
		ctx, cancel := ctxS(15)
		defer cancel()
		if err := st.Delete(ctx, conv.ID); err != nil {
			c.JSON(http.StatusServiceUnavailable, gin.H{"ok": false, "error": "the NMS database did not answer"})
			return
		}
		_ = st.LogDeletion(ctx, map[string]any{"_id": newChatID(), "conversation": conv.ID, "owner": conv.Owner, "deleted_by": name,
			"at": nowMs(), "questions": conv.Questions, "changes": conv.Changes})
		c.JSON(http.StatusOK, gin.H{"ok": true})
	})...)

	engine.GET("/api/copilot/conversations/:id/export", with(func(c *gin.Context) {
		st, conv, _, _, ok := readable(c)
		if !ok {
			return
		}
		ctx, cancel := ctxS(15)
		defer cancel()
		msgs, err := st.Msgs(ctx, conv.ID)
		if err != nil {
			c.JSON(http.StatusServiceUnavailable, gin.H{"ok": false, "error": "the NMS database did not answer"})
			return
		}
		name := "tossi-copilot-" + time.UnixMilli(conv.Created).UTC().Format("20060102-1504")
		if c.Query("format") == "json" {
			c.Header("Content-Disposition", `attachment; filename="`+name+`.json"`)
			c.JSON(http.StatusOK, gin.H{"conversation": conv, "messages": msgs})
			return
		}
		c.Header("Content-Disposition", `attachment; filename="`+name+`.md"`)
		c.Data(http.StatusOK, "text/markdown; charset=utf-8", []byte(chatMarkdown(conv, msgs)))
	})...)

	engine.POST("/api/copilot/import", with(func(c *gin.Context) {
		st := chatStoreNow()
		if st == nil {
			chatUnavailable(c)
			return
		}
		var in struct {
			Session  string           `json:"session"`
			Messages []map[string]any `json:"messages"`
		}
		if err := c.ShouldBindJSON(&in); err != nil || !chatID.MatchString(in.Session) || len(in.Messages) == 0 {
			c.JSON(http.StatusBadRequest, gin.H{"ok": false, "error": "a session and its messages are needed"})
			return
		}
		name, _ := caller(c)
		ctx, cancel := ctxS(20)
		defer cancel()
		h.mu.Lock()
		defer h.mu.Unlock()
		if cur, err := st.Conv(ctx, in.Session); err != nil {
			c.JSON(http.StatusServiceUnavailable, gin.H{"ok": false, "error": "the NMS database did not answer"})
			return
		} else if cur != nil {
			c.JSON(http.StatusOK, gin.H{"ok": true, "already": true}) // kept already (or someone else's: never merged)
			return
		}
		if len(in.Messages) > 200 {
			in.Messages = in.Messages[len(in.Messages)-200:]
		}
		conv := &chatConv{ID: in.Session, Owner: name, Pages: []string{}, Imported: true}
		for _, x := range in.Messages {
			role, _ := x["role"].(string)
			text, _ := x["text"].(string)
			if role != "user" && role != "assistant" {
				continue
			}
			at, _ := x["at"].(float64)
			if at <= 0 {
				at = float64(nowMs())
			}
			m := &chatMsg{ID: newChatID(), Conv: conv.ID, Owner: name, Seq: nextSeq(), Role: role, Text: clipText(redact(text), 20000), At: int64(at)}
			if role == "user" {
				conv.Questions++
				if conv.Title == "" {
					conv.Title = titleOf(text)
				}
				if p, _ := x["page"].(string); p != "" {
					m.Page = clipText(p, 120)
					if len(conv.Pages) < 10 && !contains(conv.Pages, m.Page) {
						conv.Pages = append(conv.Pages, m.Page)
					}
				}
			} else {
				m.State = "done"
				if v, ok := x["view"].(map[string]any); ok {
					m.View = redactAny(v).(map[string]any)
					if v["state"] == "running" {
						m.View["state"] = "failed"
					}
				}
				if f, ok := x["failed"].(map[string]any); ok {
					m.State, m.Failed = "failed", redactAny(f).(map[string]any)
				}
			}
			if conv.Created == 0 || m.At < conv.Created {
				conv.Created = m.At
			}
			if m.At > conv.Updated {
				conv.Updated = m.At
			}
			if err := st.PutMsg(ctx, m); err != nil {
				c.JSON(http.StatusServiceUnavailable, gin.H{"ok": false, "error": "the NMS database did not answer"})
				return
			}
		}
		if conv.Title == "" {
			conv.Title = "Earlier conversation"
		}
		if err := st.PutConv(ctx, conv); err != nil {
			c.JSON(http.StatusServiceUnavailable, gin.H{"ok": false, "error": "the NMS database did not answer"})
			return
		}
		c.JSON(http.StatusOK, gin.H{"ok": true, "conversation": conv})
	})...)

	// what the owner did with an answer: a proposal dismissed, and whether the answer helped
	ownMsg := func(c *gin.Context, session, msgID string) (chatStore, *chatMsg, string, bool) {
		st := chatStoreNow()
		if st == nil {
			chatUnavailable(c)
			return nil, nil, "", false
		}
		name, _ := caller(c)
		ctx, cancel := ctxS(10)
		defer cancel()
		conv, err := st.Conv(ctx, session)
		if err != nil || conv == nil || conv.Owner != name {
			c.JSON(http.StatusNotFound, gin.H{"ok": false, "error": "No such conversation of yours"})
			return nil, nil, "", false
		}
		m, err := st.Msg(ctx, msgID)
		if err != nil || m == nil || m.Conv != session || m.Role != "assistant" {
			c.JSON(http.StatusNotFound, gin.H{"ok": false, "error": "No such answer"})
			return nil, nil, "", false
		}
		return st, m, name, true
	}
	engine.POST("/api/copilot/dismiss", with(func(c *gin.Context) {
		var in struct{ Session, Message, Proposal string }
		if err := c.ShouldBindJSON(&in); err != nil || in.Proposal == "" {
			c.JSON(http.StatusBadRequest, gin.H{"ok": false, "error": "session, message and proposal are needed"})
			return
		}
		st, _, name, ok := ownMsg(c, in.Session, in.Message)
		if !ok {
			return
		}
		h.decide(st, in.Session, in.Message, in.Proposal, map[string]any{"dismissed": true, "by": name, "at": nowMs()}, false)
		c.JSON(http.StatusOK, gin.H{"ok": true})
	})...)
	engine.POST("/api/copilot/feedback", with(func(c *gin.Context) {
		var in struct {
			Session, Message, Note string
			Up                     *bool
		}
		if err := c.ShouldBindJSON(&in); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"ok": false, "error": "session and message are needed"})
			return
		}
		st, m, name, ok := ownMsg(c, in.Session, in.Message)
		if !ok {
			return
		}
		if in.Up == nil {
			m.Feedback = nil
		} else {
			m.Feedback = map[string]any{"up": *in.Up, "by": name, "at": nowMs(), "note": clipText(redact(strings.TrimSpace(in.Note)), 500)}
		}
		ctx, cancel := ctxS(10)
		defer cancel()
		if err := st.PutMsg(ctx, m); err != nil {
			c.JSON(http.StatusServiceUnavailable, gin.H{"ok": false, "error": "the NMS database did not answer"})
			return
		}
		c.JSON(http.StatusOK, gin.H{"ok": true, "feedback": m.Feedback})
	})...)
}

// chatMarkdown: a conversation as a document (the export)
func chatMarkdown(conv *chatConv, msgs []chatMsg) string {
	var b strings.Builder
	at := func(ms int64) string { return time.UnixMilli(ms).UTC().Format("2006-01-02 15:04 UTC") }
	fmt.Fprintf(&b, "# %s\n\n", conv.Title)
	fmt.Fprintf(&b, "TOSSI Copilot conversation of %s, started %s, last activity %s. %d questions, %d changes made.\n\n",
		conv.Owner, at(conv.Created), at(conv.Updated), conv.Questions, conv.Changes)
	for _, m := range msgs {
		if m.Role == "user" {
			where := ""
			if m.Page != "" {
				where = " on " + m.Page
			}
			fmt.Fprintf(&b, "## %s asked%s (%s)\n\n%s\n\n", conv.Owner, where, at(m.At), m.Text)
			continue
		}
		b.WriteString("### TOSSI Copilot\n\n")
		if steps, _ := m.View["steps"].([]any); len(steps) > 0 {
			for _, s := range steps {
				x, _ := s.(map[string]any)
				mark := map[any]string{"ok": "done", "failed": "failed", "running": "running"}[x["state"]]
				prefix := ""
				if x["kind"] == "auto" {
					prefix = "Fixed by itself: "
				}
				fmt.Fprintf(&b, "- %s%v (%s)\n", prefix, x["label"], mark)
			}
			b.WriteString("\n")
		}
		if m.Failed != nil {
			fmt.Fprintf(&b, "> %v\n\n", m.Failed["error"])
		} else if m.Text != "" {
			b.WriteString(m.Text + "\n\n")
		}
		if props, _ := m.View["proposals"].([]any); len(props) > 0 {
			for _, p := range props {
				x, _ := p.(map[string]any)
				id, _ := x["id"].(string)
				out := "not decided"
				if d := m.Decided[id]; d != nil {
					switch {
					case d["dismissed"] == true:
						out = fmt.Sprintf("dismissed by %v", d["by"])
					case d["ok"] == true:
						out = fmt.Sprintf("confirmed by %v, done", d["by"])
					default:
						out = fmt.Sprintf("confirmed by %v, did not go through: %v", d["by"], d["text"])
					}
				}
				fmt.Fprintf(&b, "- Proposed change: %v (%s)\n", x["label"], out)
			}
			b.WriteString("\n")
		}
	}
	return b.String()
}
