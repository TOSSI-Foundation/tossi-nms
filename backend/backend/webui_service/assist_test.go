// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

package webui_service

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestAssistAsksTheGatewayWithTheStatus(t *testing.T) {
	var got map[string]any
	gw := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v1/agents/llm/v1/chat/completions" || r.Header.Get("Authorization") != "Bearer tok" {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		b, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(b, &got)
		_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"<think>x</think>The RIC is healthy: 15/15 pods."}}]}`))
	}))
	defer gw.Close()
	t.Setenv("TOSSI_AGENTS_URL", gw.URL)
	t.Setenv("TOSSI_AGENTS_TOKEN", "tok")
	a, err := askGateway(context.Background(), "is my RIC ok?", map[string]any{"phase": "healthy"})
	if err != nil || a != "The RIC is healthy: 15/15 pods." {
		t.Fatalf("%q %v", a, err)
	}
	msgs := got["messages"].([]any)
	if !strings.Contains(msgs[1].(map[string]any)["content"].(string), `"phase":"healthy"`) {
		t.Fatalf("status not sent: %v", msgs[1])
	}
}

func TestAssistWithoutGateway(t *testing.T) {
	t.Setenv("TOSSI_AGENTS_URL", "")
	if _, err := askGateway(context.Background(), "q", nil); err == nil {
		t.Fatal("expected an error")
	}
}

func TestAssistSendsHistoryAndOperatorLane(t *testing.T) {
	var got map[string]any
	gw := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(b, &got)
		_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"On 192-168-1-111."}}]}`))
	}))
	defer gw.Close()
	t.Setenv("TOSSI_AGENTS_URL", gw.URL)
	hist := []assistTurn{{"user", "is my core ok?"}, {"assistant", "Yes, 19/19 answer."}, {"system", "ignored"}}
	if _, err := askGateway(context.Background(), "where is it?", map[string]any{}, hist...); err != nil {
		t.Fatal(err)
	}
	if got["tossi_lane"] != "operator" {
		t.Fatalf("lane: %v", got["tossi_lane"])
	}
	msgs := got["messages"].([]any)
	if len(msgs) != 4 { // system, 2 earlier turns (the system one dropped), the question
		t.Fatalf("messages: %d %v", len(msgs), msgs)
	}
	if msgs[2].(map[string]any)["content"] != "Yes, 19/19 answer." {
		t.Fatalf("history: %v", msgs[2])
	}
}

func TestStatusJSONDropsKPIsNeverCuts(t *testing.T) {
	big := strings.Repeat("x", assistStatusBytes)
	st := map[string]any{"core": map[string]any{"nfs": []any{map[string]any{"nf": "amf", "answers": true, "kpis": map[string]any{"k": big}}}}}
	out := statusJSON(st)
	var back map[string]any
	if err := json.Unmarshal([]byte(out), &back); err != nil {
		t.Fatalf("not whole JSON: %v", err)
	}
	if strings.Contains(out, "kpis") || !strings.Contains(out, `"nf":"amf"`) {
		t.Fatalf("%s", out)
	}
}

func TestCoreDeployViewKeepsOnlyWhatIsAsked(t *testing.T) {
	dep := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/deploy/targets":
			_, _ = w.Write([]byte(`{"targets":[{"name":"edge-1","address":"10.0.0.5","host":false,"connected":true,"reachable":true,"deployed":true,
				"record":{"server":"edge-1","release":"1.0.0","upf_mode":"dpdk","deployed_at":1796386609,"answers":{"key":"k"}},"answers":{"password":"p"}}]}`))
		case "/api/deploy/status":
			_, _ = w.Write([]byte(`{"running":false,"busy_on":null,"action":"destroy","last":{"action":"destroy","ok":true,"ended_at":1796445225}}`))
		}
	}))
	defer dep.Close()
	t.Setenv("TOSSI_DEPLOY_URL", dep.URL)
	v := coreDeployView(context.Background())
	b, _ := json.Marshal(v)
	s := string(b)
	for _, want := range []string{`"server":"edge-1"`, `"address":"10.0.0.5"`, `"release":"1.0.0"`, `"upf_mode":"dpdk"`, `"deployed_at":"2026-`,
		`"what":"destroy"`, `"went through":true`, `"ended":"2026-12-05T`, `"TossiCore runs on now":"10.0.0.5"`, `"what its deploy set up"`} {
		if !strings.Contains(s, want) {
			t.Fatalf("missing %s in %s", want, s)
		}
	}
	if strings.Contains(s, "password") || strings.Contains(s, `"answers"`) {
		t.Fatalf("leaked: %s", s)
	}
}

func TestCoreDeployViewWithoutAgent(t *testing.T) {
	t.Setenv("TOSSI_DEPLOY_URL", "")
	if v := coreDeployView(context.Background()); v["why"] == nil {
		t.Fatalf("%v", v)
	}
}
