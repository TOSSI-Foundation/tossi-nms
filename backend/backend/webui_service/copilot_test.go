// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

package webui_service

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/golang-jwt/jwt/v5"
)

var copilotSecret = []byte("0123456789abcdef0123456789abcdef")

func signIn(t *testing.T, name string, role int) string {
	t.Helper()
	tok, err := jwt.NewWithClaims(jwt.SigningMethodHS256, jwt.MapClaims{"username": name, "role": role,
		"exp": time.Now().Add(time.Hour).Unix()}).SignedString(copilotSecret)
	if err != nil {
		t.Fatal(err)
	}
	return "Bearer " + tok
}

func copilotRouter() *gin.Engine {
	gin.SetMode(gin.TestMode)
	r := gin.New()
	AddCopilot(r, copilotSecret)
	return r
}

func copilotDo(r *gin.Engine, method, path, auth string, body any) map[string]any {
	b, _ := json.Marshal(body)
	req := httptest.NewRequest(method, path, bytes.NewReader(b))
	req.Header.Set("Content-Type", "application/json")
	if auth != "" {
		req.Header.Set("Authorization", auth)
	}
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	var out map[string]any
	_ = json.Unmarshal(w.Body.Bytes(), &out)
	if out == nil {
		out = map[string]any{}
	}
	out["_code"] = w.Code
	return out
}

// the master is told who asks from the sign-in (never from the page), with the NMS's own actions; a viewer's turn never
// fixes by itself
func TestCopilotRelaysTheTurnWithWhoAsks(t *testing.T) {
	var got map[string]any
	master := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v1/agents/copilot" || r.Header.Get("Authorization") != "Bearer op-token" {
			w.WriteHeader(http.StatusTeapot)
			return
		}
		_ = json.NewDecoder(r.Body).Decode(&got)
		_, _ = w.Write([]byte(`{"ok":true,"turn":"abc12345","session":"s1"}`))
	}))
	defer master.Close()
	t.Setenv("TOSSI_AGENTS_URL", master.URL)
	t.Setenv("TOSSI_AGENTS_TOKEN", "op-token")
	r := copilotRouter()

	out := copilotDo(r, "POST", "/api/copilot", signIn(t, "vi", 2), gin.H{"message": "why did the deploy fail?",
		"page": gin.H{"path": "/deploy", "text": "stopped"}, "user": gin.H{"name": "root", "admin": true}})
	if out["turn"] != "abc12345" {
		t.Fatalf("turn not relayed: %v", out)
	}
	u := got["user"].(map[string]any)
	if u["name"] != "vi" || u["admin"] != false || got["auto"] != false {
		t.Fatalf("who asks must come from the sign-in, and a viewer never fixes by itself: %v", got)
	}
	if acts, _ := got["nms_actions"].([]any); len(acts) != len(nmsActions) || got["nms_guide"] == "" {
		t.Fatalf("the NMS's own actions and guide go with the turn: %v", got)
	}
	copilotDo(r, "POST", "/api/copilot", signIn(t, "ana", 1), gin.H{"message": "fix it"})
	if got["auto"] != true || got["user"].(map[string]any)["admin"] != true {
		t.Fatalf("an admin's turn fixes safe steps by itself unless they turn it off: %v", got)
	}
	copilotDo(r, "POST", "/api/copilot", signIn(t, "ana", 1), gin.H{"message": "fix it", "auto": false})
	if got["auto"] != false {
		t.Fatalf("auto off is kept: %v", got)
	}
}

// a request the rules understand is a proposal at once, with no TOSSI Agents at all
func TestCopilotRuleNeedsNoAgents(t *testing.T) {
	t.Setenv("TOSSI_AGENTS_URL", "")
	out := copilotDo(copilotRouter(), "POST", "/api/copilot", signIn(t, "ana", 1),
		gin.H{"message": "set the downlink bitrate of slice tossi-slice to 50 Mbps"})
	view := out["view"].(map[string]any)
	ps := view["proposals"].([]any)
	if len(ps) != 1 || ps[0].(map[string]any)["runner"] != "nms" || !strings.Contains(ps[0].(map[string]any)["label"].(string), "50 Mbps") {
		t.Fatalf("a rule's proposal, said in words: %v", out)
	}
}

func TestCopilotSaysWhenAgentsHaveNoCopilotOrDoNotAnswer(t *testing.T) {
	old := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusNotFound)
		_, _ = w.Write([]byte(`{"error":"not found"}`))
	}))
	defer old.Close()
	t.Setenv("TOSSI_AGENTS_URL", old.URL)
	r := copilotRouter()
	if out := copilotDo(r, "POST", "/api/copilot", signIn(t, "ana", 1), gin.H{"message": "hi"}); out["code"] != "no-copilot" {
		t.Fatalf("an older TOSSI Agents: %v", out)
	}
	t.Setenv("TOSSI_AGENTS_URL", "http://127.0.0.1:1")
	if out := copilotDo(r, "POST", "/api/copilot", signIn(t, "ana", 1), gin.H{"message": "hi"}); out["code"] != "agents-down" {
		t.Fatalf("TOSSI Agents down: %v", out)
	}
	if out := copilotDo(r, "POST", "/api/copilot", "", gin.H{"message": "hi"}); out["_code"] == http.StatusOK && out["ok"] == true {
		t.Fatalf("no sign-in, no copilot: %v", out)
	}
}

// only an admin confirms; the NMS's own proposals are checked here (a wrong one is marked, never run)
func TestCopilotApplyIsForAdminsAndNmsProposalsAreSaidInWords(t *testing.T) {
	master := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/v1/agents/copilot/apply":
			_, _ = w.Write([]byte(`{"ok":true,"done":"the deploy runs again"}`))
		case "/api/v1/agents/copilot/turn/abc12345":
			_, _ = w.Write([]byte(`{"ok":true,"state":"done","proposals":[
				{"id":"p1","tool":"nms.slice_tac","runner":"nms","args":{"slice":"s1","tac":7}},
				{"id":"p2","tool":"nms.slice_tac","runner":"nms","args":{"slice":"s1","tac":"x"}},
				{"id":"p3","tool":"core-deploy-agent.cancel","runner":"agents","args":{"confirm":"stop"},"label":"Stop"}]}`))
		}
	}))
	defer master.Close()
	t.Setenv("TOSSI_AGENTS_URL", master.URL)
	r := copilotRouter()
	body := gin.H{"session": "s1", "proposal": "p3", "runner": "agents", "tool": "core-deploy-agent.cancel"}
	if out := copilotDo(r, "POST", "/api/copilot/apply", signIn(t, "vi", 2), body); out["_code"] != http.StatusForbidden {
		t.Fatalf("a viewer confirms nothing: %v", out)
	}
	if out := copilotDo(r, "POST", "/api/copilot/apply", signIn(t, "ana", 1), body); out["done"] != "the deploy runs again" {
		t.Fatalf("an admin's confirmation runs in TOSSI Agents: %v", out)
	}
	v := copilotDo(r, "GET", "/api/copilot/turn/abc12345", signIn(t, "vi", 2), nil)
	ps := v["proposals"].([]any)
	if !strings.Contains(ps[0].(map[string]any)["label"].(string), "TAC of slice s1 to 7") || ps[1].(map[string]any)["invalid"] == nil {
		t.Fatalf("NMS proposals in words, a wrong one marked: %v", ps)
	}
	if ps[2].(map[string]any)["label"] != "Stop" {
		t.Fatalf("TOSSI Agents' proposals pass as they are: %v", ps[2])
	}
	if out := copilotDo(r, "GET", "/api/copilot/turn/..%2f..%2fstatus", signIn(t, "vi", 2), nil); out["ok"] == true {
		t.Fatalf("only a turn id is relayed: %v", out)
	}
}
