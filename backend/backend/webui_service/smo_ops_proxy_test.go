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

func smoOpsRouter(t *testing.T, admin func(func(*gin.Context)) func(*gin.Context)) *httptest.Server {
	agent := smoAgent(t)
	t.Setenv("TOSSI_SMO_OPS_URL", agent.URL)
	t.Setenv("TOSSI_SMO_OPS_TOKEN", "ops-token")
	gin.SetMode(gin.TestMode)
	r := gin.New()
	AddSmoOpsProxy(r, admin)
	srv := httptest.NewServer(r)
	t.Cleanup(srv.Close)
	return srv
}

// what the ops agent sees is read through its own routes with its own token, never the NMS's token or cookie
func TestTheOpsPageReadsTheAgentWithItsOwnToken(t *testing.T) {
	srv := smoOpsRouter(t, nil)
	for _, path := range []string{"/status", "/notifications", "/incidents", "/incidents?all=1", "/incidents/ab12cd34ef", "/activity", "/learned", "/governance", "/llm"} {
		code, got := smoDo(t, http.MethodGet, srv.URL+"/api/smo-ops"+path, "")
		route, query, _ := strings.Cut(path, "?")
		want := "GET /api/smo-ops" + route + "?" + query + " auth=Bearer ops-token cookie= body="
		if code != http.StatusOK || got != want {
			t.Fatalf("%s: %d %q, want %q", path, code, got, want)
		}
	}
}

func TestOnlyTheOpsAgentsRoutesAreForwarded(t *testing.T) {
	srv := smoOpsRouter(t, func(h func(*gin.Context)) func(*gin.Context) { return h })
	for _, c := range []struct{ method, path string }{
		{http.MethodGet, "/nothing"},
		{http.MethodGet, "/incidents/../status"},
		{http.MethodGet, "/incidents/a/b"},
		{http.MethodGet, "/incidents/a/approve"},
		{http.MethodGet, "/scan"},
		{http.MethodPost, "/status"},
		{http.MethodPost, "/incidents"},
		{http.MethodPost, "/incidents/a"},
		{http.MethodPost, "/incidents/a/delete"},
		{http.MethodPost, "/incidents/a/b/approve"},
		{http.MethodPost, "/llm/other"},
		{http.MethodDelete, "/llm"},
		{http.MethodPut, "/governance"},
	} {
		if code, got := smoDo(t, c.method, srv.URL+"/api/smo-ops"+c.path, "{}"); code != http.StatusNotFound {
			t.Fatalf("%s %s: %d %q, want 404", c.method, c.path, code, got)
		}
	}
}

// every change goes through the admin check; reading does not
func TestEveryOpsChangeIsForAdminsOnly(t *testing.T) {
	notAdmin := func(h func(*gin.Context)) func(*gin.Context) {
		return func(c *gin.Context) { c.AbortWithStatus(http.StatusForbidden) }
	}
	srv := smoOpsRouter(t, notAdmin)
	for _, path := range []string{"/status", "/notifications", "/governance", "/llm"} {
		if code, _ := smoDo(t, http.MethodGet, srv.URL+"/api/smo-ops"+path, ""); code != http.StatusOK {
			t.Fatalf("%s: %d", path, code)
		}
	}
	for _, path := range []string{"/incidents/ab12/approve", "/incidents/ab12/hold", "/incidents/ab12/reopen", "/incidents/ab12/answer", "/incidents/ab12/revert", "/governance", "/llm", "/llm/test", "/llm/clear", "/scan"} {
		if code, got := smoDo(t, http.MethodPost, srv.URL+"/api/smo-ops"+path, "{}"); code != http.StatusForbidden {
			t.Fatalf("%s: %d %q, want 403 for a person who is not an admin", path, code, got)
		}
	}
}

func TestAnAdminsAnswerReachesTheOpsAgentWithItsBody(t *testing.T) {
	srv := smoOpsRouter(t, func(h func(*gin.Context)) func(*gin.Context) { return h })
	code, got := smoDo(t, http.MethodPost, srv.URL+"/api/smo-ops/incidents/ab12cd/answer", `{"choice":"ask","note":"the db was down"}`)
	want := `POST /api/smo-ops/incidents/ab12cd/answer? auth=Bearer ops-token cookie= body={"choice":"ask","note":"the db was down"}`
	if code != http.StatusOK || got != want {
		t.Fatalf("answer: %d %q, want %q", code, got, want)
	}
}

func TestAnOpsBodyOverTheLimitIsRefusedNotCutShort(t *testing.T) {
	srv := smoOpsRouter(t, func(h func(*gin.Context)) func(*gin.Context) { return h })
	big := `{"x":"` + strings.Repeat("a", smoBodyMax) + `"}`
	if code, _ := smoDo(t, http.MethodPost, srv.URL+"/api/smo-ops/governance", big); code != http.StatusRequestEntityTooLarge {
		t.Fatalf("a body over 1 MB: %d, want 413", code)
	}
}

func TestWithoutTheOpsAgentTheAnswerSaysWhatIsMissing(t *testing.T) {
	t.Setenv("TOSSI_SMO_OPS_URL", "")
	gin.SetMode(gin.TestMode)
	r := gin.New()
	AddSmoOpsProxy(r, nil)
	srv := httptest.NewServer(r)
	t.Cleanup(srv.Close)
	for _, m := range []string{http.MethodGet, http.MethodPost} {
		code, got := smoDo(t, m, srv.URL+"/api/smo-ops/status", "{}")
		if code != http.StatusServiceUnavailable || !strings.Contains(got, "TOSSI_SMO_OPS_URL") {
			t.Fatalf("%s: %d %q", m, code, got)
		}
	}
}

func TestAnOpsAddressThatIsNotValidConnectsNothing(t *testing.T) {
	t.Setenv("TOSSI_SMO_OPS_URL", "not an address")
	gin.SetMode(gin.TestMode)
	r := gin.New()
	AddSmoOpsProxy(r, nil)
	srv := httptest.NewServer(r)
	t.Cleanup(srv.Close)
	if code, _ := smoDo(t, http.MethodGet, srv.URL+"/api/smo-ops/status", ""); code != http.StatusNotFound {
		t.Fatalf("an invalid address: %d, want 404", code)
	}
}
