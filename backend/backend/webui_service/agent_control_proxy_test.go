// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

package webui_service

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
)

type fakeCalls struct {
	mu   sync.Mutex
	list []string
}

func (f *fakeCalls) add(s string) { f.mu.Lock(); f.list = append(f.list, s); f.mu.Unlock() }
func (f *fakeCalls) all() string  { f.mu.Lock(); defer f.mu.Unlock(); return strings.Join(f.list, "\n") }

// a Kubernetes API with the agents' Deployments, and Agent Control on the host with the services
func agentControlWorld(t *testing.T, hostUp bool, admin func(func(*gin.Context)) func(*gin.Context)) (*httptest.Server, *fakeCalls) {
	calls := &fakeCalls{}
	kube := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		calls.add(r.Method + " " + r.URL.Path + " " + string(b))
		switch r.URL.Path {
		case "/apis/apps/v1/namespaces/tossi-anaf/deployments":
			_, _ = io.WriteString(w, `{"items":[{"metadata":{"name":"ran-layers-agent","annotations":{"agents.tossi.org/fleet-hash":"x"}},"spec":{"replicas":1},"status":{"readyReplicas":1}},
				{"metadata":{"name":"master-agent"},"spec":{"replicas":1},"status":{"readyReplicas":0}}]}`)
		case "/api/v1/namespaces/tossi-anaf/pods":
			_, _ = io.WriteString(w, `{"items":[{"metadata":{"name":"master-agent-5f-abc"},"status":{"containerStatuses":[{"state":{"waiting":{"reason":"CrashLoopBackOff"}}}]}}]}`)
		case "/apis/apps/v1/namespaces/tossi-nms/deployments":
			_, _ = io.WriteString(w, `{"items":[{"metadata":{"name":"ran-live"},"spec":{"replicas":0},"status":{}},{"metadata":{"name":"nms"},"spec":{"replicas":1},"status":{"readyReplicas":1}}]}`)
		case "/api/v1/namespaces/tossi-nms/pods":
			_, _ = io.WriteString(w, `{"items":[]}`)
		default:
			_, _ = io.WriteString(w, `{}`)
		}
	}))
	t.Cleanup(kube.Close)
	host := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		calls.add("HOST " + r.Method + " " + r.Header.Get("Authorization") + " " + string(b))
		_, _ = io.WriteString(w, `{"services":[{"name":"tossi-ran-deploy.service","on":true,"state":"running"}],"errors":[]}`)
	}))
	t.Cleanup(host.Close)
	if hostUp {
		t.Setenv("TOSSI_AGENT_CONTROL_URL", host.URL)
	} else {
		t.Setenv("TOSSI_AGENT_CONTROL_URL", "http://127.0.0.1:1")
	}
	t.Setenv("TOSSI_AGENT_CONTROL_TOKEN", "host-token")
	t.Setenv("TOSSI_AGENT_CONTROL_EXTRA", "tossi-nms/ran-live") // a Deployment outside the agents' namespace
	gin.SetMode(gin.TestMode)
	r := gin.New()
	AddAgentControlProxy(r, admin)
	// the cluster connection points at the fake API
	agentControlTestConn = &clusterConn{base: kube.URL, client: kube.Client()}
	srv := httptest.NewServer(r)
	t.Cleanup(srv.Close)
	return srv, calls
}

func acGet(t *testing.T, url string) map[string]any {
	res, err := http.Get(url)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	var out map[string]any
	_ = json.NewDecoder(res.Body).Decode(&out)
	return out
}

func acPost(t *testing.T, url, body string) (int, string) {
	res, err := http.Post(url, "application/json", strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	b, _ := io.ReadAll(res.Body)
	return res.StatusCode, string(b)
}

func TestAgentControlListsKubernetesAgentsItselfAndServicesFromTheHost(t *testing.T) {
	srv, _ := agentControlWorld(t, true, nil)
	out := acGet(t, srv.URL+"/api/agent-control")
	b, _ := json.Marshal(out)
	s := string(b)
	for _, want := range []string{`"tossi-anaf/ran-layers-agent"`, `"fleet":true`, `"CrashLoopBackOff"`, `"tossi-nms/ran-live"`, `"tossi-ran-deploy.service"`} {
		if !strings.Contains(s, want) {
			t.Fatalf("missing %s in %s", want, s)
		}
	}
	if strings.Contains(s, `"tossi-nms/nms"`) {
		t.Fatalf("the NMS itself is not an agent to switch: %s", s)
	}
}

func TestAKubernetesAgentIsScaledByTheNmsAndAServiceGoesToTheHost(t *testing.T) {
	srv, calls := agentControlWorld(t, true, nil)
	if code, body := acPost(t, srv.URL+"/api/agent-control", `{"name":"tossi-nms/ran-live","action":"start"}`); code != 200 {
		t.Fatalf("start: %d %s", code, body)
	}
	if !strings.Contains(calls.all(), `PATCH /apis/apps/v1/namespaces/tossi-nms/deployments/ran-live/scale {"spec":{"replicas":1}}`) {
		t.Fatalf("no scale call: %s", calls.all())
	}
	if code, body := acPost(t, srv.URL+"/api/agent-control", `{"name":"tossi-anaf/ran-layers-agent","action":"stop"}`); code != 200 || !strings.Contains(body, "fleet") {
		t.Fatalf("stop: %d %s", code, body)
	}
	if code, _ := acPost(t, srv.URL+"/api/agent-control", `{"name":"tossi-anaf/ran-layers-agent","action":"start"}`); code != 200 {
		t.Fatalf("start of a running agent: %d", code)
	}
	if code, _ := acPost(t, srv.URL+"/api/agent-control", `{"name":"tossi-ran-deploy.service","action":"stop"}`); code != 200 ||
		!strings.Contains(calls.all(), "HOST POST Bearer host-token") {
		t.Fatalf("a service did not go to the host with its token: %s", calls.all())
	}
}

func TestOnlyTheAgentsAreSwitched(t *testing.T) {
	srv, _ := agentControlWorld(t, true, nil)
	for _, n := range []string{"kube-system/coredns", "tossi-nms/nms", "tossi-nms/mongodb"} {
		if code, _ := acPost(t, srv.URL+"/api/agent-control", `{"name":"`+n+`","action":"stop"}`); code != http.StatusNotFound {
			t.Fatalf("%s: %d, want 404", n, code)
		}
	}
	if code, _ := acPost(t, srv.URL+"/api/agent-control", `{"name":"tossi-anaf/ran-layers-agent","action":"delete"}`); code != http.StatusBadRequest {
		t.Fatalf("an unknown action: %d", code)
	}
}

func TestWithoutTheHostTheKubernetesAgentsStillShow(t *testing.T) {
	srv, _ := agentControlWorld(t, false, nil)
	out := acGet(t, srv.URL+"/api/agent-control")
	b, _ := json.Marshal(out)
	if !strings.Contains(string(b), `"tossi-anaf/ran-layers-agent"`) || !strings.Contains(string(b), "does not answer") {
		t.Fatalf("%s", b)
	}
}

func TestSwitchingIsForAdminsOnly(t *testing.T) {
	srv, _ := agentControlWorld(t, true, func(h func(*gin.Context)) func(*gin.Context) {
		return func(c *gin.Context) { c.AbortWithStatus(http.StatusForbidden) }
	})
	if code, _ := acPost(t, srv.URL+"/api/agent-control", `{"name":"tossi-anaf/ran-layers-agent","action":"stop"}`); code != http.StatusForbidden {
		t.Fatalf("%d", code)
	}
	_ = time.Second
}
