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

// the deploy agent: answers with the path it was asked and the token it got
func deployRouter(t *testing.T) *httptest.Server {
	agent := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, r.URL.Path+" "+r.Header.Get("Authorization"))
	}))
	t.Cleanup(agent.Close)
	t.Setenv("TOSSI_DEPLOY_URL", agent.URL)
	t.Setenv("TOSSI_DEPLOY_TOKEN", "deploy-token")
	gin.SetMode(gin.TestMode)
	r := gin.New()
	AddDeployProxy(r, nil)
	srv := httptest.NewServer(r)
	t.Cleanup(srv.Close)
	return srv
}

func TestTheLiveNetworkFunctionsAreReadThroughTheDeployProxy(t *testing.T) {
	srv := deployRouter(t)
	for path, want := range map[string]int{"/workloads": http.StatusOK, "/status": http.StatusOK, "/jobs/x": http.StatusNotFound, "/aif/keys": http.StatusNotFound, "/aif/logs/x": http.StatusNotFound, "/aif/alarms/x": http.StatusNotFound, "/nothing": http.StatusNotFound} {
		res, err := http.Get(srv.URL + "/api/deploy" + path + "?target=host")
		if err != nil {
			t.Fatal(err)
		}
		b, _ := io.ReadAll(res.Body)
		res.Body.Close()
		if res.StatusCode != want {
			t.Fatalf("%s: got %d %s", path, res.StatusCode, b)
		}
		if want == http.StatusOK && string(b) != "/api/deploy"+path+" Bearer deploy-token" {
			t.Fatalf("%s: the agent got %q", path, b)
		}
	}
}

// TossiCore and TossiRAN connected: anyone signed in reads what runs and whether it is connected; connecting goes
// through the admin check, as Deploy does
func TestCoreRanLinksAreReadByAllAndConnectedByAdminsOnly(t *testing.T) {
	agent := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, r.Method+" "+r.URL.Path)
	}))
	t.Cleanup(agent.Close)
	t.Setenv("TOSSI_DEPLOY_URL", agent.URL)
	t.Setenv("TOSSI_DEPLOY_TOKEN", "deploy-token")
	gin.SetMode(gin.TestMode)
	r := gin.New()
	notAdmin := func(h func(*gin.Context)) func(*gin.Context) {
		return func(c *gin.Context) { c.AbortWithStatus(http.StatusForbidden) }
	}
	AddDeployProxy(r, notAdmin)
	srv := httptest.NewServer(r)
	t.Cleanup(srv.Close)

	res, err := http.Get(srv.URL + "/api/deploy/links?fresh=1")
	if err != nil {
		t.Fatal(err)
	}
	b, _ := io.ReadAll(res.Body)
	res.Body.Close()
	if res.StatusCode != http.StatusOK || string(b) != "GET /api/deploy/links" {
		t.Fatalf("read: %d %q", res.StatusCode, b)
	}
	res, err = http.Post(srv.URL+"/api/deploy/links/connect", "application/json", strings.NewReader(`{"id":"one|three|split72-gnb"}`))
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != http.StatusForbidden {
		t.Fatalf("connect by a non-admin: %d, want 403", res.StatusCode)
	}
	// stopping a running link job is forwarded like connecting one, for admins only (live 12-12: no way to stop one)
	res, err = http.Post(srv.URL+"/api/deploy/links/cancel", "application/json", strings.NewReader(`{"confirm":"stop"}`))
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != http.StatusForbidden {
		t.Fatalf("stop by a non-admin: %d, want 403 (a route, not a 404)", res.StatusCode)
	}
	// a RAN stack before its deploy: the cores it can use are open to read, setting it up is an admin's
	res, err = http.Get(srv.URL + "/api/deploy/links/prepare?stack=split72-gnb&server=three")
	if err != nil {
		t.Fatal(err)
	}
	b, _ = io.ReadAll(res.Body)
	res.Body.Close()
	if res.StatusCode != http.StatusOK || string(b) != "GET /api/deploy/links/prepare" {
		t.Fatalf("prepare read: %d %q", res.StatusCode, b)
	}
	res, err = http.Post(srv.URL+"/api/deploy/links/prepare", "application/json", strings.NewReader(`{"core":"one","server":"three","stack":"split72-gnb"}`))
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != http.StatusForbidden {
		t.Fatalf("prepare by a non-admin: %d, want 403", res.StatusCode)
	}
	// MCX talk groups are an admin's, like its users
	res, err = http.Post(srv.URL+"/api/deploy/mcx/groups", "application/json", strings.NewReader(`{"action":"delete","group":"sip:demo@x"}`))
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != http.StatusForbidden {
		t.Fatalf("MCX groups by a non-admin: %d, want 403 (a route, not a 404)", res.StatusCode)
	}
	// TossiKB is the KB team's service (Q171, 2026-11-30): the NMS never runs one, so these are no deploy endpoints any more
	for _, p := range []string{"/api/deploy/kb", "/api/deploy/kb/run"} {
		res, err = http.Get(srv.URL + p)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		if res.StatusCode != http.StatusNotFound {
			t.Fatalf("%s: %d, want 404", p, res.StatusCode)
		}
	}
}

// Kubernetes on a server for TossiRAN (live 2026-11-18: "no such deploy endpoint"): an admin's, like a deploy
func TestKubernetesOnAServerIsForwardedForAdminsOnly(t *testing.T) {
	srv := deployRouter(t)
	res, err := http.Post(srv.URL+"/api/deploy/kubernetes", "application/json", strings.NewReader(`{"target":"three","prepare":true}`))
	if err != nil {
		t.Fatal(err)
	}
	b, _ := io.ReadAll(res.Body)
	res.Body.Close()
	if res.StatusCode != http.StatusOK || string(b) != "/api/deploy/kubernetes Bearer deploy-token" {
		t.Fatalf("admin: %d %q", res.StatusCode, b)
	}
	agent := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { _, _ = io.WriteString(w, "reached") }))
	t.Cleanup(agent.Close)
	t.Setenv("TOSSI_DEPLOY_URL", agent.URL)
	r := gin.New()
	AddDeployProxy(r, func(h func(*gin.Context)) func(*gin.Context) {
		return func(c *gin.Context) { c.AbortWithStatus(http.StatusForbidden) }
	})
	other := httptest.NewServer(r)
	t.Cleanup(other.Close)
	res, err = http.Post(other.URL+"/api/deploy/kubernetes", "application/json", strings.NewReader(`{"target":"three"}`))
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != http.StatusForbidden {
		t.Fatalf("non-admin: %d, want 403", res.StatusCode)
	}
}

// the network builder's plan (Q104): reading the job and checking a plan are for everyone, starting one is an admin's
func TestTheNetworkPlanIsCheckedByAllAndStartedByAdminsOnly(t *testing.T) {
	agent := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, r.Method+" "+r.URL.Path)
	}))
	t.Cleanup(agent.Close)
	t.Setenv("TOSSI_DEPLOY_URL", agent.URL)
	t.Setenv("TOSSI_DEPLOY_TOKEN", "deploy-token")
	gin.SetMode(gin.TestMode)
	r := gin.New()
	AddDeployProxy(r, func(h func(*gin.Context)) func(*gin.Context) {
		return func(c *gin.Context) { c.AbortWithStatus(http.StatusForbidden) }
	})
	srv := httptest.NewServer(r)
	t.Cleanup(srv.Close)
	for _, c := range []struct {
		method, path string
		code         int
		body         string
	}{
		{http.MethodGet, "/plan", http.StatusOK, "GET /api/deploy/plan"},
		{http.MethodPost, "/plan/check", http.StatusOK, "POST /api/deploy/plan/check"},
		{http.MethodPost, "/plan", http.StatusForbidden, ""},
		{http.MethodGet, "/plan/check", http.StatusNotFound, ""},
	} {
		req, _ := http.NewRequest(c.method, srv.URL+"/api/deploy"+c.path, strings.NewReader(`{"plan":{}}`))
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		b, _ := io.ReadAll(res.Body)
		res.Body.Close()
		if res.StatusCode != c.code || (c.body != "" && string(b) != c.body) {
			t.Fatalf("%s %s: %d %q, want %d %q", c.method, c.path, res.StatusCode, b, c.code, c.body)
		}
	}
}

// Q260: stopping a running TossiCore deploy is an admin's, like starting one
func TestStoppingADeployIsForAdminsOnly(t *testing.T) {
	srv := deployRouter(t)
	res, err := http.Post(srv.URL+"/api/deploy/cancel", "application/json", strings.NewReader(`{"confirm":"stop"}`))
	if err != nil {
		t.Fatal(err)
	}
	b, _ := io.ReadAll(res.Body)
	res.Body.Close()
	if res.StatusCode != http.StatusOK || string(b) != "/api/deploy/cancel Bearer deploy-token" {
		t.Fatalf("admin: %d %q", res.StatusCode, b)
	}
	agent := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { _, _ = io.WriteString(w, "reached") }))
	t.Cleanup(agent.Close)
	t.Setenv("TOSSI_DEPLOY_URL", agent.URL)
	r := gin.New()
	AddDeployProxy(r, func(h func(*gin.Context)) func(*gin.Context) {
		return func(c *gin.Context) { c.AbortWithStatus(http.StatusForbidden) }
	})
	other := httptest.NewServer(r)
	t.Cleanup(other.Close)
	res, err = http.Post(other.URL+"/api/deploy/cancel", "application/json", strings.NewReader(`{"confirm":"stop"}`))
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != http.StatusForbidden {
		t.Fatalf("non-admin: %d, want 403", res.StatusCode)
	}
}

// TOSSI Agents and the other platform parts are the NMS's (operator 2026-12-07): anyone signed in reads their state and
// the install jobs (the install poll was refused before: "no such deploy endpoint"), only an admin installs or redeploys
func TestThePlatformIsReadByAllAndInstalledOrRedeployedByAdminsOnly(t *testing.T) {
	agent := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, r.Method+" "+r.URL.Path)
	}))
	t.Cleanup(agent.Close)
	t.Setenv("TOSSI_DEPLOY_URL", agent.URL)
	t.Setenv("TOSSI_DEPLOY_TOKEN", "deploy-token")
	gin.SetMode(gin.TestMode)
	for _, admin := range []bool{true, false} {
		r := gin.New()
		AddDeployProxy(r, func(h func(*gin.Context)) func(*gin.Context) {
			if admin {
				return h
			}
			return func(c *gin.Context) { c.AbortWithStatus(http.StatusForbidden) }
		})
		srv := httptest.NewServer(r)
		for _, p := range []string{"/platform", "/agents/install", "/jobs", "/aif", "/aif/logs", "/aif/alarms"} {
			res, err := http.Get(srv.URL + "/api/deploy" + p)
			if err != nil {
				t.Fatal(err)
			}
			b, _ := io.ReadAll(res.Body)
			res.Body.Close()
			if res.StatusCode != http.StatusOK || string(b) != "GET /api/deploy"+p {
				t.Fatalf("read %s: %d %q", p, res.StatusCode, b)
			}
		}
		res, err := http.Post(srv.URL+"/api/deploy/platform/step", "application/json", strings.NewReader(`{"step":"agents","action":"redeploy"}`))
		if err != nil {
			t.Fatal(err)
		}
		b, _ := io.ReadAll(res.Body)
		res.Body.Close()
		if admin && (res.StatusCode != http.StatusOK || string(b) != "POST /api/deploy/platform/step") {
			t.Fatalf("admin redeploy: %d %q", res.StatusCode, b)
		}
		if !admin && res.StatusCode != http.StatusForbidden {
			t.Fatalf("non-admin redeploy: %d, want 403", res.StatusCode)
		}
		srv.Close()
	}
}
