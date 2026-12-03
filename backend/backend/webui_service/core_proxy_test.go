// SPDX-FileCopyrightText: 2026 coRAN LABS Private Limited
// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

package webui_service

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
)

// a core's NMS: signs in the service account, then answers with what it was asked
func fakeCoreNms(t *testing.T, logins *int, expireFirst bool) *httptest.Server {
	served := 0
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/login" {
			*logins++
			var c map[string]string
			_ = json.NewDecoder(r.Body).Decode(&c)
			if c["username"] != "svc" || c["password"] != "pw" {
				w.WriteHeader(http.StatusUnauthorized)
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]string{"token": "tok" + string(rune('0'+*logins))})
			return
		}
		served++
		if expireFirst && served == 1 {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		body, _ := io.ReadAll(r.Body)
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]string{"method": r.Method, "uri": r.URL.RequestURI(), "auth": r.Header.Get("Authorization"), "body": string(body)})
	}))
}

func routerWith(t *testing.T, core *httptest.Server) *gin.Engine {
	addr := strings.TrimPrefix(core.URL, "http://")
	host, port, _ := strings.Cut(addr, ":")
	agent := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer dt" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"targets": []map[string]any{
			{"name": "one", "address": host, "deployed": false},
			{"name": "five", "address": host, "deployed": true},
		}})
	}))
	t.Cleanup(agent.Close)
	t.Setenv("TOSSI_DEPLOY_URL", agent.URL)
	t.Setenv("TOSSI_DEPLOY_TOKEN", "dt")
	t.Setenv("TOSSI_NMS_USER", "svc")
	t.Setenv("TOSSI_NMS_PASSWORD", "pw")
	t.Setenv("TOSSI_CORE_NMS_PORT", port)
	gin.SetMode(gin.TestMode)
	r := gin.New()
	g := r.Group("/api", CoreForward())
	g.POST("/subscriber/:id", func(c *gin.Context) { c.JSON(http.StatusOK, gin.H{"local": true}) })
	return r
}

func call(r *gin.Engine, core string) (int, map[string]string) {
	req := httptest.NewRequest(http.MethodPost, "/api/subscriber/imsi-001010000000001?x=1", strings.NewReader(`{"plmnID":"00101"}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer the-callers-own")
	if core != "" {
		req.Header.Set(CoreHeader, core)
	}
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	out := map[string]string{}
	var raw map[string]any
	_ = json.Unmarshal(w.Body.Bytes(), &raw)
	for k, v := range raw {
		if s, ok := v.(string); ok {
			out[k] = s
		} else {
			out[k] = "set"
		}
	}
	return w.Code, out
}

func TestACallWithoutACoreStaysOnThisNms(t *testing.T) {
	logins := 0
	core := fakeCoreNms(t, &logins, false)
	defer core.Close()
	code, out := call(routerWith(t, core), "")
	if code != http.StatusOK || out["local"] != "set" || logins != 0 {
		t.Fatalf("got %d %v (logins %d)", code, out, logins)
	}
}

func TestACallForACoreGoesToItsNmsWithTheServiceAccount(t *testing.T) {
	logins := 0
	core := fakeCoreNms(t, &logins, false)
	defer core.Close()
	r := routerWith(t, core)
	code, out := call(r, "five")
	if code != http.StatusOK || out["method"] != "POST" || out["uri"] != "/api/subscriber/imsi-001010000000001?x=1" ||
		out["body"] != `{"plmnID":"00101"}` || out["auth"] != "Bearer tok1" {
		t.Fatalf("got %d %v", code, out)
	}
	call(r, "five")
	if logins != 1 {
		t.Fatalf("signed in %d times, want once", logins)
	}
}

func TestAnExpiredTokenSignsInAgainOnce(t *testing.T) {
	logins := 0
	core := fakeCoreNms(t, &logins, true)
	defer core.Close()
	code, out := call(routerWith(t, core), "five")
	if code != http.StatusOK || out["auth"] != "Bearer tok2" || logins != 2 {
		t.Fatalf("got %d %v (logins %d)", code, out, logins)
	}
}

func TestAServerWithoutTossiCoreIsRefused(t *testing.T) {
	logins := 0
	core := fakeCoreNms(t, &logins, false)
	defer core.Close()
	r := routerWith(t, core)
	for _, name := range []string{"one", "seven", "Bad_Name"} {
		code, _ := call(r, name)
		if code != http.StatusNotFound && code != http.StatusBadRequest {
			t.Fatalf("%s: got %d", name, code)
		}
	}
	if logins != 0 {
		t.Fatalf("signed in %d times", logins)
	}
}
