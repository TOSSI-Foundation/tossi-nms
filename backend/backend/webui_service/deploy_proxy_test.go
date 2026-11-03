// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

package webui_service

import (
	"io"
	"net/http"
	"net/http/httptest"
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
	for path, want := range map[string]int{"/workloads": http.StatusOK, "/status": http.StatusOK, "/nothing": http.StatusNotFound} {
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
