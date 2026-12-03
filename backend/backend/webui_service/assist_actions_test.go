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

	"github.com/gin-gonic/gin"
)

// only the listed actions, with every field, ever become a proposal
func TestOnlyKnownCompleteActionsArePrepared(t *testing.T) {
	ok := []assistAction{
		{"slice_bitrate", map[string]any{"slice": "tossi-slice", "direction": "downlink", "mbps": 50.0}},
		{"slice_tac", map[string]any{"slice": "tossi-slice", "tac": 7.0}},
		{"nf_image", map[string]any{"nf": "amf", "image": "docker.io/x/amf:1"}},
		{"mcx", map[string]any{"on": true}},
		{"agent", map[string]any{"name": "master-agent", "action": "restart"}},
		{"sensing_test", map[string]any{}},
		{"undo_image", nil},
	}
	for _, a := range ok {
		if s, err := checkAction(a); err != nil || s == "" {
			t.Fatalf("%s refused: %v", a.Name, err)
		}
	}
	bad := []assistAction{
		{"rm_rf", nil},
		{"slice_tac", map[string]any{"slice": "tossi-slice", "tac": 0.0}},
		{"slice_tac", map[string]any{"slice": "../x", "tac": 5.0}},
		{"slice_bitrate", map[string]any{"slice": "s", "direction": "sideways", "mbps": 5.0}},
		{"agent", map[string]any{"name": "master-agent", "action": "delete"}},
		{"agent", map[string]any{"name": "a; rm -rf /", "action": "stop"}},
		{"mcx", map[string]any{"on": "yes"}},
		{"sensing_test", map[string]any{"minutes": 90.0}},
	}
	for _, a := range bad {
		if _, err := checkAction(a); err == nil {
			t.Fatalf("%v was accepted", a)
		}
	}
}

// the model's reply: its JSON when it gives one (a proposal only when the action checks out), else its plain text
func TestTheReplyBecomesAnAnswerAndAProposal(t *testing.T) {
	text, a := readReply("thinking... {\"answer\":\"I can change it.\",\"action\":{\"name\":\"slice_tac\",\"args\":{\"slice\":\"tossi-slice\",\"tac\":5}}}")
	out := proposal(text, a, "")
	p, _ := out["proposal"].(gin.H)
	if text != "I can change it." || p == nil || !strings.Contains(p["summary"].(string), "TAC of slice tossi-slice to 5") {
		t.Fatalf("%q %v", text, out)
	}
	text, a = readReply("no JSON here")
	if text != "no JSON here" || a != nil {
		t.Fatalf("%q %v", text, a)
	}
	text, a = readReply(`{"answer":"x","action":{"name":"drop_core","args":{}}}`)
	out = proposal(text, a, "")
	if out["proposal"] != nil || !strings.Contains(out["answer"].(string), "could not be prepared") {
		t.Fatalf("%v", out)
	}
}

// requests the rules know need no model
func TestRulesProposeWithoutAModel(t *testing.T) {
	a, why := ruleAction("set the downlink bitrate of slice tossi-slice to 2 Gbps")
	if a == nil || a.Name != "slice_bitrate" || a.Args["mbps"].(float64) != 2000 || why != "" {
		t.Fatalf("%v %q", a, why)
	}
	if a, why := ruleAction("raise the uplink bitrate of slice tossi-slice"); a != nil || !strings.Contains(why, "To what value") {
		t.Fatalf("%v %q", a, why)
	}
	if a, _ := ruleAction("how is my core?"); a != nil {
		t.Fatalf("%v", a)
	}
}

// a confirmed TAC change rewrites only the TAC of the slice's gNB entries, with the caller's own login
func TestSliceTacChangesOnlyTheTac(t *testing.T) {
	var posted map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer admin" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		switch r.Method {
		case http.MethodGet:
			_, _ = w.Write([]byte(`{"slice-name":"tossi-slice","slice-id":{"sst":"1","sd":"010203"},"site-info":{"site-name":"site1","plmn":{"mcc":"001","mnc":"01"},"gNodeBs":[{"name":"gnb1","tac":1}]}}`))
		case http.MethodPost:
			b, _ := io.ReadAll(r.Body)
			_ = json.Unmarshal(b, &posted)
			_, _ = w.Write([]byte(`{}`))
		}
	}))
	defer srv.Close()
	t.Setenv("TOSSI_NMS_PORT", srv.URL[strings.LastIndex(srv.URL, ":")+1:])
	out := runAction(context.Background(), "Bearer admin", assistAction{"slice_tac", map[string]any{"slice": "tossi-slice", "tac": 7.0}})
	if out["ok"] != true {
		t.Fatalf("%v", out)
	}
	site := posted["site-info"].(map[string]any)
	g := site["gNodeBs"].([]any)[0].(map[string]any)
	if g["tac"].(float64) != 7 || g["name"] != "gnb1" || site["site-name"] != "site1" || posted["slice-id"].(map[string]any)["sd"] != "010203" {
		t.Fatalf("%v", posted)
	}
	if out := runAction(context.Background(), "Bearer user", assistAction{"slice_tac", map[string]any{"slice": "tossi-slice", "tac": 7.0}}); out["ok"] != false {
		t.Fatalf("a refused login must not change anything: %v", out)
	}
}
