// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

package webui_service

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func pod(t *testing.T, raw string) k8sPod {
	t.Helper()
	var p k8sPod
	if err := json.Unmarshal([]byte(raw), &p); err != nil {
		t.Fatal(err)
	}
	return p
}

func TestViewNamesWhyAPodIsNotReady(t *testing.T) {
	p := pod(t, `{"metadata":{"name":"amf-5cb876dfcd-8bzs5","labels":{"app":"amf"}},"spec":{"containers":[{"image":"x/amf:1"}]},
	  "status":{"phase":"Running","containerStatuses":[{"ready":false,"restartCount":7,"state":{"waiting":{"reason":"CrashLoopBackOff"}}}]}}`)
	v := view(p)
	if v.Ready || v.Why != "CrashLoopBackOff" || v.Restarts != 7 || workload(p) != "amf" {
		t.Fatalf("%+v %s", v, workload(p))
	}
}

func TestViewPendingUnschedulable(t *testing.T) {
	p := pod(t, `{"metadata":{"name":"master-agent-6788748444-ltcrq"},"status":{"phase":"Pending",
	  "conditions":[{"type":"PodScheduled","status":"False","reason":"Unschedulable"}]}}`)
	if v := view(p); v.Ready || v.Why != "Pending: Unschedulable" {
		t.Fatalf("%+v", v)
	}
	if workloadOfDeploy(p) != "master-agent" {
		t.Fatal(workloadOfDeploy(p))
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
