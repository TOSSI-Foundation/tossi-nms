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

// the O1 agent answers with what it was asked and what it got (smoAgent and smoDo are the SMO proxy tests' own helpers)
func o1Router(t *testing.T, admin func(func(*gin.Context)) func(*gin.Context)) *httptest.Server {
	agent := smoAgent(t)
	t.Setenv("TOSSI_O1_URL", agent.URL)
	t.Setenv("TOSSI_O1_TOKEN", "o1-token")
	gin.SetMode(gin.TestMode)
	r := gin.New()
	AddO1Proxy(r, admin)
	srv := httptest.NewServer(r)
	t.Cleanup(srv.Close)
	return srv
}

func notAdmin(h func(*gin.Context)) func(*gin.Context) {
	return func(c *gin.Context) { c.AbortWithStatus(http.StatusForbidden) }
}

func asAdmin(h func(*gin.Context)) func(*gin.Context) { return h }

// what is connected is read as the agent's own routes, with the agent's token added here and never the NMS's own token or cookie
func TestTheO1PagesReadTheAgentWithItsOwnToken(t *testing.T) {
	srv := o1Router(t, nil)
	for _, path := range []string{"/config", "/rans", "/rans/ran1/status", "/jobs", "/jobs/20261119101500-ab12cd?offset=80"} {
		code, got := smoDo(t, http.MethodGet, srv.URL+"/api/o1"+path, "")
		route, query, _ := strings.Cut(path, "?")
		want := "GET /api/o1" + route + "?" + query + " auth=Bearer o1-token cookie= body="
		if code != http.StatusOK || got != want {
			t.Fatalf("%s: %d %q, want %q", path, code, got, want)
		}
	}
}

func TestOnlyTheO1AgentsRoutesAreForwarded(t *testing.T) {
	srv := o1Router(t, asAdmin)
	for _, c := range []struct{ method, path string }{
		{http.MethodGet, "/nothing"},
		{http.MethodGet, "/status"},
		{http.MethodGet, "/rans/"},
		{http.MethodGet, "/rans/ran1"},            // the agent has no single-RAN read: only PUT and DELETE
		{http.MethodGet, "/rans/ran1/deploy"},     // a deploy is a POST
		{http.MethodGet, "/rans/ran1/kubeconfig"}, // never a route
		{http.MethodGet, "/rans/RAN1/status"},     // the agent's name rule: lower case
		{http.MethodGet, "/rans/r/status"},        // and 2 to 31 characters
		{http.MethodGet, "/rans/../jobs"},
		{http.MethodGet, "/rans/ran1/../../config"},
		{http.MethodGet, "/jobs/a/b"},
		{http.MethodPost, "/rans/ran1/status"},
		{http.MethodPost, "/rans/ran1/bundle"},
		{http.MethodPost, "/rans/ran1/other"},
		{http.MethodPost, "/rans/ran1"},
		{http.MethodPost, "/jobs"},
		{http.MethodPost, "/jobs/x/y/cancel"},
		{http.MethodPut, "/rans"},
		{http.MethodPut, "/rans/ran1/deploy"},
		{http.MethodDelete, "/rans"},
		{http.MethodDelete, "/rans/ran1/stop"},
		{http.MethodDelete, "/jobs/x"},
	} {
		if code, got := smoDo(t, c.method, srv.URL+"/api/o1"+c.path, "{}"); code != http.StatusNotFound {
			t.Fatalf("%s %s: %d %q, want 404", c.method, c.path, code, got)
		}
	}
}

// a check changes nothing, so any signed-in user may ask for one; everything else that changes something or carries a secret goes
// through the admin check
func TestO1ChecksAreForAllAndChangesForAdminsOnly(t *testing.T) {
	srv := o1Router(t, notAdmin)
	if code, got := smoDo(t, http.MethodPost, srv.URL+"/api/o1/rans/ran1/check", `{}`); code != http.StatusOK || !strings.Contains(got, "POST /api/o1/rans/ran1/check") {
		t.Fatalf("check: %d %q", code, got)
	}
	for _, path := range []string{"/config", "/rans", "/rans/ran1/status", "/jobs"} {
		if code, _ := smoDo(t, http.MethodGet, srv.URL+"/api/o1"+path, ""); code != http.StatusOK {
			t.Fatalf("%s: %d", path, code)
		}
	}
	for _, c := range []struct{ method, path string }{
		{http.MethodPost, "/rans"},
		{http.MethodPut, "/rans/ran1"},
		{http.MethodDelete, "/rans/ran1"},
		{http.MethodPost, "/rans/ran1/deploy"},
		{http.MethodPost, "/rans/ran1/verify"}, // the deep look writes a value to the live gNB and puts it back
		{http.MethodPost, "/rans/ran1/pm"},
		{http.MethodPost, "/rans/ran1/stop"},
		{http.MethodGet, "/rans/ran1/bundle"}, // the pods' logs and events
		{http.MethodPost, "/jobs/20261119101500-ab12cd/cancel"},
	} {
		if code, got := smoDo(t, c.method, srv.URL+"/api/o1"+c.path, "{}"); code != http.StatusForbidden {
			t.Fatalf("%s %s: %d %q, want 403 for a person who is not an admin", c.method, c.path, code, got)
		}
	}
}

// the body of an add carries the RAN cluster's kubeconfig: it reaches the agent whole, with the agent's token and not the caller's
func TestAnAdminsRanReachesTheAgentWithItsBody(t *testing.T) {
	srv := o1Router(t, asAdmin)
	for _, c := range []struct{ method, path, body string }{
		{http.MethodPost, "/rans", `{"name":"ran1","kubeconfig":"apiVersion: v1\nkind: Config","node_ip":"192.168.1.117","ws_host":"192.168.1.117"}`},
		{http.MethodPut, "/rans/ran1", `{"pm_target":"http://192.168.1.50:8080/pm"}`},
		{http.MethodPost, "/rans/ran1/stop", `{"confirm":"stop"}`},
		{http.MethodPost, "/rans/ran1/verify", `{"deep":true}`},
	} {
		code, got := smoDo(t, c.method, srv.URL+"/api/o1"+c.path, c.body)
		want := c.method + " /api/o1" + c.path + "? auth=Bearer o1-token cookie= body=" + c.body
		if code != http.StatusOK || got != want {
			t.Fatalf("%s %s: %d %q, want %q", c.method, c.path, code, got, want)
		}
	}
	if code, got := smoDo(t, http.MethodDelete, srv.URL+"/api/o1/rans/ran1", ""); code != http.StatusOK || !strings.HasPrefix(got, "DELETE /api/o1/rans/ran1? auth=Bearer o1-token") {
		t.Fatalf("delete: %d %q", code, got)
	}
	if code, got := smoDo(t, http.MethodGet, srv.URL+"/api/o1/rans/ran1/bundle", ""); code != http.StatusOK || !strings.HasPrefix(got, "GET /api/o1/rans/ran1/bundle? auth=Bearer o1-token") {
		t.Fatalf("bundle: %d %q", code, got)
	}
}

func TestAnO1BodyOverTheLimitIsRefusedNotCutShort(t *testing.T) {
	srv := o1Router(t, asAdmin)
	big := `{"kubeconfig":"` + strings.Repeat("a", o1BodyMax) + `"}`
	for _, c := range []struct{ method, path string }{{http.MethodPost, "/rans"}, {http.MethodPut, "/rans/ran1"}, {http.MethodPost, "/rans/ran1/check"}} {
		if code, _ := smoDo(t, c.method, srv.URL+"/api/o1"+c.path, big); code != http.StatusRequestEntityTooLarge {
			t.Fatalf("%s %s with a body over 1 MB: %d, want 413", c.method, c.path, code)
		}
	}
}

// the NMS without the agent says so in plain words, for every call, so the pages show what is missing
func TestWithoutTheO1AgentTheAnswerSaysWhatIsMissing(t *testing.T) {
	t.Setenv("TOSSI_O1_URL", "")
	gin.SetMode(gin.TestMode)
	r := gin.New()
	AddO1Proxy(r, nil)
	srv := httptest.NewServer(r)
	t.Cleanup(srv.Close)
	for _, m := range []string{http.MethodGet, http.MethodPost, http.MethodPut, http.MethodDelete} {
		code, got := smoDo(t, m, srv.URL+"/api/o1/rans", "{}")
		if code != http.StatusServiceUnavailable || !strings.Contains(got, "TOSSI_O1_URL") {
			t.Fatalf("%s: %d %q", m, code, got)
		}
	}
}

func TestAnO1AddressThatIsNotValidConnectsNothing(t *testing.T) {
	t.Setenv("TOSSI_O1_URL", "not an address")
	gin.SetMode(gin.TestMode)
	r := gin.New()
	AddO1Proxy(r, nil) // logs and registers nothing: the router answers 404, never a panic
	srv := httptest.NewServer(r)
	t.Cleanup(srv.Close)
	if code, _ := smoDo(t, http.MethodGet, srv.URL+"/api/o1/rans", ""); code != http.StatusNotFound {
		t.Fatalf("got %d, want 404", code)
	}
}

// the O1 and the RIC proxies are two routes on one router: a call for one never reaches the other agent
func TestTheO1AndTheRicProxiesDoNotMix(t *testing.T) {
	o1Agent, ricAgent := smoAgent(t), smoAgent(t)
	t.Setenv("TOSSI_O1_URL", o1Agent.URL)
	t.Setenv("TOSSI_O1_TOKEN", "o1-token")
	t.Setenv("TOSSI_RIC_URL", ricAgent.URL)
	t.Setenv("TOSSI_RIC_TOKEN", "ric-token")
	gin.SetMode(gin.TestMode)
	r := gin.New()
	AddO1Proxy(r, nil)
	AddRicProxy(r, nil)
	srv := httptest.NewServer(r)
	t.Cleanup(srv.Close)
	if _, got := smoDo(t, http.MethodGet, srv.URL+"/api/o1/rans", ""); !strings.Contains(got, "auth=Bearer o1-token") {
		t.Fatalf("o1: %q", got)
	}
	if _, got := smoDo(t, http.MethodGet, srv.URL+"/api/ric/status", ""); !strings.Contains(got, "auth=Bearer ric-token") {
		t.Fatalf("ric: %q", got)
	}
}
