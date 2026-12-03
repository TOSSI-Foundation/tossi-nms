// SPDX-FileCopyrightText: 2026 coRAN LABS Private Limited
// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

package webui_service

// POST /api/intent/quick {text, apply}: common intents read by plain rules and carried out by the NMS itself, through
// its own configuration API — no model and no agents (operator 2026-11-28: "intent does not always need an LLM").
//
//	"raise / lower / set the downlink (or uplink) bitrate of slice X [to N Mbps]" -> the slice's device groups' QoS:
//	    without a value: the question "to what value?"; with one: the plan (old -> new); with apply: written
//	"is my network healthy?" -> answered from the core's and the domains' own status
//
// Anything else answers {matched: false}: the page then sends the intent to TOSSI Agents (their model). A change is
// written by calling the NMS's own API with the caller's login, so the caller's rights, the API's checks and the core's
// nfconfig sync apply exactly as when the operator edits the device group by hand.

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
)

var (
	rateRe = regexp.MustCompile(`(?i)^\s*(raise|increase|set|lower|reduce|decrease|change|make)\s+(?:the\s+)?(downlink|uplink|dl|ul)\s+` +
		`(?:bit\s?rate|rate|mbr|ambr|speed|bandwidth)\s+(?:of|for|on)\s+(?:the\s+)?slice\s+([A-Za-z0-9._-]+)` +
		`(?:\s+to\s+([0-9]+(?:\.[0-9]+)?)\s*(bps|kbps|mbps|gbps|kbit/s|mbit/s|gbit/s|k|m|g)?)?\s*[.!]?\s*$`)
	imageRe  = regexp.MustCompile(`(?i)^\s*(?:set|change|update|switch|pin)\s+(?:the\s+)?image\s+(?:of|for)\s+(?:the\s+)?([a-z0-9_-]+)\s+to\s+(\S+?)\s*[.!]?\s*$`)
	undoRe   = regexp.MustCompile(`(?i)^\s*undo\s+(?:the\s+)?(?:last\s+)?image\s+change\s*[.!]?\s*$`)
	healthRe = regexp.MustCompile(`(?i)\b(is|are)\b.*\b(network|core|ran|everything|stack|stacks)\b.*\b(healthy|ok|okay|up|working|fine)\b`)
)

// bits per second per unit
var perUnit = map[string]float64{"bps": 1, "kbps": 1e3, "mbps": 1e6, "gbps": 1e9, "kbit/s": 1e3, "mbit/s": 1e6, "gbit/s": 1e9,
	"k": 1e3, "m": 1e6, "g": 1e9}

func unitOf(u string) float64 {
	if v, ok := perUnit[strings.ToLower(strings.TrimSpace(u))]; ok {
		return v
	}
	return 1e6 // a number without a unit is Mbit/s, as the operator says bitrates
}

func human(bps float64) string {
	switch {
	case bps >= 1e9:
		return strconv.FormatFloat(bps/1e9, 'f', -1, 64) + " Gbit/s"
	case bps >= 1e6:
		return strconv.FormatFloat(bps/1e6, 'f', -1, 64) + " Mbit/s"
	case bps >= 1e3:
		return strconv.FormatFloat(bps/1e3, 'f', -1, 64) + " kbit/s"
	}
	return strconv.FormatFloat(bps, 'f', -1, 64) + " bit/s"
}

// self calls this NMS's own API as the caller (their JWT), so its checks and rights apply.
func self(ctx context.Context, auth, method, path string, body any) (any, int, error) {
	var rd io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return nil, 0, err
		}
		rd = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, "http://127.0.0.1:"+envOr("TOSSI_NMS_PORT", "5000")+path, rd)
	if err != nil {
		return nil, 0, err
	}
	if auth != "" {
		req.Header.Set("Authorization", auth)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := (&http.Client{Timeout: 15 * time.Second}).Do(req)
	if err != nil {
		return nil, 0, err
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	var v any
	_ = json.Unmarshal(raw, &v)
	if resp.StatusCode >= 300 {
		msg := strings.TrimSpace(string(raw))
		return v, resp.StatusCode, fmt.Errorf("the NMS answered %d: %.200s", resp.StatusCode, msg)
	}
	return v, resp.StatusCode, nil
}

type groupPlan struct {
	Group string `json:"group"`
	DNN   string `json:"dnn"`
	From  string `json:"from"`
	To    string `json:"to"`
}

// bitrateIntent: the plan for a slice's device groups, written when apply is set.
func bitrateIntent(ctx context.Context, auth string, m []string, apply bool) gin.H {
	dir := strings.ToLower(m[2])
	down := dir == "downlink" || dir == "dl"
	field, word := "dnn-mbr-uplink", "uplink"
	if down {
		field, word = "dnn-mbr-downlink", "downlink"
	}
	slice := m[3]
	out := gin.H{"matched": true, "rule": "slice bitrate", "reading": fmt.Sprintf("Change the %s bitrate of slice %s", word, slice)}
	sv, code, err := self(ctx, auth, http.MethodGet, "/config/v1/network-slice/"+url.PathEscape(slice), nil)
	if err != nil {
		if code == http.StatusNotFound {
			out["error"] = fmt.Sprintf("there is no slice %q in this NMS", slice)
		} else {
			out["error"] = err.Error()
		}
		return out
	}
	groups := asList(asMap(sv)["site-device-group"])
	if len(groups) == 0 {
		out["error"] = fmt.Sprintf("slice %s has no device group, so no bitrate to change", slice)
		return out
	}
	var want float64
	if m[4] != "" {
		n, _ := strconv.ParseFloat(m[4], 64)
		want = n * unitOf(m[5])
	}
	var plans []groupPlan
	bodies := map[string]map[string]any{}
	for _, g := range groups {
		name, _ := g.(string)
		gv, _, err := self(ctx, auth, http.MethodGet, "/config/v1/device-group/"+url.PathEscape(name), nil)
		if err != nil {
			out["error"] = fmt.Sprintf("device group %s: %v", name, err)
			return out
		}
		gm := asMap(gv)
		ip := asMap(gm["ip-domain-expanded"])
		q := asMap(ip["ue-dnn-qos"])
		if gm == nil || ip == nil || q == nil {
			out["error"] = fmt.Sprintf("device group %s has no QoS to change", name)
			return out
		}
		unit, _ := q["bitrate-unit"].(string)
		cur, _ := q[field].(float64)
		u := unitOf(firstNonEmptyStr(unit, "bps"))
		p := groupPlan{Group: name, DNN: fmt.Sprint(ip["dnn"]), From: human(cur * u)}
		if want > 0 {
			p.To = human(want)
			q[field] = int64(want / u)
			bodies[name] = gm
		}
		plans = append(plans, p)
	}
	out["plan"] = plans
	if want == 0 {
		now := []string{}
		for _, p := range plans {
			now = append(now, fmt.Sprintf("%s: %s", p.Group, p.From))
		}
		out["question"] = fmt.Sprintf("To what %s bitrate for slice %s? Now: %s.", word, slice, strings.Join(now, ", "))
		return out
	}
	if !apply {
		out["confirm"] = fmt.Sprintf("Set the %s bitrate of slice %s to %s (%d device group%s)?", word, slice, human(want), len(plans), plural(len(plans)))
		return out
	}
	for name, body := range bodies {
		if _, _, err := self(ctx, auth, http.MethodPut, "/config/v1/device-group/"+url.PathEscape(name), body); err != nil {
			out["error"] = fmt.Sprintf("device group %s not changed: %v", name, err)
			return out
		}
	}
	out["done"] = fmt.Sprintf("The %s bitrate of slice %s is now %s; the core's NFs read it from the NMS.", word, slice, human(want))
	return out
}

func plural(n int) string {
	if n == 1 {
		return ""
	}
	return "s"
}

func firstNonEmptyStr(a ...string) string {
	for _, s := range a {
		if s != "" {
			return s
		}
	}
	return ""
}

// healthIntent answers "is my network healthy?" from the core's and the domains' own status.
func healthIntent(ctx context.Context) gin.H {
	c := coreStatus(ctx)
	d := domainsStatus(ctx)
	var bad, good []string
	nfs, _ := c["nfs"].([]nfView)
	for _, n := range nfs {
		if n.Why == "not deployed" {
			continue
		}
		if !n.Answers {
			bad = append(bad, fmt.Sprintf("%s: %s", strings.ToUpper(n.NF), n.Why))
		}
	}
	sm, _ := c["summary"].(gin.H)
	good = append(good, fmt.Sprintf("core: %v of %v NFs answering", sm["answering"], sm["nfs"]))
	for _, k := range []string{"smo", "ric"} {
		if v, ok := d[k].(domainView); ok {
			if !v.Answers {
				bad = append(bad, strings.ToUpper(k)+": "+v.Why)
			} else if v.Data["deployed"] == true {
				if v.Data["phase"] != "healthy" {
					bad = append(bad, fmt.Sprintf("%s: %v", strings.ToUpper(k), v.Data["phase"]))
				} else {
					good = append(good, strings.ToUpper(k)+" healthy")
				}
			}
		}
	}
	if v, ok := d["ran"].(domainView); ok && v.Answers {
		good = append(good, fmt.Sprintf("%d RAN stacks running", len(asListH(v.Data["stacks"]))))
	}
	answer := "Yes: " + strings.Join(good, ", ") + "."
	if len(bad) > 0 {
		answer = "Not everywhere: " + strings.Join(bad, "; ") + ". The rest: " + strings.Join(good, ", ") + "."
	}
	return gin.H{"matched": true, "rule": "health", "reading": "Is the network healthy?", "answer": answer}
}

func asListH(v any) []gin.H {
	l, _ := v.([]gin.H)
	return l
}

// AddQuickIntent serves POST /api/intent/quick (any signed-in user; a change is written with the caller's own rights).
func AddQuickIntent(engine *gin.Engine, middlewares ...gin.HandlerFunc) {
	h := append(append([]gin.HandlerFunc{}, middlewares...), func(c *gin.Context) {
		var in struct {
			Text  string `json:"text"`
			Apply bool   `json:"apply"`
		}
		if err := c.ShouldBindJSON(&in); err != nil || strings.TrimSpace(in.Text) == "" {
			c.JSON(http.StatusBadRequest, gin.H{"error": "text is required"})
			return
		}
		ctx, cancel := context.WithTimeout(c.Request.Context(), 30*time.Second)
		defer cancel()
		auth := c.GetHeader("Authorization")
		if m := rateRe.FindStringSubmatch(in.Text); m != nil {
			c.JSON(http.StatusOK, bitrateIntent(ctx, auth, m, in.Apply))
			return
		}
		if m := imageRe.FindStringSubmatch(in.Text); m != nil {
			c.JSON(http.StatusOK, imageIntent(ctx, auth, gin.H{"kind": "set-image", "nf": m[1], "image": m[2], "apply": in.Apply}, "Set the image of "+strings.ToUpper(m[1])))
			return
		}
		if undoRe.MatchString(in.Text) {
			c.JSON(http.StatusOK, imageIntent(ctx, auth, gin.H{"kind": "undo"}, "Undo the last image change"))
			return
		}
		if healthRe.MatchString(in.Text) {
			c.JSON(http.StatusOK, healthIntent(ctx))
			return
		}
		c.JSON(http.StatusOK, gin.H{"matched": false})
	})
	engine.POST("/api/intent/quick", h...)
}

// imageIntent: a set-image / undo change through the core deploy agent (POST /api/deploy/change via the NMS's own proxy,
// so only an admin's request is let through).
func imageIntent(ctx context.Context, auth string, body gin.H, reading string) gin.H {
	out := gin.H{"matched": true, "rule": "image", "reading": reading}
	v, _, err := self(ctx, auth, http.MethodPost, "/api/deploy/change", body)
	m := asMap(v)
	if why, _ := m["why"].(string); why != "" {
		out["error"] = why
		return out
	}
	if err != nil {
		out["error"] = err.Error()
		return out
	}
	if p := asMap(m["plan"]); p != nil {
		out["plan_image"] = p
	}
	for _, k := range []string{"confirm", "done"} {
		if s, _ := m[k].(string); s != "" {
			out[k] = s
		}
	}
	return out
}
