// SPDX-FileCopyrightText: 2026 coRAN LABS Private Limited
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

// an upstream that answers with the method, path, token and cookie it got
func echo(t *testing.T) *httptest.Server {
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, r.Method+" "+r.URL.Path+"?"+r.URL.RawQuery+" auth="+r.Header.Get("Authorization")+" cookie="+r.Header.Get("Cookie"))
	}))
	t.Cleanup(s.Close)
	return s
}

func ranRouter(t *testing.T, admin func(func(*gin.Context)) func(*gin.Context)) *httptest.Server {
	gin.SetMode(gin.TestMode)
	r := gin.New()
	AddRanProxy(r, admin)
	srv := httptest.NewServer(r)
	t.Cleanup(srv.Close)
	return srv
}

func do(t *testing.T, method, url string) (int, string) {
	req, _ := http.NewRequest(method, url, strings.NewReader("{}"))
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

// The RAN pages' two backends are reached as the dev server's rewrites reach them, with the deploy agent's token
// added here and never the NMS's own token or cookie.
func TestTheRanPagesReachTheirBackendsAsInDevelopment(t *testing.T) {
	agent, backend := echo(t), echo(t)
	t.Setenv("TOSSI_RAN_DEPLOY_URL", agent.URL)
	t.Setenv("TOSSI_RAN_DEPLOY_TOKEN", "ran-deploy-token")
	t.Setenv("TOSSI_RAN_URL", backend.URL+"/")
	srv := ranRouter(t, nil)
	st, b := do(t, http.MethodGet, srv.URL+"/api/ran/deploy/stacks?x=1")
	if st != 200 || b != "GET /api/deploy/stacks?x=1 auth=Bearer ran-deploy-token cookie=" {
		t.Fatalf("deploy agent: %d %q", st, b)
	}
	st, b = do(t, http.MethodGet, srv.URL+"/api/ran/kpis/cells")
	if st != 200 || b != "GET /api/kpis/cells? auth= cookie=" {
		t.Fatalf("RAN backend: %d %q", st, b)
	}
}

// Reading is for every signed-in user; a change (deploy, stop, a setting) is for admins only.
func TestOnlyAdminsChangeTheRan(t *testing.T) {
	t.Setenv("TOSSI_RAN_DEPLOY_URL", echo(t).URL)
	t.Setenv("TOSSI_RAN_URL", echo(t).URL)
	notAdmin := func(h func(*gin.Context)) func(*gin.Context) {
		return func(c *gin.Context) { c.JSON(http.StatusForbidden, gin.H{"ok": false}) }
	}
	srv := ranRouter(t, notAdmin)
	if st, _ := do(t, http.MethodGet, srv.URL+"/api/ran/deploy/stacks"); st != 200 {
		t.Fatalf("a read was refused: %d", st)
	}
	for _, m := range []string{http.MethodPost, http.MethodPut, http.MethodDelete} {
		if st, _ := do(t, m, srv.URL+"/api/ran/deploy/stacks/gnb/deploy"); st != http.StatusForbidden {
			t.Fatalf("%s by a non-admin: %d", m, st)
		}
	}
}

// A TOSSI RAN part that is not connected says so (503), on both paths.
func TestARanPartThatIsNotConnectedSaysSo(t *testing.T) {
	t.Setenv("TOSSI_RAN_DEPLOY_URL", "")
	t.Setenv("TOSSI_RAN_URL", "")
	srv := ranRouter(t, nil)
	for path, want := range map[string]string{"/api/ran/deploy/stacks": "TOSSI_RAN_DEPLOY_URL", "/api/ran/cells": "TOSSI_RAN_URL"} {
		st, b := do(t, http.MethodGet, srv.URL+path)
		if st != http.StatusServiceUnavailable || !strings.Contains(b, want) {
			t.Fatalf("%s: %d %q", path, st, b)
		}
	}
}

// The RAN layer agents get their paths (agents, agents-..., agents/...) with their own token; a path that only starts
// like it (agentsx) stays with the live backend.
func TestTheRanLayerAgentsAreReachedLikeTheDevGateRoutesThem(t *testing.T) {
	agents, backend := echo(t), echo(t)
	t.Setenv("TOSSI_RAN_AGENTS_URL", agents.URL)
	t.Setenv("TOSSI_RAN_AGENTS_TOKEN", "layers-token")
	t.Setenv("TOSSI_RAN_URL", backend.URL)
	t.Setenv("TOSSI_RAN_LIVE_TOKEN", "live-token")
	t.Setenv("TOSSI_RAN_DEPLOY_URL", "")
	srv := ranRouter(t, nil)
	for path, want := range map[string]string{
		"/api/ran/agents":           "GET /api/agents? auth=Bearer layers-token cookie=",
		"/api/ran/agents-ledger":    "GET /api/agents-ledger? auth=Bearer layers-token cookie=",
		"/api/ran/agents/pending/x": "GET /api/agents/pending/x? auth=Bearer layers-token cookie=",
		"/api/ran/agentsx":          "GET /api/agentsx? auth=Bearer live-token cookie=",
		"/api/ran/state":            "GET /api/state? auth=Bearer live-token cookie=",
	} {
		if st, b := do(t, http.MethodGet, srv.URL+path); st != 200 || b != want {
			t.Fatalf("%s: %d %q, want %q", path, st, b, want)
		}
	}
}

// the RAN pages send no NMS token: their sign-in is the browser's cookie, taken only from the NMS's own pages
func TestTheRanPagesAreSignedInByTheNmsCookieFromTheNmsOnly(t *testing.T) {
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { _, _ = io.WriteString(w, "ok") }))
	t.Cleanup(up.Close)
	t.Setenv("TOSSI_RAN_URL", up.URL)
	t.Setenv("TOSSI_RAN_LIVE_TOKEN", "ran-live-token")
	gin.SetMode(gin.TestMode)
	r := gin.New()
	signedIn := func(c *gin.Context) { // the NMS's sign-in check, as auth.AuthMiddleware decides it
		if c.GetHeader("Authorization") != "Bearer nms-user-token" {
			c.AbortWithStatusJSON(http.StatusUnauthorized, gin.H{"error": "auth failed: no token"})
		}
	}
	AddRanProxy(r, nil, signedIn)
	srv := httptest.NewServer(r)
	t.Cleanup(srv.Close)
	ask := func(site string, cookie bool) int {
		req, _ := http.NewRequest(http.MethodGet, srv.URL+"/api/ran/alarms", nil)
		if site != "" {
			req.Header.Set("Sec-Fetch-Site", site)
		}
		if cookie {
			req.AddCookie(&http.Cookie{Name: "user_token", Value: "nms-user-token"})
		}
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		return res.StatusCode
	}
	if got := ask("same-origin", true); got != http.StatusOK {
		t.Fatalf("an NMS page with its sign-in cookie: %d, want 200", got)
	}
	if got := ask("cross-site", true); got != http.StatusUnauthorized {
		t.Fatalf("another site's request with the cookie: %d, want 401", got)
	}
	if got := ask("same-origin", false); got != http.StatusUnauthorized {
		t.Fatalf("no sign-in at all: %d, want 401", got)
	}
}

// The ISAC simulation service is reached under /api/ran/isac-sim with its own token, its paths as they are there
// (the map module's /sionna-map/ and /api/map/), and a mesh bigger than a RAN call still gets through.
func TestTheIsacSimulationServiceIsReachedUnderItsPrefix(t *testing.T) {
	sim, backend := echo(t), echo(t)
	t.Setenv("TOSSI_ISAC_SIM_URL", sim.URL)
	t.Setenv("TOSSI_ISAC_SIM_TOKEN", "isac-sim-token")
	t.Setenv("TOSSI_RAN_URL", backend.URL)
	srv := ranRouter(t, nil)
	st, b := do(t, http.MethodGet, srv.URL+"/api/ran/isac-sim/api/map/scenes?x=1")
	if st != 200 || b != "GET /api/map/scenes?x=1 auth=Bearer isac-sim-token cookie=" {
		t.Fatalf("isac-sim: %d %q", st, b)
	}
	if st, b = do(t, http.MethodGet, srv.URL+"/api/ran/isac-sim/sionna-map/index.html"); st != 200 || !strings.HasPrefix(b, "GET /sionna-map/index.html?") {
		t.Fatalf("map module: %d %q", st, b)
	}
	if st, b = do(t, http.MethodGet, srv.URL+"/api/ran/isac-simx"); st != 200 || !strings.HasPrefix(b, "GET /api/isac-simx?") {
		t.Fatalf("a look-alike path left the RAN backend: %d %q", st, b)
	}
	req, _ := http.NewRequest(http.MethodPost, srv.URL+"/api/ran/isac-sim/api/map/models", strings.NewReader(strings.Repeat("x", 5<<20)))
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != 200 {
		t.Fatalf("a 5 MB upload: %d", res.StatusCode)
	}
}

// Without TOSSI_ISAC_SIM_URL the pages are told in plain words what is missing.
func TestAnUnconnectedIsacSimulationServiceSaysSo(t *testing.T) {
	t.Setenv("TOSSI_RAN_URL", echo(t).URL)
	srv := ranRouter(t, nil)
	if st, b := do(t, http.MethodGet, srv.URL+"/api/ran/isac-sim/api/map/scenes"); st != 503 || !strings.Contains(b, "TOSSI_ISAC_SIM_URL") {
		t.Fatalf("%d %q", st, b)
	}
}

// With no TOSSI_ISAC_SIM_URL, the ISAC pages reach the service the RAN deploy agent deployed: the agent says where
// (GET /api/deploy/isac-service) and with which token; the NMS's own token is never passed on.
func TestTheIsacServiceIsFoundThroughTheRanDeployAgent(t *testing.T) {
	isac := echo(t)
	agent := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/deploy/isac-service" || r.Header.Get("Authorization") != "Bearer ran-deploy-token" {
			http.Error(w, "no", http.StatusUnauthorized)
			return
		}
		_, _ = io.WriteString(w, `{"ok": true, "url": "`+isac.URL+`", "token": "isac-token"}`)
	}))
	t.Cleanup(agent.Close)
	t.Setenv("TOSSI_ISAC_SIM_URL", "")
	t.Setenv("TOSSI_RAN_DEPLOY_URL", agent.URL)
	t.Setenv("TOSSI_RAN_DEPLOY_TOKEN", "ran-deploy-token")
	srv := ranRouter(t, nil)
	code, body := do(t, http.MethodGet, srv.URL+"/api/ran/isac-sim/scenes?x=1")
	if code != http.StatusOK || body != "GET /scenes?x=1 auth=Bearer isac-token cookie=" {
		t.Fatalf("got %d %q", code, body)
	}
}

// The agent runs no ISAC service: the page is told why, in the agent's words.
func TestNoIsacServiceSaysWhy(t *testing.T) {
	agent := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, `{"ok": false, "why": "no ISAC simulation service runs: deploy isac-live-sim on the GPU server"}`)
	}))
	t.Cleanup(agent.Close)
	t.Setenv("TOSSI_ISAC_SIM_URL", "")
	t.Setenv("TOSSI_RAN_DEPLOY_URL", agent.URL)
	srv := ranRouter(t, nil)
	code, body := do(t, http.MethodGet, srv.URL+"/api/ran/isac-sim/scenes")
	if code != http.StatusServiceUnavailable || !strings.Contains(body, "deploy isac-live-sim on the GPU server") {
		t.Fatalf("got %d %q", code, body)
	}
}
