// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

package webui_service

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

// Without TOSSI_UNMS_URL the UNMS console reaches the UNMS the SMO deploy agent reports (live 12-11, four: "UNMS is not
// connected to this NMS (TOSSI_UNMS_URL)" next to a running UNMS)
func TestWithoutTheSettingTheUnmsTheSmoAgentReportsIsReached(t *testing.T) {
	up := unmsUpstream(t)
	agent := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/smo/unms" || r.Header.Get("Authorization") != "Bearer smo-token" {
			http.Error(w, "no", http.StatusUnauthorized)
			return
		}
		_, _ = io.WriteString(w, `{"installed": true, "url": "`+up.URL+`/"}`)
	}))
	t.Cleanup(agent.Close)
	t.Setenv("TOSSI_SMO_URL", agent.URL)
	t.Setenv("TOSSI_SMO_TOKEN", "smo-token")
	unmsAuto.Lock()
	unmsAuto.at = time.Time{}
	unmsAuto.Unlock()
	srv := unmsRouterFor(t, "")
	code, got := unmsDo(t, http.MethodGet, srv.URL+"/api/unms/agents", "", true)
	if code != http.StatusOK || !strings.HasPrefix(got, "GET /api/agents") || strings.Contains(got, "nms-user-token") {
		t.Fatalf("%d %q", code, got)
	}
}

func TestAnSmoAgentWithoutUnmsStillSaysWhatIsMissing(t *testing.T) {
	agent := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, `{"installed": false, "url": ""}`)
	}))
	t.Cleanup(agent.Close)
	t.Setenv("TOSSI_SMO_URL", agent.URL)
	unmsAuto.Lock()
	unmsAuto.at = time.Time{}
	unmsAuto.Unlock()
	srv := unmsRouterFor(t, "")
	code, got := unmsDo(t, http.MethodGet, srv.URL+"/api/unms/agents", "", true)
	if code != http.StatusServiceUnavailable || !strings.Contains(got, "no deployed UNMS") {
		t.Fatalf("%d %q", code, got)
	}
}
