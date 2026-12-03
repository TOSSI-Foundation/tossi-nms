// SPDX-FileCopyrightText: 2026 coRAN LABS Private Limited
// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

package webui_service

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
)

func servicesRouter(t *testing.T, admin func(func(*gin.Context)) func(*gin.Context)) *httptest.Server {
	agent := smoAgent(t)
	t.Setenv("TOSSI_AGENT_CONTROL_URL", agent.URL)
	t.Setenv("TOSSI_AGENT_CONTROL_TOKEN", "control-token")
	gin.SetMode(gin.TestMode)
	r := gin.New()
	AddServicesProxy(r, admin)
	srv := httptest.NewServer(r)
	t.Cleanup(srv.Close)
	return srv
}

func TestTheServicesAreReadWithTheControlTokenNotTheUsers(t *testing.T) {
	srv := servicesRouter(t, nil)
	want := "GET /api/services? auth=Bearer control-token cookie= body="
	for _, path := range []string{"/api/services", "/api/services/"} {
		if code, got := smoDo(t, http.MethodGet, srv.URL+path, ""); code != http.StatusOK || got != want {
			t.Fatalf("%s: %d %q, want %q", path, code, got, want)
		}
	}
}

func TestOnlyTheControlRoutesAreForwarded(t *testing.T) {
	srv := servicesRouter(t, func(h func(*gin.Context)) func(*gin.Context) { return h })
	for _, c := range []struct{ method, path string }{
		{http.MethodGet, "/api/services/tossi-o1-agent/stop"},
		{http.MethodGet, "/api/services/other"},
		{http.MethodPost, "/api/services"},
		{http.MethodPost, "/api/services/tossi-o1-agent"},
		{http.MethodPost, "/api/services/tossi-o1-agent/disable"},
		{http.MethodPost, "/api/services/a/b/stop"},
		{http.MethodPost, "/api/services/../stop"},
		{http.MethodDelete, "/api/services"},
	} {
		if code, got := smoDo(t, c.method, srv.URL+c.path, "{}"); code != http.StatusNotFound {
			t.Fatalf("%s %s: %d %q, want 404", c.method, c.path, code, got)
		}
	}
}

func TestEveryServiceChangeIsForAdminsOnly(t *testing.T) {
	notAdmin := func(h func(*gin.Context)) func(*gin.Context) {
		return func(c *gin.Context) { c.AbortWithStatus(http.StatusForbidden) }
	}
	srv := servicesRouter(t, notAdmin)
	if code, _ := smoDo(t, http.MethodGet, srv.URL+"/api/services", ""); code != http.StatusOK {
		t.Fatalf("read: %d", code)
	}
	for _, verb := range []string{"start", "stop", "restart"} {
		if code, got := smoDo(t, http.MethodPost, srv.URL+"/api/services/tossi-o1-agent/"+verb, ""); code != http.StatusForbidden {
			t.Fatalf("%s: %d %q, want 403 for a person who is not an admin", verb, code, got)
		}
	}
}

func TestAnAdminsActionReachesTheControlService(t *testing.T) {
	srv := servicesRouter(t, func(h func(*gin.Context)) func(*gin.Context) { return h })
	code, got := smoDo(t, http.MethodPost, srv.URL+"/api/services/tossi-o1-agent/restart", "")
	want := "POST /api/services/tossi-o1-agent/restart? auth=Bearer control-token cookie= body="
	if code != http.StatusOK || got != want {
		t.Fatalf("restart: %d %q, want %q", code, got, want)
	}
}

func TestWithoutAgentControlTheAnswerSaysWhatIsMissing(t *testing.T) {
	t.Setenv("TOSSI_AGENT_CONTROL_URL", "")
	gin.SetMode(gin.TestMode)
	r := gin.New()
	AddServicesProxy(r, nil)
	srv := httptest.NewServer(r)
	t.Cleanup(srv.Close)
	for _, m := range []string{http.MethodGet, http.MethodPost} {
		code, got := smoDo(t, m, srv.URL+"/api/services", "{}")
		if code != http.StatusServiceUnavailable || !strings.Contains(got, `"agent control is not connected to this NMS (TOSSI_AGENT_CONTROL_URL)"`) {
			t.Fatalf("%s: %d %q", m, code, got)
		}
	}
}
