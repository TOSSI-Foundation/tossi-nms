// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

package webui_service

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
)

// The agents stop answering: a read they answered before is given as last known, one never read is a 502 (operator
// 2026-12-05: "these pages should work without the agents too").
func TestAgentsLastKnownWhenTheyStopAnswering(t *testing.T) {
	gin.SetMode(gin.TestMode)
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"servers":[{"name":"four"}]}`))
	}))
	t.Setenv("TOSSI_AGENTS_URL", up.URL)
	t.Setenv("TOSSI_AGENTS_TOKEN", "")
	r := gin.New()
	AddAgentsProxy(r, nil)
	nms := httptest.NewServer(r)
	defer nms.Close()
	read := func(path string) (int, map[string]any) {
		res, err := http.Get(nms.URL + path)
		if err != nil {
			t.Fatalf("GET %s: %v", path, err)
		}
		defer res.Body.Close()
		raw, _ := io.ReadAll(res.Body)
		var body map[string]any
		_ = json.Unmarshal(raw, &body)
		return res.StatusCode, body
	}
	if code, body := read("/api/agents/api/v1/agents/models"); code != 200 || body["_last_known"] != nil {
		t.Fatalf("a live answer: %d %v", code, body)
	}
	up.Close() // the agents stop answering
	code, body := read("/api/agents/api/v1/agents/models")
	if code != 200 || body["_last_known"] == nil || body["servers"] == nil {
		t.Fatalf("the last known answer: %d %v", code, body)
	}
	if code, _ := read("/api/agents/api/v1/agents/never-read"); code != http.StatusBadGateway {
		t.Fatalf("never read: %d, want 502", code)
	}
}

// After the agents stop answering, reads are answered at once, never each waiting on them (operator 2026-12-06:
// pages lagged and clicks were lost while silent agents held the browser's connections).
func TestAgentsBreakerAnswersAtOnceWhileTheyAreDown(t *testing.T) {
	b := &agentsBreaker{}
	if !b.pass() {
		t.Fatal("before any failure every read goes through")
	}
	b.failed()
	if !b.pass() {
		t.Fatal("one probe goes through right after the failure")
	}
	if b.pass() {
		t.Fatal("the next read is answered without the agents")
	}
	b.ok()
	if !b.pass() || !b.pass() {
		t.Fatal("answering again: every read goes through")
	}
}
