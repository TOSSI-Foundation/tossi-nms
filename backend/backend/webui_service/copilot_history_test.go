// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

package webui_service

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
)

// a TOSSI Agents master that answers each turn after two looks: running with a read step, then done with a proposal
type copilotMaster struct {
	mu      sync.Mutex
	asked   []map[string]any
	looks   map[string]int
	gone    bool
	applied []map[string]any
}

func (f *copilotMaster) server(t *testing.T) *httptest.Server {
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		defer f.mu.Unlock()
		switch {
		case r.Method == "POST" && r.URL.Path == "/api/v1/agents/copilot":
			var b map[string]any
			_ = json.NewDecoder(r.Body).Decode(&b)
			f.asked = append(f.asked, b)
			id := strings.Repeat("a", 7) + string(rune('0'+len(f.asked)))
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "turn": id, "session": b["session"]})
		case r.Method == "GET" && strings.HasPrefix(r.URL.Path, "/api/v1/agents/copilot/turn/"):
			if f.gone {
				w.WriteHeader(http.StatusNotFound)
				_, _ = w.Write([]byte(`{"error":"no such turn"}`))
				return
			}
			id := strings.TrimPrefix(r.URL.Path, "/api/v1/agents/copilot/turn/")
			f.looks[id]++
			step := map[string]any{"kind": "read", "tool": "deploy.status", "label": "Read the deploy status", "state": "ok"}
			if f.looks[id] < 2 {
				_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "state": "running", "steps": []any{step}, "answer": "", "proposals": []any{}})
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "state": "done", "answer": "The deploy stopped at helm. password=hunter22",
				"steps": []any{step, map[string]any{"kind": "auto", "tool": "deploy.retry", "label": "Retried the deploy", "state": "ok"}},
				"proposals": []any{map[string]any{"id": "p1", "tool": "deploy.retry", "runner": "agents", "label": "Retry the deploy",
					"args": map[string]any{"target": "host", "unms_password": "s3cret"}}}})
		case r.Method == "POST" && r.URL.Path == "/api/v1/agents/copilot/apply":
			var b map[string]any
			_ = json.NewDecoder(r.Body).Decode(&b)
			f.applied = append(f.applied, b)
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "done": "the deploy runs again"})
		default:
			w.WriteHeader(http.StatusTeapot)
		}
	}))
	t.Cleanup(s.Close)
	return s
}

func historyRig(t *testing.T) (*gin.Engine, *memChatStore, *copilotMaster) {
	t.Helper()
	st := newMemChatStore()
	chatStoreOverride = st
	t.Cleanup(func() { chatStoreOverride = nil })
	prev := chatPoll
	chatPoll = 5 * time.Millisecond
	t.Cleanup(func() { chatPoll = prev })
	f := &copilotMaster{looks: map[string]int{}}
	t.Setenv("TOSSI_AGENTS_URL", f.server(t).URL)
	t.Setenv("TOSSI_AGENTS_TOKEN", "op-token")
	return copilotRouter(), st, f
}

// until the answer is kept as ended
func settled(t *testing.T, st *memChatStore, id string) chatMsg {
	t.Helper()
	for i := 0; i < 400; i++ {
		if m, _ := st.Msg(context.Background(), id); m != nil && m.State != "running" && m.State != "" {
			return *m
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("the answer %s was never kept as ended", id)
	return chatMsg{}
}

func idsOf(t *testing.T, out map[string]any) (string, string) {
	t.Helper()
	m, ok := out["messages"].(map[string]any)
	if !ok {
		t.Fatalf("no message ids: %v", out)
	}
	return m["question"].(string), m["answer"].(string)
}

// a question and its answer are kept, the answer followed here to its end; the next turn's history is what was kept,
// never what the browser sends; nothing secret is kept
func TestCopilotKeepsTheConversationAndItsHistoryComesFromWhatWasKept(t *testing.T) {
	r, st, f := historyRig(t)
	ana := signIn(t, "ana", 1)
	key := "0123456789abcdef0123456789ABCDEF"
	out := copilotDo(r, "POST", "/api/copilot", ana, gin.H{"message": "Why did it fail? K is " + key, "session": "conv-0001",
		"page": gin.H{"path": "/core/deploy", "title": "TOSSI Core Deploy", "text": "stopped"}})
	if out["kept"] != true || out["session"] != "conv-0001" || out["turn"] == nil {
		t.Fatalf("the turn is started and kept: %v", out)
	}
	qid, aid := idsOf(t, out)
	q, _ := st.Msg(context.Background(), qid)
	if q == nil || strings.Contains(q.Text, key) || !strings.Contains(q.Text, "[hidden]") || q.Page != "TOSSI Core Deploy" || q.Path != "/core/deploy" {
		t.Fatalf("the question is kept, its key hidden, its page named: %+v", q)
	}
	a := settled(t, st, aid)
	if a.State != "done" || !strings.HasPrefix(a.Text, "The deploy stopped at helm.") || strings.Contains(a.Text, "hunter22") {
		t.Fatalf("the answer is kept to its end, a password in it hidden: %+v", a)
	}
	args := a.View["proposals"].([]any)[0].(map[string]any)["args"].(map[string]any)
	if args["unms_password"] != "[hidden]" || args["target"] != "host" {
		t.Fatalf("a secret in a fix's arguments is hidden: %v", args)
	}
	conv, _ := st.Conv(context.Background(), "conv-0001")
	if conv.Owner != "ana" || conv.Questions != 1 || conv.Changes != 1 || conv.Running || !strings.HasPrefix(conv.Title, "Why did it fail?") {
		t.Fatalf("the conversation: its owner, one question, the fix made by itself, ended: %+v", conv)
	}
	copilotDo(r, "POST", "/api/copilot", ana, gin.H{"message": "and now?", "session": "conv-0001",
		"history": []any{map[string]any{"role": "user", "content": "made up by the browser"}}})
	f.mu.Lock()
	hist, _ := f.asked[1]["history"].([]any)
	f.mu.Unlock()
	if len(hist) != 2 || hist[0].(map[string]any)["content"] == "made up by the browser" ||
		!strings.Contains(hist[1].(map[string]any)["content"].(string), "helm") {
		t.Fatalf("the history the model reads is the kept conversation: %v", hist)
	}
}

// whose conversation it is: another user neither reads nor continues it; an admin reads it (and lists everyone's), only
// its owner adds to it
func TestCopilotConversationsAreTheOwnersAndAdminsReadAll(t *testing.T) {
	r, st, _ := historyRig(t)
	vi, bo, ana := signIn(t, "vi", 2), signIn(t, "bo", 2), signIn(t, "ana", 1)
	out := copilotDo(r, "POST", "/api/copilot", vi, gin.H{"message": "is RAN ok?", "session": "conv-vi-01"})
	_, aid := idsOf(t, out)
	settled(t, st, aid)
	copilotDo(r, "POST", "/api/copilot", ana, gin.H{"message": "what failed?", "session": "conv-ana-1"})

	if out := copilotDo(r, "GET", "/api/copilot/conversations/conv-vi-01", bo, nil); out["_code"] != http.StatusNotFound {
		t.Fatalf("another user does not read it: %v", out)
	}
	if out := copilotDo(r, "POST", "/api/copilot", bo, gin.H{"message": "hi", "session": "conv-vi-01"}); out["_code"] != http.StatusForbidden {
		t.Fatalf("another user does not continue it: %v", out)
	}
	if out := copilotDo(r, "POST", "/api/copilot", ana, gin.H{"message": "hi", "session": "conv-vi-01"}); out["_code"] != http.StatusForbidden {
		t.Fatalf("an admin reads, never adds to, another's conversation: %v", out)
	}
	out = copilotDo(r, "GET", "/api/copilot/conversations/conv-vi-01", ana, nil)
	if out["_code"] != http.StatusOK || out["mine"] != false || len(out["messages"].([]any)) != 2 {
		t.Fatalf("an admin reads it, question and answer: %v", out)
	}
	list := copilotDo(r, "GET", "/api/copilot/conversations", vi, nil)
	if items := list["items"].([]any); len(items) != 1 || items[0].(map[string]any)["id"] != "conv-vi-01" || list["owners"] != nil {
		t.Fatalf("a user lists their own only, and is not told who else asks: %v", list)
	}
	list = copilotDo(r, "GET", "/api/copilot/conversations", ana, nil)
	if items := list["items"].([]any); len(items) != 2 || len(list["owners"].([]any)) != 2 {
		t.Fatalf("an admin lists everyone's, and who asks: %v", list)
	}
	list = copilotDo(r, "GET", "/api/copilot/conversations?owner=vi&q=RAN", ana, nil)
	if items := list["items"].([]any); len(items) != 1 {
		t.Fatalf("an admin filters by user and words: %v", list)
	}
	// deleting: the owner theirs, an admin any; each deletion logged without what was said
	if out := copilotDo(r, "DELETE", "/api/copilot/conversations/conv-ana-1", vi, nil); out["_code"] != http.StatusNotFound {
		t.Fatalf("a user does not delete another's: %v", out)
	}
	if out := copilotDo(r, "DELETE", "/api/copilot/conversations/conv-vi-01", ana, nil); out["ok"] != true {
		t.Fatalf("an admin deletes any: %v", out)
	}
	if m, _ := st.Msgs(context.Background(), "conv-vi-01"); len(m) != 0 {
		t.Fatalf("its messages go with it: %v", m)
	}
	if len(st.dels) != 1 || st.dels[0]["deleted_by"] != "ana" || st.dels[0]["owner"] != "vi" || st.dels[0]["title"] != nil {
		t.Fatalf("the deletion is logged, who and whose, never the content: %v", st.dels)
	}
}

// what became of a fix: confirmed (by whom, the result) or dismissed, on its answer; the conversation counts the change
func TestCopilotKeepsWhatBecameOfEachFix(t *testing.T) {
	r, st, _ := historyRig(t)
	ana := signIn(t, "ana", 1)
	out := copilotDo(r, "POST", "/api/copilot", ana, gin.H{"message": "fix the deploy", "session": "conv-fix-1"})
	_, aid := idsOf(t, out)
	settled(t, st, aid)
	res := copilotDo(r, "POST", "/api/copilot/apply", ana, gin.H{"session": "conv-fix-1", "message": aid, "proposal": "p1",
		"runner": "agents", "tool": "deploy.retry", "args": gin.H{"target": "host", "password": "x"}})
	if res["ok"] != true {
		t.Fatalf("applied: %v", res)
	}
	m, _ := st.Msg(context.Background(), aid)
	d := m.Decided["p1"]
	if d["ok"] != true || d["by"] != "ana" || d["text"] != "the deploy runs again" || d["args"].(map[string]any)["password"] != "[hidden]" {
		t.Fatalf("who confirmed it and the result are kept, no secret: %v", d)
	}
	conv, _ := st.Conv(context.Background(), "conv-fix-1")
	if conv.Changes != 2 { // the retry it made by itself, and the one confirmed
		t.Fatalf("the conversation counts its changes: %+v", conv)
	}
	if out := copilotDo(r, "POST", "/api/copilot/dismiss", signIn(t, "vi", 2), gin.H{"session": "conv-fix-1", "message": aid, "proposal": "p1"}); out["_code"] != http.StatusNotFound {
		t.Fatalf("only the owner dismisses: %v", out)
	}
	up := true
	if out := copilotDo(r, "POST", "/api/copilot/feedback", ana, gin.H{"session": "conv-fix-1", "message": aid, "up": up}); out["ok"] != true {
		t.Fatalf("feedback kept: %v", out)
	}
	m, _ = st.Msg(context.Background(), aid)
	if m.Feedback["up"] != true || m.Feedback["by"] != "ana" {
		t.Fatalf("whether it helped is kept: %v", m.Feedback)
	}
	md := chatMarkdown(conv, func() []chatMsg { x, _ := st.Msgs(context.Background(), "conv-fix-1"); return x }())
	if !strings.Contains(md, "ana asked") || !strings.Contains(md, "Fixed by itself: Retried the deploy") || !strings.Contains(md, "confirmed by ana, done") {
		t.Fatalf("the export says who asked, what it did and what became of each fix:\n%s", md)
	}
}

// renaming keeps the name; pinning puts it first; another user does neither
func TestCopilotRenameAndPin(t *testing.T) {
	r, st, _ := historyRig(t)
	ana := signIn(t, "ana", 1)
	for _, id := range []string{"conv-pin-1", "conv-pin-2"} {
		out := copilotDo(r, "POST", "/api/copilot", ana, gin.H{"message": "question " + id, "session": id})
		_, aid := idsOf(t, out)
		settled(t, st, aid)
	}
	if out := copilotDo(r, "PATCH", "/api/copilot/conversations/conv-pin-1", ana, gin.H{"title": "Core deploy failure", "pinned": true}); out["ok"] != true {
		t.Fatalf("renamed and pinned: %v", out)
	}
	if out := copilotDo(r, "PATCH", "/api/copilot/conversations/conv-pin-1", signIn(t, "root", 1), gin.H{"title": "x"}); out["_code"] != http.StatusForbidden {
		t.Fatalf("another admin does not rename it: %v", out)
	}
	out := copilotDo(r, "POST", "/api/copilot", ana, gin.H{"message": "another question", "session": "conv-pin-1"})
	_, aid := idsOf(t, out)
	settled(t, st, aid)
	conv, _ := st.Conv(context.Background(), "conv-pin-1")
	if conv.Title != "Core deploy failure" || !conv.TitleSet {
		t.Fatalf("a name given stays: %+v", conv)
	}
	list := copilotDo(r, "GET", "/api/copilot/conversations", ana, nil)
	pinned, items := list["pinned"].([]any), list["items"].([]any)
	if len(pinned) != 1 || pinned[0].(map[string]any)["id"] != "conv-pin-1" || len(items) != 1 {
		t.Fatalf("the pinned one first, apart: %v", list)
	}
}

// TOSSI Agents restarted mid-answer: kept as interrupted; an answer being followed when the NMS stopped is followed again
func TestCopilotAnswersSurviveRestarts(t *testing.T) {
	r, st, f := historyRig(t)
	f.mu.Lock()
	f.gone = true
	f.mu.Unlock()
	out := copilotDo(r, "POST", "/api/copilot", signIn(t, "ana", 1), gin.H{"message": "status?", "session": "conv-gone-1"})
	_, aid := idsOf(t, out)
	if a := settled(t, st, aid); a.State != "interrupted" || a.Failed["code"] != "gone" {
		t.Fatalf("an answer TOSSI Agents lost is kept as interrupted: %+v", a)
	}
	f.mu.Lock()
	f.gone = false
	f.mu.Unlock()
	_ = st.PutMsg(context.Background(), &chatMsg{ID: "left-running", Conv: "conv-gone-1", Owner: "ana", Role: "assistant", State: "running",
		Turn: "bbbbbbbb", At: nowMs(), Seq: nextSeq()})
	newChatHistory().recoverRunning()
	if a := settled(t, st, "left-running"); a.State != "done" {
		t.Fatalf("an answer left running is followed again to its end: %+v", a)
	}
}

// a conversation an earlier NMS kept in the browser is brought in once, as the caller's
func TestCopilotImportsTheBrowsersConversationOnce(t *testing.T) {
	r, st, _ := historyRig(t)
	ana := signIn(t, "ana", 1)
	body := gin.H{"session": "conv-old-01", "messages": []any{
		gin.H{"role": "user", "text": "old question", "at": 1765000000000.0, "page": "Overview"},
		gin.H{"role": "assistant", "text": "old answer", "at": 1765000001000.0, "view": gin.H{"state": "done", "steps": []any{}}},
	}}
	if out := copilotDo(r, "POST", "/api/copilot/import", ana, body); out["ok"] != true || out["conversation"] == nil {
		t.Fatalf("imported: %v", out)
	}
	if out := copilotDo(r, "POST", "/api/copilot/import", signIn(t, "vi", 2), body); out["already"] != true {
		t.Fatalf("never imported twice, never into another's: %v", out)
	}
	conv, _ := st.Conv(context.Background(), "conv-old-01")
	msgs, _ := st.Msgs(context.Background(), "conv-old-01")
	if conv.Owner != "ana" || conv.Title != "old question" || !conv.Imported || len(msgs) != 2 || msgs[0].Role != "user" {
		t.Fatalf("its owner, title and messages in order: %+v %+v", conv, msgs)
	}
}

// without the NMS database the copilot still answers; it says the conversation is not kept
func TestCopilotAnswersWhenNothingIsKept(t *testing.T) {
	f := &copilotMaster{looks: map[string]int{}}
	t.Setenv("TOSSI_AGENTS_URL", f.server(t).URL)
	r := copilotRouter()
	out := copilotDo(r, "POST", "/api/copilot", signIn(t, "ana", 1), gin.H{"message": "hi", "history": []any{gin.H{"role": "user", "content": "earlier"}}})
	if out["ok"] != true || out["kept"] != false || out["turn"] == nil {
		t.Fatalf("answered, not kept: %v", out)
	}
	if h, _ := f.asked[0]["history"].([]any); len(h) != 1 {
		t.Fatalf("with nothing kept, the browser's history is what the model reads: %v", f.asked[0])
	}
	if out := copilotDo(r, "GET", "/api/copilot/conversations", signIn(t, "ana", 1), nil); out["_code"] != http.StatusServiceUnavailable {
		t.Fatalf("the list says conversations are not kept: %v", out)
	}
}

func TestRedactHidesSecretsOnly(t *testing.T) {
	cases := map[string]string{
		"K 8baf473f2f8fd09487cccbd7097c6862 and OPc=8e27b6af0e692e750f32667a3b14605d": "K [hidden] and OPc=[hidden]",
		"password: hunter22, token=abc.def":                                           "password: [hidden] token=[hidden]",
		"the UNMS password is Tossi@123":                                              "the UNMS password is [hidden]",
		"slice tossi-slice to 50 Mbps on PCI 1":                                       "slice tossi-slice to 50 Mbps on PCI 1",
	}
	for in, want := range cases {
		if got := redact(in); got != want {
			t.Errorf("redact(%q) = %q, want %q", in, got, want)
		}
	}
	if titleOf(strings.Repeat("word ", 40)) == "" || len([]rune(titleOf(strings.Repeat("word ", 40)))) > 81 {
		t.Fatal("a title is the first question, cut near 80 characters")
	}
}

func TestCopilotAnAnswerSaidToBeDoneIsKeptAsDone(t *testing.T) {
	r, st, _ := historyRig(t)
	chatPoll = 300 * time.Millisecond
	ana := signIn(t, "ana", 1)
	r = copilotRouter()
	out := copilotDo(r, "POST", "/api/copilot", ana, gin.H{"message": "Is it healthy?", "session": "conv-0009"})
	_, aid := idsOf(t, out)
	for i := 0; i < 200; i++ {
		v := copilotDo(r, "GET", "/api/copilot/turn/"+out["turn"].(string), ana, nil)
		if v["state"] == "running" {
			time.Sleep(10 * time.Millisecond)
			continue
		}
		m, _ := st.Msg(context.Background(), aid)
		conv, _ := st.Conv(context.Background(), "conv-0009")
		if v["state"] != "done" || m.State != "done" || conv.Running {
			t.Fatalf("the page is told %v while the NMS still keeps %q, running %v", v["state"], m.State, conv.Running)
		}
		return
	}
	t.Fatal("never done")
}
