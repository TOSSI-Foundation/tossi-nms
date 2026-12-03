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

func unmsUpstream(t *testing.T) *httptest.Server {
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		_, _ = io.WriteString(w, r.Method+" "+r.RequestURI+" auth="+r.Header.Get("Authorization")+" session="+r.Header.Get("X-Operator-Session")+" cookie="+r.Header.Get("Cookie")+" body="+string(b))
	}))
	t.Cleanup(up.Close)
	return up
}

func unmsRouterFor(t *testing.T, target string) *httptest.Server {
	t.Setenv("TOSSI_UNMS_URL", target)
	gin.SetMode(gin.TestMode)
	r := gin.New()
	nmsAuth := func(c *gin.Context) {
		if c.GetHeader("Authorization") != "Bearer nms-user-token" {
			c.AbortWithStatusJSON(http.StatusUnauthorized, gin.H{"error": "auth failed"})
		}
	}
	AddUnmsProxy(r, nmsAuth)
	srv := httptest.NewServer(r)
	t.Cleanup(srv.Close)
	return srv
}

func unmsDo(t *testing.T, method, url, body string, nmsToken bool) (int, string) {
	req, _ := http.NewRequest(method, url, strings.NewReader(body))
	if nmsToken {
		req.Header.Set("Authorization", "Bearer nms-user-token")
	}
	req.Header.Set("X-Operator-Session", "unms-token")
	req.Header.Set("Cookie", "user_token=nms")
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	b, _ := io.ReadAll(res.Body)
	return res.StatusCode, string(b)
}

func TestUnmsCallsNeedANmsSignIn(t *testing.T) {
	srv := unmsRouterFor(t, unmsUpstream(t).URL)
	if code, _ := unmsDo(t, http.MethodGet, srv.URL+"/api/unms/agents", "", false); code != http.StatusUnauthorized {
		t.Fatalf("without an NMS token: %d, want 401", code)
	}
}

func TestUnmsGetsItsOwnSessionAndNeverTheNmsToken(t *testing.T) {
	srv := unmsRouterFor(t, unmsUpstream(t).URL)
	for _, path := range []string{"/agents", "/health/smo/pms/logs?lines=200", "/audits?page=2&limit=20"} {
		code, got := unmsDo(t, http.MethodGet, srv.URL+"/api/unms"+path, "", true)
		route, query, _ := strings.Cut(path, "?")
		want := "GET /api" + route + "?" + query + " auth= session=unms-token cookie= body="
		if strings.HasSuffix(want, "?"+" auth= session=unms-token cookie= body=") && query == "" {
			want = "GET /api" + route + " auth= session=unms-token cookie= body="
		}
		if code != http.StatusOK || got != want {
			t.Fatalf("%s: %d %q, want %q", path, code, got, want)
		}
	}
}

func TestAnUnmsBodyIsPassedOnAndOneOverTheLimitIsRefused(t *testing.T) {
	srv := unmsRouterFor(t, unmsUpstream(t).URL)
	code, got := unmsDo(t, http.MethodPost, srv.URL+"/api/unms/operator/login", `{"username":"admin"}`, true)
	want := `POST /api/operator/login auth= session=unms-token cookie= body={"username":"admin"}`
	if code != http.StatusOK || got != want {
		t.Fatalf("login: %d %q, want %q", code, got, want)
	}
	big := `{"x":"` + strings.Repeat("a", smoBodyMax) + `"}`
	if code, _ := unmsDo(t, http.MethodPut, srv.URL+"/api/unms/agents/a", big, true); code != http.StatusRequestEntityTooLarge {
		t.Fatalf("a body over 1 MB: %d, want 413", code)
	}
}

func TestAnEscapedSlashInAnUnmsPathStaysOneSegment(t *testing.T) {
	srv := unmsRouterFor(t, unmsUpstream(t).URL)
	code, got := unmsDo(t, http.MethodGet, srv.URL+"/api/unms/rapps/logs/nonrtric%2Fpms?lines=100", "", true)
	if code != http.StatusOK || !strings.HasPrefix(got, "GET /api/rapps/logs/nonrtric%2Fpms?lines=100 ") {
		t.Fatalf("%d %q", code, got)
	}
}

func TestAPathThatClimbsOutOfUnmsApiIsRefused(t *testing.T) {
	srv := unmsRouterFor(t, unmsUpstream(t).URL)
	for _, path := range []string{"/../x", "/a/../../b", "/%2e%2e/x", "/a/%2e%2e/%2e%2e/b", "/a%2f..%2fb"} {
		code, got := unmsDo(t, http.MethodGet, srv.URL+"/api/unms"+path, "", true)
		if code == http.StatusOK && strings.Contains(got, "GET ") {
			t.Fatalf("%s reached UNMS: %q", path, got)
		}
	}
}

func TestAnUnmsThatIsDownAnswers502(t *testing.T) {
	up := httptest.NewServer(http.NotFoundHandler())
	target := up.URL
	up.Close()
	srv := unmsRouterFor(t, target)
	if code, _ := unmsDo(t, http.MethodGet, srv.URL+"/api/unms/agents", "", true); code != http.StatusBadGateway {
		t.Fatalf("an unreachable UNMS: %d, want 502", code)
	}
}

func TestWithoutUnmsTheAnswerSaysWhatIsMissing(t *testing.T) {
	srv := unmsRouterFor(t, "")
	code, got := unmsDo(t, http.MethodGet, srv.URL+"/api/unms/agents", "", true)
	if code != http.StatusServiceUnavailable || !strings.Contains(got, "TOSSI_UNMS_URL") {
		t.Fatalf("%d %q", code, got)
	}
}

func TestAnUnmsAddressThatIsNotValidConnectsNothing(t *testing.T) {
	srv := unmsRouterFor(t, "not an address")
	if code, _ := unmsDo(t, http.MethodGet, srv.URL+"/api/unms/agents", "", true); code != http.StatusNotFound {
		t.Fatalf("an invalid address: %d, want 404", code)
	}
}
