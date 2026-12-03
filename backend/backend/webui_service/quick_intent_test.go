// SPDX-FileCopyrightText: 2026 coRAN LABS Private Limited
// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

package webui_service

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func fakeNMS(t *testing.T, put *map[string]any) *httptest.Server {
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer u" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/config/v1/network-slice/tossi-slice":
			_, _ = w.Write([]byte(`{"slice-name":"tossi-slice","site-device-group":["dg1"]}`))
		case r.Method == http.MethodGet && r.URL.Path == "/config/v1/device-group/dg1":
			_, _ = w.Write([]byte(`{"group-name":"dg1","imsis":["001010000000001"],"ip-domain-expanded":{"dnn":"internet",
			  "ue-dnn-qos":{"dnn-mbr-downlink":200000000,"dnn-mbr-uplink":100000000,"bitrate-unit":"bps"}}}`))
		case r.Method == http.MethodPut && r.URL.Path == "/config/v1/device-group/dg1":
			b, _ := io.ReadAll(r.Body)
			_ = json.Unmarshal(b, put)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
}

func TestSliceBitrateWithoutAValueAsks(t *testing.T) {
	var put map[string]any
	srv := fakeNMS(t, &put)
	defer srv.Close()
	t.Setenv("TOSSI_NMS_PORT", srv.URL[strings.LastIndex(srv.URL, ":")+1:])
	m := rateRe.FindStringSubmatch("Raise the downlink bitrate of slice tossi-slice")
	if m == nil {
		t.Fatal("the rule did not match")
	}
	out := bitrateIntent(context.Background(), "Bearer u", m, false)
	if q, _ := out["question"].(string); !strings.Contains(q, "200 Mbit/s") {
		t.Fatalf("%v", out)
	}
}

func TestSliceBitratePlannedThenWritten(t *testing.T) {
	var put map[string]any
	srv := fakeNMS(t, &put)
	defer srv.Close()
	t.Setenv("TOSSI_NMS_PORT", srv.URL[strings.LastIndex(srv.URL, ":")+1:])
	m := rateRe.FindStringSubmatch("set the downlink bitrate of slice tossi-slice to 500 Mbps")
	if out := bitrateIntent(context.Background(), "Bearer u", m, false); !strings.Contains(out["confirm"].(string), "500 Mbit/s") || put != nil {
		t.Fatalf("plan %v put %v", out, put)
	}
	out := bitrateIntent(context.Background(), "Bearer u", m, true)
	if out["done"] == nil {
		t.Fatalf("%v", out)
	}
	q := put["ip-domain-expanded"].(map[string]any)["ue-dnn-qos"].(map[string]any)
	if q["dnn-mbr-downlink"] != 5e8 || q["dnn-mbr-uplink"] != 1e8 {
		t.Fatalf("written %v", q)
	}
}

func TestNoRuleIsNotMatched(t *testing.T) {
	if rateRe.MatchString("why is the internet slow?") || !healthRe.MatchString("Is my network healthy?") {
		t.Fatal("rules")
	}
}

func TestImageRules(t *testing.T) {
	m := imageRe.FindStringSubmatch("set the image of AMF to adityagairola23/amf:2.0-c")
	if m == nil || m[1] != "AMF" || m[2] != "adityagairola23/amf:2.0-c" {
		t.Fatalf("%v", m)
	}
	if !undoRe.MatchString("undo the last image change") || rateRe.MatchString("set the image of amf to x:y") {
		t.Fatal("rules")
	}
}
