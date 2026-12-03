// SPDX-FileCopyrightText: 2026 coRAN LABS Private Limited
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
