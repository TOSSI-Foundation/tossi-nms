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

// the RIC agent answers with what it was asked and what it got (smoAgent and smoDo are the SMO proxy tests' own helpers: the same
// stand-in agent and the same caller, with the NMS user's token and cookie)
func ricRouter(t *testing.T, admin func(func(*gin.Context)) func(*gin.Context)) *httptest.Server {
	agent := smoAgent(t)
	t.Setenv("TOSSI_RIC_URL", agent.URL)
	t.Setenv("TOSSI_RIC_TOKEN", "ric-token")
	gin.SetMode(gin.TestMode)
	r := gin.New()
	AddRicProxy(r, admin)
	srv := httptest.NewServer(r)
	t.Cleanup(srv.Close)
	return srv
}

// what is deployed is read as the agent's own routes, with the agent's token added here and never the NMS's own token or cookie
func TestTheRicPagesReadTheAgentWithItsOwnToken(t *testing.T) {
	srv := ricRouter(t, nil)
	for _, path := range []string{"/flavours", "/targets", "/servers", "/servers?fresh=1", "/status?target=edge1", "/status", "/registration", "/e2/nodes", "/xapps", "/jobs", "/jobs/20261120102417-026dd7?offset=120"} {
		code, got := smoDo(t, http.MethodGet, srv.URL+"/api/ric"+path, "")
		route, query, _ := strings.Cut(path, "?")
		want := "GET /api/ric" + route + "?" + query + " auth=Bearer ric-token cookie= body="
		if code != http.StatusOK || got != want {
			t.Fatalf("%s: %d %q, want %q", path, code, got, want)
		}
	}
}

func TestOnlyTheRicAgentsRoutesAreForwarded(t *testing.T) {
	srv := ricRouter(t, nil)
	for _, c := range []struct{ method, path string }{
		{http.MethodGet, "/nothing"},
		{http.MethodGet, "/components"}, // the SMO agent has it, the RIC agent does not (its status carries the components)
		{http.MethodGet, "/jobs/../status"},
		{http.MethodGet, "/jobs/a/b"},
		{http.MethodPost, "/status"},
		{http.MethodPost, "/registration"},
		{http.MethodPost, "/jobs"},
		{http.MethodPost, "/jobs/x/y/cancel"},
		{http.MethodPost, "/xapps/a/b/install"},
		{http.MethodGet, "/xapps/handover-xapp/install"},
		{http.MethodDelete, "/deploy"},
		{http.MethodPut, "/targets"},
	} {
		if code, got := smoDo(t, c.method, srv.URL+"/api/ric"+c.path, "{}"); code != http.StatusNotFound {
			t.Fatalf("%s %s: %d %q, want 404", c.method, c.path, code, got)
		}
	}
}

// a check changes nothing, so any signed-in user may ask for one; everything that changes something goes through the admin check
func TestRicChecksAreForAllAndChangesForAdminsOnly(t *testing.T) {
	notAdmin := func(h func(*gin.Context)) func(*gin.Context) {
		return func(c *gin.Context) { c.AbortWithStatus(http.StatusForbidden) }
	}
	srv := ricRouter(t, notAdmin)
	if code, got := smoDo(t, http.MethodPost, srv.URL+"/api/ric/check", `{"install_kubernetes":true,"target":"edge1"}`); code != http.StatusOK || !strings.Contains(got, `body={"install_kubernetes":true,"target":"edge1"}`) {
		t.Fatalf("check: %d %q", code, got)
	}
	for _, path := range []string{"/status", "/servers", "/registration", "/flavours", "/a1/policies", "/xapps/handover-xapp/config"} {
		if code, _ := smoDo(t, http.MethodGet, srv.URL+"/api/ric"+path, ""); code != http.StatusOK {
			t.Fatalf("%s: %d", path, code)
		}
	}
	for _, path := range []string{"/deploy", "/reinstall", "/accept", "/stop", "/targets", "/jobs/20261120102417-026dd7/cancel", "/xapps/handover-xapp/install", "/xapps/handover-xapp/remove", "/xapps/handover-xapp/config", "/a1/policies/20100/ho-1", "/a1/policies/20100/ho-1/delete"} {
		if code, got := smoDo(t, http.MethodPost, srv.URL+"/api/ric"+path, "{}"); code != http.StatusForbidden {
			t.Fatalf("%s: %d %q, want 403 for a person who is not an admin", path, code, got)
		}
	}
}

func TestAnAdminsRicChangeReachesTheAgentWithItsBody(t *testing.T) {
	asAdmin := func(h func(*gin.Context)) func(*gin.Context) { return h }
	srv := ricRouter(t, asAdmin)
	code, got := smoDo(t, http.MethodPost, srv.URL+"/api/ric/reinstall", `{"confirm":"reinstall","target":"host"}`)
	want := `POST /api/ric/reinstall? auth=Bearer ric-token cookie= body={"confirm":"reinstall","target":"host"}`
	if code != http.StatusOK || got != want {
		t.Fatalf("reinstall: %d %q, want %q", code, got, want)
	}
}

func TestARicBodyOverTheLimitIsRefusedNotCutShort(t *testing.T) {
	srv := ricRouter(t, func(h func(*gin.Context)) func(*gin.Context) { return h })
	big := `{"x":"` + strings.Repeat("a", ricBodyMax) + `"}`
	if code, _ := smoDo(t, http.MethodPost, srv.URL+"/api/ric/check", big); code != http.StatusRequestEntityTooLarge {
		t.Fatalf("a body over 1 MB: %d, want 413", code)
	}
}

// the NMS without the agent says so in plain words, for every call, so the pages show what is missing
func TestWithoutTheRicAgentTheAnswerSaysWhatIsMissing(t *testing.T) {
	t.Setenv("TOSSI_RIC_URL", "")
	gin.SetMode(gin.TestMode)
	r := gin.New()
	AddRicProxy(r, nil)
	srv := httptest.NewServer(r)
	t.Cleanup(srv.Close)
	for _, m := range []string{http.MethodGet, http.MethodPost} {
		code, got := smoDo(t, m, srv.URL+"/api/ric/status", "{}")
		if code != http.StatusServiceUnavailable || !strings.Contains(got, "TOSSI_RIC_URL") {
			t.Fatalf("%s: %d %q", m, code, got)
		}
	}
}

func TestARicAddressThatIsNotValidConnectsNothing(t *testing.T) {
	t.Setenv("TOSSI_RIC_URL", "not an address")
	gin.SetMode(gin.TestMode)
	r := gin.New()
	AddRicProxy(r, nil) // logs and registers nothing: the router answers 404, never a panic
	srv := httptest.NewServer(r)
	t.Cleanup(srv.Close)
	if code, _ := smoDo(t, http.MethodGet, srv.URL+"/api/ric/status", ""); code != http.StatusNotFound {
		t.Fatalf("got %d, want 404", code)
	}
}

// the RIC and the SMO proxies are two routes on one router: a call for one never reaches the other agent
func TestTheRicAndTheSmoProxiesDoNotMix(t *testing.T) {
	ricAgent, smo := smoAgent(t), smoAgent(t)
	t.Setenv("TOSSI_RIC_URL", ricAgent.URL)
	t.Setenv("TOSSI_RIC_TOKEN", "ric-token")
	t.Setenv("TOSSI_SMO_URL", smo.URL)
	t.Setenv("TOSSI_SMO_TOKEN", "smo-token")
	gin.SetMode(gin.TestMode)
	r := gin.New()
	AddSmoProxy(r, nil)
	AddRicProxy(r, nil)
	srv := httptest.NewServer(r)
	t.Cleanup(srv.Close)
	if _, got := smoDo(t, http.MethodGet, srv.URL+"/api/ric/status", ""); !strings.Contains(got, "auth=Bearer ric-token") {
		t.Fatalf("ric: %q", got)
	}
	if _, got := smoDo(t, http.MethodGet, srv.URL+"/api/smo/status", ""); !strings.Contains(got, "auth=Bearer smo-token") {
		t.Fatalf("smo: %q", got)
	}
}
