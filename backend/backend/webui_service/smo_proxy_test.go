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

// the SMO agent: answers with what it was asked and what it got
func smoAgent(t *testing.T) *httptest.Server {
	agent := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		_, _ = io.WriteString(w, r.Method+" "+r.URL.Path+"?"+r.URL.RawQuery+" auth="+r.Header.Get("Authorization")+" cookie="+r.Header.Get("Cookie")+" body="+string(b))
	}))
	t.Cleanup(agent.Close)
	return agent
}

func smoRouter(t *testing.T, admin func(func(*gin.Context)) func(*gin.Context)) *httptest.Server {
	agent := smoAgent(t)
	t.Setenv("TOSSI_SMO_URL", agent.URL)
	t.Setenv("TOSSI_SMO_TOKEN", "smo-token")
	gin.SetMode(gin.TestMode)
	r := gin.New()
	AddSmoProxy(r, admin)
	srv := httptest.NewServer(r)
	t.Cleanup(srv.Close)
	return srv
}

func smoDo(t *testing.T, method, url, body string) (int, string) {
	req, _ := http.NewRequest(method, url, strings.NewReader(body))
	req.Header.Set("Authorization", "Bearer nms-user-token")
	req.Header.Set("Cookie", "user_token=nms")
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	b, _ := io.ReadAll(res.Body)
	return res.StatusCode, string(b)
}

// what is deployed is read as the agent's own routes, with the agent's token added here and never the NMS's own token or cookie
func TestTheSmoPagesReadTheAgentWithItsOwnToken(t *testing.T) {
	srv := smoRouter(t, nil)
	for _, path := range []string{"/flavours", "/components", "/targets", "/servers", "/servers?fresh=1", "/status?target=edge1", "/status", "/unms", "/unms/chartmuseum", "/a1", "/a1?target=edge1", "/jobs", "/jobs/20261118185856-982de3?offset=120"} {
		code, got := smoDo(t, http.MethodGet, srv.URL+"/api/smo"+path, "")
		route, query, _ := strings.Cut(path, "?")
		want := "GET /api/smo" + route + "?" + query + " auth=Bearer smo-token cookie= body="
		if code != http.StatusOK || got != want {
			t.Fatalf("%s: %d %q, want %q", path, code, got, want)
		}
	}
}

func TestOnlyTheAgentsRoutesAreForwarded(t *testing.T) {
	srv := smoRouter(t, nil)
	for _, c := range []struct{ method, path string }{
		{http.MethodGet, "/nothing"},
		{http.MethodGet, "/jobs/../status"},
		{http.MethodGet, "/jobs/a/b"},
		{http.MethodPost, "/status"},
		{http.MethodPost, "/jobs"},
		{http.MethodPost, "/jobs/x/y/cancel"},
		{http.MethodDelete, "/deploy"},
		{http.MethodPut, "/targets"},
	} {
		if code, got := smoDo(t, c.method, srv.URL+"/api/smo"+c.path, "{}"); code != http.StatusNotFound {
			t.Fatalf("%s %s: %d %q, want 404", c.method, c.path, code, got)
		}
	}
}

// a check changes nothing, so any signed-in user may ask for one; everything that changes something goes through the admin check
func TestChecksAreForAllAndChangesForAdminsOnly(t *testing.T) {
	notAdmin := func(h func(*gin.Context)) func(*gin.Context) {
		return func(c *gin.Context) { c.AbortWithStatus(http.StatusForbidden) }
	}
	srv := smoRouter(t, notAdmin)
	if code, got := smoDo(t, http.MethodPost, srv.URL+"/api/smo/check", `{"install_kubernetes":true}`); code != http.StatusOK || !strings.Contains(got, `body={"install_kubernetes":true}`) {
		t.Fatalf("check: %d %q", code, got)
	}
	if code, _ := smoDo(t, http.MethodGet, srv.URL+"/api/smo/status", ""); code != http.StatusOK {
		t.Fatalf("status: %d", code)
	}
	if code, _ := smoDo(t, http.MethodGet, srv.URL+"/api/smo/pms", ""); code != http.StatusOK {
		t.Fatalf("pms: %d", code)
	}
	for _, path := range []string{"/deploy", "/reinstall", "/accept", "/stop", "/targets", "/pms/sync", "/unms/deploy", "/unms/destroy", "/unms/chartmuseum/install", "/unms/chartmuseum/verify", "/a1", "/jobs/20261118185856-982de3/cancel"} {
		if code, got := smoDo(t, http.MethodPost, srv.URL+"/api/smo"+path, "{}"); code != http.StatusForbidden {
			t.Fatalf("%s: %d %q, want 403 for a person who is not an admin", path, code, got)
		}
	}
}

func TestAnAdminsChangeReachesTheAgentWithItsBody(t *testing.T) {
	asAdmin := func(h func(*gin.Context)) func(*gin.Context) { return h }
	srv := smoRouter(t, asAdmin)
	code, got := smoDo(t, http.MethodPost, srv.URL+"/api/smo/deploy", `{"components":{"kong":false},"install_kubernetes":false}`)
	want := `POST /api/smo/deploy? auth=Bearer smo-token cookie= body={"components":{"kong":false},"install_kubernetes":false}`
	if code != http.StatusOK || got != want {
		t.Fatalf("deploy: %d %q, want %q", code, got, want)
	}
}

func TestABodyOverTheLimitIsRefusedNotCutShort(t *testing.T) {
	srv := smoRouter(t, func(h func(*gin.Context)) func(*gin.Context) { return h })
	big := `{"x":"` + strings.Repeat("a", smoBodyMax) + `"}`
	if code, _ := smoDo(t, http.MethodPost, srv.URL+"/api/smo/check", big); code != http.StatusRequestEntityTooLarge {
		t.Fatalf("a body over 1 MB: %d, want 413", code)
	}
}

// the NMS without the agent says so in plain words, for every call, so the pages show what is missing
func TestWithoutTheAgentTheAnswerSaysWhatIsMissing(t *testing.T) {
	t.Setenv("TOSSI_SMO_URL", "")
	gin.SetMode(gin.TestMode)
	r := gin.New()
	AddSmoProxy(r, nil)
	srv := httptest.NewServer(r)
	t.Cleanup(srv.Close)
	for _, m := range []string{http.MethodGet, http.MethodPost} {
		code, got := smoDo(t, m, srv.URL+"/api/smo/status", "{}")
		if code != http.StatusServiceUnavailable || !strings.Contains(got, "TOSSI_SMO_URL") {
			t.Fatalf("%s: %d %q", m, code, got)
		}
	}
}

func TestAnAddressThatIsNotValidConnectsNothing(t *testing.T) {
	t.Setenv("TOSSI_SMO_URL", "not an address")
	gin.SetMode(gin.TestMode)
	r := gin.New()
	AddSmoProxy(r, nil) // logs and registers nothing: the router answers 404, never a panic
	srv := httptest.NewServer(r)
	t.Cleanup(srv.Close)
	if code, _ := smoDo(t, http.MethodGet, srv.URL+"/api/smo/status", ""); code != http.StatusNotFound {
		t.Fatalf("got %d, want 404", code)
	}
}
