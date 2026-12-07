// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

package webui_service

// The copilot relay against a REAL TOSSI Agents master (its copilot, and the model it is set to use): skipped unless
// COPILOT_LIVE_URL names one (with COPILOT_LIVE_TOKEN, its operator token). It checks the two sides agree on the shape
// of a turn: the NMS starts it, follows it to its end, shows its proposals in words, and an admin's confirmation runs.
//
//	COPILOT_LIVE_URL=http://127.0.0.1:18090 COPILOT_LIVE_TOKEN=... go test -run TestCopilotLive ./backend/webui_service/

import (
	"net/http"
	"os"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
)

func TestCopilotLiveTurnEndToEnd(t *testing.T) {
	url := os.Getenv("COPILOT_LIVE_URL")
	if url == "" {
		t.Skip("COPILOT_LIVE_URL not set: no live TOSSI Agents master to test against")
	}
	t.Setenv("TOSSI_AGENTS_URL", url)
	t.Setenv("TOSSI_AGENTS_TOKEN", os.Getenv("COPILOT_LIVE_TOKEN"))
	r := copilotRouter()
	admin := signIn(t, "ana", 1)

	out := copilotDo(r, "POST", "/api/copilot", admin, gin.H{"message": "The deploy on this page failed. Find out why and fix it.",
		"session": "live-contract-0001", "auto": false,
		"page": gin.H{"path": "/core/deploy", "title": "Deploy", "text": "TOSSI Core\nThe last deploy stopped\nStopped at images"}})
	turn, _ := out["turn"].(string)
	if out["ok"] != true || turn == "" {
		t.Fatalf("the master did not start a turn: %v", out)
	}
	var v map[string]any
	deadline := time.Now().Add(5 * time.Minute)
	for {
		v = copilotDo(r, "GET", "/api/copilot/turn/"+turn, admin, nil)
		if v["ok"] != true {
			t.Fatalf("following the turn failed: %v", v)
		}
		if v["state"] != "running" {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("no answer within 5 minutes: %v", v)
		}
		time.Sleep(time.Second)
	}
	t.Logf("answer (%v s): %v", v["took_s"], v["answer"])
	if v["state"] != "done" || v["answer"] == "" {
		t.Fatalf("the turn did not end with an answer: %v", v)
	}
	steps, _ := v["steps"].([]any)
	for _, s := range steps {
		m := s.(map[string]any)
		if m["kind"] == "auto" {
			t.Fatalf("auto was off: nothing may run by itself: %v", m)
		}
		t.Logf("step: %v %v %v", m["kind"], m["tool"], m["state"])
	}
	props, _ := v["proposals"].([]any)
	if len(props) == 0 {
		t.Fatalf("a failed deploy with auto off should end in a proposal: %v", v)
	}
	p := props[0].(map[string]any)
	for _, k := range []string{"id", "tool", "runner", "label"} {
		if s, _ := p[k].(string); s == "" {
			t.Fatalf("a proposal needs %s: %v", k, p)
		}
	}
	t.Logf("proposal: %v %v (%v)", p["tool"], p["args"], p["label"])
	if p["runner"] == "agents" {
		res := copilotDo(r, "POST", "/api/copilot/apply", admin, gin.H{"session": v["session"], "proposal": p["id"],
			"runner": p["runner"], "tool": p["tool"], "args": p["args"]})
		if res["ok"] != true || res["_code"] != http.StatusOK {
			t.Fatalf("an admin's confirmation did not run: %v", res)
		}
		again := copilotDo(r, "POST", "/api/copilot/apply", admin, gin.H{"session": v["session"], "proposal": p["id"],
			"runner": p["runner"], "tool": p["tool"]})
		if again["ok"] == true {
			t.Fatalf("a proposal runs once: %v", again)
		}
	}
}
