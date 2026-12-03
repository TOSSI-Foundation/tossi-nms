// SPDX-FileCopyrightText: 2026 coRAN LABS Private Limited
// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

package webui_service

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
)

func TestDomainsFromTheirOwnServices(t *testing.T) {
	ric := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer ric-token" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		switch r.URL.Path {
		case "/api/ric/status":
			_, _ = w.Write([]byte(`{"phase":"healthy","deployed":true,"components":[{"up":13,"total":13},{"up":2,"total":2}],"problems":[]}`))
		case "/api/ric/e2/nodes":
			_, _ = w.Write([]byte(`{"nodes":[{"inventoryName":"gnb_001_001_00019b","connectionStatus":"CONNECTED"}]}`))
		case "/api/ric/xapps":
			_, _ = w.Write([]byte(`{"xapps":[{"name":"handover-xapp","state":"Running"}]}`))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer ric.Close()
	t.Setenv("TOSSI_RIC_URL", ric.URL)
	t.Setenv("TOSSI_RIC_TOKEN", "ric-token")
	t.Setenv("TOSSI_SMO_URL", "")
	t.Setenv("TOSSI_RAN_DEPLOY_URL", "")
	t.Setenv("TOSSI_RAN_URL", "")
	t.Setenv("TOSSI_O1_URL", "")
	out := domainsStatus(context.Background())
	r := out["ric"].(domainView)
	if !r.Answers || r.Data["pods_up"] != 15.0 || r.Data["phase"] != "healthy" {
		t.Fatalf("%+v", r)
	}
	if n := r.Data["e2_nodes"].([]gin.H); len(n) != 1 || n[0]["state"] != "CONNECTED" {
		t.Fatalf("e2 %+v", r.Data["e2_nodes"])
	}
	if s := out["smo"].(domainView); s.Answers || s.Why == "" {
		t.Fatalf("smo %+v", s)
	}
}
