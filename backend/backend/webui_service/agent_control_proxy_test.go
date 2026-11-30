// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

package webui_service

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
)

func agentControlRouter(t *testing.T, admin func(func(*gin.Context)) func(*gin.Context)) *httptest.Server {
	sw := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, r.Method+" "+r.URL.Path+" auth="+r.Header.Get("Authorization")+" cookie="+r.Header.Get("Cookie"))
	}))
	t.Cleanup(sw.Close)
	t.Setenv("TOSSI_AGENT_CONTROL_URL", sw.URL)
	t.Setenv("TOSSI_AGENT_CONTROL_TOKEN", "agent-control-token")
	gin.SetMode(gin.TestMode)
	r := gin.New()
	AddAgentControlProxy(r, admin)
	srv := httptest.NewServer(r)
	t.Cleanup(srv.Close)
	return srv
}

// Q137: the list is read with Agent Control's own token, never the NMS user's; on/off is an admin's
func TestAgentControlIsReadByAllAndUsedByAdminsOnly(t *testing.T) {
	srv := agentControlRouter(t, func(h func(*gin.Context)) func(*gin.Context) {
		return func(c *gin.Context) { c.AbortWithStatus(http.StatusForbidden) }
	})
	req, _ := http.NewRequest(http.MethodGet, srv.URL+"/api/agent-control", nil)
	req.Header.Set("Authorization", "Bearer user")
	req.Header.Set("Cookie", "user_token=x")
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	b, _ := io.ReadAll(res.Body)
	res.Body.Close()
	if res.StatusCode != http.StatusOK || string(b) != "GET /api/agent-control auth=Bearer agent-control-token cookie=" {
		t.Fatalf("read: %d %q", res.StatusCode, b)
	}
	res, err = http.Post(srv.URL+"/api/agent-control", "application/json", strings.NewReader(`{"name":"tossi-deploy.service","action":"stop"}`))
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != http.StatusForbidden {
		t.Fatalf("a non-admin turned something off: %d", res.StatusCode)
	}
}

func TestWithoutAgentControlTheNmsSaysSo(t *testing.T) {
	t.Setenv("TOSSI_AGENT_CONTROL_URL", "")
	gin.SetMode(gin.TestMode)
	r := gin.New()
	AddAgentControlProxy(r, nil)
	srv := httptest.NewServer(r)
	defer srv.Close()
	res, err := http.Get(srv.URL + "/api/agent-control")
	if err != nil {
		t.Fatal(err)
	}
	b, _ := io.ReadAll(res.Body)
	res.Body.Close()
	if res.StatusCode != http.StatusServiceUnavailable || !strings.Contains(string(b), "TOSSI_AGENT_CONTROL_URL") {
		t.Fatalf("%d %q", res.StatusCode, b)
	}
}
