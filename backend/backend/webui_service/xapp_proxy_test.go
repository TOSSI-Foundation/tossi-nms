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

func xappRouter(t *testing.T, admin func(func(*gin.Context)) func(*gin.Context)) *httptest.Server {
	agent := smoAgent(t)
	t.Setenv("TOSSI_XAPP_URL", agent.URL)
	t.Setenv("TOSSI_XAPP_TOKEN", "xapp-token")
	gin.SetMode(gin.TestMode)
	r := gin.New()
	AddXappProxy(r, admin)
	srv := httptest.NewServer(r)
	t.Cleanup(srv.Close)
	return srv
}

// reads go to the agent with ITS token, never the NMS user's token or cookie
func TestTheXappPageReadsTheAgentWithItsOwnToken(t *testing.T) {
	srv := xappRouter(t, nil)
	for _, path := range []string{"/status", "/targets", "/xapps", "/jobs", "/jobs/20261129102417-026dd7", "/xapps/kpimon/config"} {
		code, got := smoDo(t, http.MethodGet, srv.URL+"/api/xapp"+path, "")
		if code != http.StatusOK || !strings.HasPrefix(got, "GET /api/xapp"+path) || !strings.Contains(got, "auth=Bearer xapp-token cookie= ") {
			t.Fatalf("%s: %d %q", path, code, got)
		}
	}
}

// an xApp pod's log reaches the agent with ITS token, for an admin; anyone else is refused, and the path is exact
func TestAnXappsPodLogIsForAdminsOnly(t *testing.T) {
	srv := xappRouter(t, nil)
	path := "/xapps/handover-xapp/logs?tail=200&pod=handover-xapp-1&container=handover-xapp"
	code, got := smoDo(t, http.MethodGet, srv.URL+"/api/xapp"+path, "")
	if code != http.StatusOK || !strings.HasPrefix(got, "GET /api/xapp"+path) || !strings.Contains(got, "auth=Bearer xapp-token cookie= ") {
		t.Fatalf("%s: %d %q", path, code, got)
	}
	notAdmin := func(h func(*gin.Context)) func(*gin.Context) {
		return func(c *gin.Context) { c.AbortWithStatus(http.StatusForbidden) }
	}
	srv = xappRouter(t, notAdmin)
	if code, got := smoDo(t, http.MethodGet, srv.URL+"/api/xapp/xapps/handover-xapp/logs", ""); code != http.StatusForbidden {
		t.Fatalf("a log for a person who is not an admin: %d %q, want 403", code, got)
	}
	for _, bad := range []string{"/xapps/KPI/logs", "/xapps/a/b/logs", "/xapps/kpimon/log"} {
		if code, got := smoDo(t, http.MethodGet, srv.URL+"/api/xapp"+bad, ""); code != http.StatusNotFound {
			t.Fatalf("%s: %d %q, want 404", bad, code, got)
		}
	}
	if code, _ := smoDo(t, http.MethodPost, srv.URL+"/api/xapp/xapps/kpimon/logs", "{}"); code != http.StatusNotFound {
		t.Fatalf("a log is only read: POST %d, want 404", code)
	}
}

func TestOnlyTheXappAgentsRoutesAreForwarded(t *testing.T) {
	srv := xappRouter(t, nil)
	for _, c := range []struct{ method, path string }{
		{http.MethodGet, "/nothing"}, {http.MethodGet, "/onboard"}, {http.MethodPost, "/status"}, {http.MethodPost, "/xapps"},
		{http.MethodPost, "/xapps/KPI/install"}, {http.MethodPost, "/xapps/a/b/install"}, {http.MethodGet, "/xapps/kpimon/install"},
		{http.MethodPost, "/a1/policies/20100/x"}, {http.MethodDelete, "/xapps/kpimon/remove"}, {http.MethodGet, "/jobs/../status"},
	} {
		if code, got := smoDo(t, c.method, srv.URL+"/api/xapp"+c.path, "{}"); code != http.StatusNotFound {
			t.Fatalf("%s %s: %d %q, want 404", c.method, c.path, code, got)
		}
	}
}

// every change is for admins: onboarding, the RIC, install / remove / forget, settings, cancelling
func TestXappChangesAreForAdminsOnly(t *testing.T) {
	notAdmin := func(h func(*gin.Context)) func(*gin.Context) {
		return func(c *gin.Context) { c.AbortWithStatus(http.StatusForbidden) }
	}
	srv := xappRouter(t, notAdmin)
	for _, path := range []string{"/onboard", "/targets", "/xapps/kpimon/install", "/xapps/kpimon/remove", "/xapps/kpimon/forget",
		"/xapps/kpimon/config", "/jobs/20261129102417-026dd7/cancel"} {
		if code, got := smoDo(t, http.MethodPost, srv.URL+"/api/xapp"+path, "{}"); code != http.StatusForbidden {
			t.Fatalf("%s: %d %q, want 403 for a person who is not an admin", path, code, got)
		}
	}
	if code, _ := smoDo(t, http.MethodGet, srv.URL+"/api/xapp/xapps", ""); code != http.StatusOK {
		t.Fatalf("reading the xApps is for everyone: %d", code)
	}
}

// without the agent's address every call says what is missing, in words
func TestWithoutTheXappAgentTheNmsSaysSo(t *testing.T) {
	t.Setenv("TOSSI_XAPP_URL", "")
	gin.SetMode(gin.TestMode)
	r := gin.New()
	AddXappProxy(r, nil)
	srv := httptest.NewServer(r)
	defer srv.Close()
	code, got := smoDo(t, http.MethodGet, srv.URL+"/api/xapp/xapps", "")
	if code != http.StatusServiceUnavailable || !strings.Contains(got, "TOSSI_XAPP_URL") {
		t.Fatalf("%d %q", code, got)
	}
}
