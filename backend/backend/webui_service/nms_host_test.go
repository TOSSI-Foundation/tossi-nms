// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

package webui_service

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestNmsHostFindsItsMachine(t *testing.T) {
	var pods, nodes string
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/v1/namespaces/tossi/pods":
			_, _ = w.Write([]byte(pods))
		case "/api/v1/nodes":
			_, _ = w.Write([]byte(nodes))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer api.Close()
	t.Setenv("TOSSI_KUBE_URL", api.URL)
	t.Setenv("POD_NAMESPACE", "tossi")
	t.Setenv("NODE_IP", "")
	run := func() map[string]any {
		nmsHostCluster = &clusterResolver{}
		return nmsHost(context.Background())
	}

	// in a pod: its pod's node
	pods = `{"items":[{"metadata":{"name":"nms-0","namespace":"tossi"},"spec":{"nodeName":"edge-111"},"status":{"hostIP":"10.10.1.111"}}]}`
	if h := run(); h["address"] != "10.10.1.111" || h["node"] != "edge-111" || h["how"] != "pod" || h["namespace"] != "tossi" {
		t.Fatalf("pod: %v", h)
	}
	// not in a pod: the node named as this machine
	pods = `{"items":[]}`
	nodes = `{"items":[{"metadata":{"name":"edge-112"},"status":{"addresses":[{"type":"Hostname","address":"edge-112"},{"type":"InternalIP","address":"10.10.1.112"}]}}]}`
	if h := run(); h["address"] != "10.10.1.112" || h["how"] != "node" {
		t.Fatalf("node: %v", h)
	}
	// neither: no address, and why
	nodes = `{"items":[]}`
	if h := run(); h["address"] != "" || h["why"] == "" {
		t.Fatalf("none: %v", h)
	}
	// the install's NODE_IP comes first
	t.Setenv("NODE_IP", "10.10.1.115")
	t.Setenv("NODE_NAME", "edge-115")
	if h := run(); h["address"] != "10.10.1.115" || h["node"] != "edge-115" || h["how"] != "install" {
		t.Fatalf("install: %v", h)
	}
}
