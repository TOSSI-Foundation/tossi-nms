// SPDX-FileCopyrightText: 2026 coRAN LABS Private Limited
// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

package webui_service

// GET /api/domains/status: RAN, dApps, SMO, Near-RT RIC (E2 nodes, xApps) and O1, each from that domain's own service
// (the RAN live backend, the RAN / SMO / RIC deploy services, the O1 agent) — never through TOSSI Agents, so the pages
// keep showing every domain when the agents are down (operator 2026-11-28). Each domain answers on its own: a service
// that does not answer says so, the others still show.

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
)

var domainClient = &http.Client{Timeout: 4 * time.Second}

// getJSON calls one service (address and token from the NMS's own settings) and decodes its JSON answer.
func getJSON(ctx context.Context, urlEnv, tokenEnv, path string) (any, error) {
	base := strings.TrimRight(os.Getenv(urlEnv), "/")
	if base == "" {
		return nil, fmt.Errorf("not connected to this NMS (%s not set)", urlEnv)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, base+path, nil)
	if err != nil {
		return nil, err
	}
	if t := os.Getenv(tokenEnv); t != "" {
		req.Header.Set("Authorization", "Bearer "+t)
	}
	resp, err := domainClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("not answering")
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("answered %d", resp.StatusCode)
	}
	var v any
	if err := json.NewDecoder(resp.Body).Decode(&v); err != nil {
		return nil, fmt.Errorf("an answer that is not JSON")
	}
	return v, nil
}

func asMap(v any) map[string]any {
	m, _ := v.(map[string]any)
	return m
}

func asList(v any) []any {
	l, _ := v.([]any)
	return l
}

// listOf: a JSON list, or the first list-valued field of an object ({"nodes": [...]} / {"xapps": [...]}).
func listOf(v any, keys ...string) []any {
	if l := asList(v); l != nil {
		return l
	}
	m := asMap(v)
	for _, k := range keys {
		if l := asList(m[k]); l != nil {
			return l
		}
	}
	return nil
}

// deployView: a deploy service's /status in a few fields (phase, deployed, components up of total, problems).
func deployView(v any) gin.H {
	m := asMap(v)
	up, total := 0.0, 0.0
	parts := []gin.H{}
	for _, c := range asList(m["components"]) {
		cm := asMap(c)
		u, _ := cm["up"].(float64)
		t, _ := cm["total"].(float64)
		up, total = up+u, total+t
		parts = append(parts, gin.H{"name": cm["name"], "namespace": cm["namespace"], "up": u, "total": t, "state": cm["state"]})
	}
	return gin.H{"phase": m["phase"], "deployed": m["deployed"], "target": m["target"], "since": m["since"],
		"pods_up": up, "pods_total": total, "problems": len(asList(m["problems"])), "reason": m["reason"], "components": parts}
}

type domainView struct {
	Answers bool   `json:"answers"`
	Why     string `json:"why,omitempty"`
	Data    gin.H  `json:"data,omitempty"`
}

func domainsStatus(ctx context.Context) gin.H {
	out := gin.H{"at": time.Now().UTC().Format(time.RFC3339)}
	var mu sync.Mutex
	var wg sync.WaitGroup
	put := func(name string, v domainView) {
		mu.Lock()
		out[name] = v
		mu.Unlock()
	}
	run := func(f func()) {
		wg.Add(1)
		go func() { defer wg.Done(); f() }()
	}

	// RAN: the stacks running (the RAN deploy service) and the live gNB view (the RAN live backend)
	run(func() {
		v := domainView{Data: gin.H{}}
		if r, err := getJSON(ctx, "TOSSI_RAN_DEPLOY_URL", "TOSSI_RAN_DEPLOY_TOKEN", "/api/deploy/running"); err != nil {
			v.Why = "RAN deploy service " + err.Error()
		} else {
			v.Answers = true
			stacks, dapps := []gin.H{}, []gin.H{}
			for _, s := range listOf(r, "running") {
				sm := asMap(s)
				parts := []gin.H{}
				for _, p := range asList(sm["parts"]) {
					pm := asMap(p)
					parts = append(parts, gin.H{"name": pm["name"], "state": pm["state"]})
				}
				row := gin.H{"stack": sm["stack"], "group": sm["group"], "server": sm["server"], "address": sm["address"],
					"state": sm["state"], "parts": parts}
				stacks = append(stacks, row)
				if name, _ := sm["stack"].(string); strings.HasSuffix(name, "-dapp") {
					dapps = append(dapps, row)
				}
			}
			v.Data["stacks"], v.Data["dapp_stacks"] = stacks, dapps
		}
		if l, err := getJSON(ctx, "TOSSI_RAN_URL", "TOSSI_RAN_LIVE_TOKEN", "/api/state"); err != nil {
			v.Data["live_why"] = "RAN live backend " + err.Error()
		} else {
			m := asMap(l)
			v.Data["cells"] = len(listOf(m["cells"]))
			v.Data["ues"] = len(listOf(m["ues"]))
			v.Data["gnb"] = m["gnb"]
		}
		put("ran", v)
	})
	// SMO: its deploy service's status
	run(func() {
		if s, err := getJSON(ctx, "TOSSI_SMO_URL", "TOSSI_SMO_TOKEN", "/api/smo/status"); err != nil {
			put("smo", domainView{Why: "SMO deploy service " + err.Error()})
		} else {
			put("smo", domainView{Answers: true, Data: deployView(s)})
		}
	})
	// Near-RT RIC: its status, its E2 nodes and its xApps
	run(func() {
		s, err := getJSON(ctx, "TOSSI_RIC_URL", "TOSSI_RIC_TOKEN", "/api/ric/status")
		if err != nil {
			put("ric", domainView{Why: "RIC service " + err.Error()})
			return
		}
		d := deployView(s)
		if e2, err := getJSON(ctx, "TOSSI_RIC_URL", "TOSSI_RIC_TOKEN", "/api/ric/e2/nodes"); err == nil {
			nodes := []gin.H{}
			for _, n := range listOf(e2, "nodes", "e2_nodes") {
				nm := asMap(n)
				nodes = append(nodes, gin.H{"name": firstOf(nm, "inventoryName", "name"), "state": firstOf(nm, "connectionStatus", "state")})
			}
			d["e2_nodes"] = nodes
		}
		if xa, err := getJSON(ctx, "TOSSI_RIC_URL", "TOSSI_RIC_TOKEN", "/api/ric/xapps"); err == nil {
			apps := []gin.H{}
			for _, x := range listOf(xa, "xapps", "apps") {
				xm := asMap(x)
				apps = append(apps, gin.H{"name": firstOf(xm, "name", "xapp"), "state": firstOf(xm, "state", "status", "phase")})
			}
			d["xapps"] = apps
		}
		put("ric", domainView{Answers: true, Data: d})
	})
	// O1: the RANs it manages
	run(func() {
		if r, err := getJSON(ctx, "TOSSI_O1_URL", "TOSSI_O1_TOKEN", "/api/o1/rans"); err != nil {
			put("o1", domainView{Why: "O1 agent " + err.Error()})
		} else {
			put("o1", domainView{Answers: true, Data: gin.H{"rans": len(listOf(r, "rans"))}})
		}
	})
	wg.Wait()
	return out
}

func firstOf(m map[string]any, keys ...string) any {
	for _, k := range keys {
		if v, ok := m[k]; ok && v != nil && v != "" {
			return v
		}
	}
	return nil
}

var domainsCache cached

// AddDomainsStatus serves GET /api/domains/status (any signed-in user).
func AddDomainsStatus(engine *gin.Engine, middlewares ...gin.HandlerFunc) {
	h := append(append([]gin.HandlerFunc{}, middlewares...), func(c *gin.Context) {
		c.JSON(http.StatusOK, domainsCache.get(5*time.Second, domainsStatus))
	})
	engine.GET("/api/domains/status", h...)
}
