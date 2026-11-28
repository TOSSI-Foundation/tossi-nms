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

const amfMetrics = `# HELP amf_ngap_associations x
amf_ngap_associations 1
gnb_session_profile{id="ocucp01",ip="192.168.1.111:10703",state="Connected",tac="000001"} 1
gnb_session_profile{id="ocucp01",ip="192.168.1.111:19405",state="Disconnected",tac="000001"} 1
`

func TestAmfKpisFromItsOwnMetrics(t *testing.T) {
	k := kpisOf("amf", parseMetrics(amfMetrics))
	if k["gnbs_connected"] != 1.0 {
		t.Fatalf("%v", k)
	}
	if g, ok := k["gnbs"].([]gin.H); !ok || len(g) != 1 || g[0]["address"] != "192.168.1.111:10703" {
		t.Fatalf("gnbs %v", k["gnbs"])
	}
}

func TestSmfAndSenfKpis(t *testing.T) {
	s := kpisOf("smf", parseMetrics("smf_pdu_sessions{dnn=\"internet\"} 2\nsmf_pdu_sessions{dnn=\"ims\"} 1\nsmf_upf_unrestored_sessions{upf=\"u\"} 0\n"))
	if s["pdu_sessions"] != 3.0 || s["upf_unrestored_sessions"] != 0.0 {
		t.Fatalf("%v", s)
	}
	f := kpisOf("senf", parseMetrics("senf_up 1\nsenf_gnbs 1\nsenf_measurements 37\nsenf_subscriptions 2\n"))
	if f["gnbs"] != 1.0 || f["measurements"] != 37.0 || f["subscriptions"] != 2.0 {
		t.Fatalf("%v", f)
	}
}

func TestProbeAnyHTTPAnswerIsUp(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusUnauthorized) }))
	defer srv.Close()
	t.Setenv("TOSSI_TEST_URL", srv.URL)
	if v := probe(context.Background(), "test", "TOSSI_TEST_URL"); !v.Answers || v.Code != 401 {
		t.Fatalf("%+v", v)
	}
	t.Setenv("TOSSI_TEST_URL", "")
	if v := probe(context.Background(), "test", "TOSSI_TEST_URL"); v.Set || v.Answers {
		t.Fatalf("%+v", v)
	}
}
