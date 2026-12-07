// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

package webui_service

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
)

// the agents' master: answers what it was sent (the op, the password it got, the token it was called with)
func fakeMaster(t *testing.T) *httptest.Server {
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var b map[string]any
		_ = json.NewDecoder(r.Body).Decode(&b)
		_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "op": b["op"], "password": b["password"],
			"auth": r.Header.Get("Authorization"), "path": r.URL.Path})
	}))
}

func agentsRouter(t *testing.T, admin bool) *gin.Engine {
	m := fakeMaster(t)
	t.Cleanup(m.Close)
	t.Setenv("TOSSI_AGENTS_URL", m.URL)
	t.Setenv("TOSSI_AGENTS_TOKEN", "op-token")
	gin.SetMode(gin.TestMode)
	r := gin.New()
	isAdmin := func(h func(*gin.Context)) func(*gin.Context) {
		return func(c *gin.Context) {
			if !admin {
				c.JSON(http.StatusForbidden, gin.H{"error": "admin access required"})
				return
			}
			h(c)
		}
	}
	AddAgentsProxy(r, isAdmin)
	return r
}

// through a real server: the reverse proxy needs a real connection (a recorder has no CloseNotify)
func postServers(r *gin.Engine, body string) (int, map[string]any) {
	srv := httptest.NewServer(r)
	defer srv.Close()
	req, _ := http.NewRequest(http.MethodPost, srv.URL+"/api/agents/api/v1/agents/servers", strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer the-nms-users-own")
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return 0, nil
	}
	defer res.Body.Close()
	out := map[string]any{}
	b, _ := io.ReadAll(res.Body)
	_ = json.Unmarshal(b, &out)
	return res.StatusCode, out
}

func TestAnAdminAddsAndConnectsAServerWithTheAgentsToken(t *testing.T) {
	r := agentsRouter(t, true)
	for _, op := range []string{"add", "connect", "remove", "scan", "rediscover", "stacks"} {
		code, out := postServers(r, `{"op":"`+op+`","address":"192.0.2.10","user":"ubuntu","password":"pw"}`)
		if code != http.StatusOK || out["op"] != op || out["auth"] != "Bearer op-token" {
			t.Fatalf("%s: got %d %v", op, code, out)
		}
	}
	_, out := postServers(r, `{"op":"add","address":"192.0.2.10","user":"ubuntu","password":"pw"}`)
	if out["password"] != "pw" {
		t.Fatalf("the password must reach the agents (they install their key with it): %v", out)
	}
}

func TestAnOperationTheNmsDoesNotSendIsRefused(t *testing.T) {
	r := agentsRouter(t, true)
	if code, _ := postServers(r, `{"op":"hide","address":"192.0.2.10"}`); code != http.StatusForbidden {
		t.Fatalf("hide: got %d", code)
	}
	if code, _ := postServers(r, `not json`); code != http.StatusBadRequest {
		t.Fatalf("bad body: got %d", code)
	}
}

func TestOnlyAnAdminChangesServers(t *testing.T) {
	r := agentsRouter(t, false)
	if code, _ := postServers(r, `{"op":"add","address":"192.0.2.10","user":"ubuntu","password":"pw"}`); code != http.StatusForbidden {
		t.Fatalf("non-admin add: got %d", code)
	}
}

func TestAnAdminSendsIntentsModelsAndChangeDecisionsWithTheAgentsToken(t *testing.T) {
	r := agentsRouter(t, true)
	srv := httptest.NewServer(r)
	defer srv.Close()
	post := func(path, body string) (int, map[string]any) {
		req, _ := http.NewRequest(http.MethodPost, srv.URL+"/api/agents"+path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		out := map[string]any{}
		b, _ := io.ReadAll(res.Body)
		_ = json.Unmarshal(b, &out)
		return res.StatusCode, out
	}
	for path, body := range map[string]string{
		"/api/v1/agents/intent":                          `{"intent":"Is my network healthy?"}`,
		"/api/v1/agents/models":                          `{"op":"test","main":{"url":"100.95.194.6:8084"}}`,
		"/api/v1/agents/kb":                              `{"op":"test","mode":"local","url":"100.64.0.5:16080"}`,
		"/api/v1/agents/execute":                         `{"change_id":"c1"}`,
		"/api/v1/agents/reject":                          `{"change_id":"c1"}`,
		"/api/v1/agents/change-records/plan-1a2b/answer": `{"answers":{"accept-risks":"accept"},"run":true}`,
		"/api/v1/agents/change-records/txn-9/cancel":     `{}`,
		"/api/v1/agents/ran-layers":                      `{"op":"kill","on":true}`,
	} {
		code, out := post(path, body)
		if code != http.StatusOK || out["auth"] != "Bearer op-token" || out["path"] != path {
			t.Fatalf("%s: got %d %v", path, code, out)
		}
	}
	if code, _ := post("/api/v1/agents/models", `{"op":"delete"}`); code != http.StatusForbidden {
		t.Fatalf("an op the NMS does not send must be refused, got %d", code)
	}
	if code, _ := post("/api/v1/agents/kb", `{"op":"delete"}`); code != http.StatusForbidden {
		t.Fatalf("a TossiKB op the NMS does not send must be refused, got %d", code)
	}
	if code, _ := post("/api/v1/agents/ran-layers", `{"op":"autonomy","level":"act"}`); code != http.StatusOK {
		t.Fatalf("the RAN layers agent's autonomy is an admin's to set, got %d", code)
	}
	if code, _ := post("/api/v1/agents/ran-layers", `{"op":"tools"}`); code != http.StatusForbidden {
		t.Fatalf("a RAN layers op the NMS does not send must be refused, got %d", code)
	}
	if code, _ := post("/api/v1/agents/change-records/plan-1/delete", `{}`); code != http.StatusMethodNotAllowed {
		t.Fatalf("a change operation the NMS does not send must be refused, got %d", code)
	}
	if code, _ := post("/api/v1/agents/remediate", `{}`); code != http.StatusMethodNotAllowed {
		t.Fatalf("a write the NMS does not send must be refused, got %d", code)
	}
}

func TestOnlyAnAdminSendsIntents(t *testing.T) {
	r := agentsRouter(t, false)
	srv := httptest.NewServer(r)
	defer srv.Close()
	res, err := http.Post(srv.URL+"/api/agents/api/v1/agents/intent", "application/json", strings.NewReader(`{"intent":"x"}`))
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != http.StatusForbidden {
		t.Fatalf("non-admin intent: got %d", res.StatusCode)
	}
}
