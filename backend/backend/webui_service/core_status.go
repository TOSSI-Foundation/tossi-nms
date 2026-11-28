// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

package webui_service

// The NMS's own view of the core, from the core's own interfaces — each NF's KPI endpoint (/metrics, Prometheus text,
// as the NFs publish them) or, for an NF without one, its service port — and of the framework (does each service the
// NMS uses answer). Never through TOSSI Agents and never through Kubernetes: when the agents are down the pages still
// show the core (operator 2026-11-27: "from core KPIs or the core's API, not dependent on my agents").
//
//	GET /api/core/status       every NF: answers or not, and its KPIs (gNBs, PDU sessions, sensing ...)
//	GET /api/framework/status  each service the NMS uses: answers or not

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
)

func envOr(k, def string) string {
	if v := strings.TrimSpace(os.Getenv(k)); v != "" {
		return v
	}
	return def
}

// the core's NFs and where each publishes: "metrics" = its KPI endpoint (port/metrics); "port" = only its service port.
// sbi is the NF's own service port: when its KPI endpoint does not answer but sbi does, the NF runs (an older build without
// the KPI endpoint, or a service that does not publish that port) — said so, never "not answering".
var coreNFs = []struct {
	nf, kind  string
	port, sbi int
}{
	{"amf", "metrics", 9089, 29518}, {"smf", "metrics", 9089, 29502}, {"nrf", "metrics", 8080, 29510}, {"ausf", "metrics", 8080, 29509},
	{"udm", "metrics", 8080, 29503}, {"udr", "metrics", 8080, 29504}, {"pcf", "metrics", 8080, 29507}, {"nssf", "metrics", 8080, 29531},
	{"nwdaf", "metrics", 9089, 29520}, {"senf", "metrics", 9089, 29545}, {"nef", "port", 29505, 29505}, {"lmf", "port", 29572, 29572},
}

// nfHost is where an NF's service is reached (a variable so the tests can point it at a local listener).
var nfHost = func(nf, ns string) string { return fmt.Sprintf("%s.%s.svc.cluster.local", nf, ns) }

func dialOK(ctx context.Context, host string, port int) bool {
	d := net.Dialer{Timeout: 3 * time.Second}
	c, err := d.DialContext(ctx, "tcp", net.JoinHostPort(host, fmt.Sprint(port)))
	if err != nil {
		return false
	}
	c.Close()
	return true
}

// ---- Prometheus text -------------------------------------------------------------------------------------------------

type sample struct {
	labels map[string]string
	value  float64
}

var labelRe = regexp.MustCompile(`(\w+)="((?:[^"\\]|\\.)*)"`)

// parseMetrics reads Prometheus text: name{labels} value (comments and timestamps ignored).
func parseMetrics(text string) map[string][]sample {
	out := map[string][]sample{}
	sc := bufio.NewScanner(strings.NewReader(text))
	sc.Buffer(make([]byte, 0, 64*1024), 1<<20)
	for sc.Scan() {
		l := strings.TrimSpace(sc.Text())
		if l == "" || strings.HasPrefix(l, "#") {
			continue
		}
		name, rest, labels := l, "", map[string]string{}
		if i := strings.IndexByte(l, '{'); i >= 0 {
			j := strings.LastIndexByte(l, '}')
			if j < i {
				continue
			}
			name, rest = l[:i], strings.TrimSpace(l[j+1:])
			for _, m := range labelRe.FindAllStringSubmatch(l[i+1:j], -1) {
				labels[m[1]] = m[2]
			}
		} else if f := strings.Fields(l); len(f) >= 2 {
			name, rest = f[0], f[1]
		}
		v, err := strconv.ParseFloat(strings.Fields(rest + " 0")[0], 64)
		if err != nil {
			continue
		}
		out[name] = append(out[name], sample{labels, v})
	}
	return out
}

func sum(m map[string][]sample, name string) (float64, bool) {
	s, ok := m[name]
	t := 0.0
	for _, x := range s {
		t += x.value
	}
	return t, ok
}

// kpisOf picks each NF's operator-facing numbers from its own metrics.
func kpisOf(nf string, m map[string][]sample) gin.H {
	k := gin.H{}
	set := func(key, metric string) {
		if v, ok := sum(m, metric); ok {
			k[key] = v
		}
	}
	switch nf {
	case "amf":
		set("gnbs_connected", "amf_ngap_associations")
		gnbs := []gin.H{}
		for _, s := range m["gnb_session_profile"] {
			if s.value == 1 && s.labels["state"] == "Connected" {
				gnbs = append(gnbs, gin.H{"id": s.labels["id"], "address": s.labels["ip"], "tac": s.labels["tac"]})
			}
		}
		k["gnbs"] = gnbs
	case "smf":
		set("pdu_sessions", "smf_pdu_sessions")
		set("upf_unrestored_sessions", "smf_upf_unrestored_sessions")
	case "nwdaf":
		set("nrf_registered", "nwdaf_nrf_registered")
		set("analytics_subscriptions", "nwdaf_analytics_subscriptions")
	case "senf":
		set("gnbs", "senf_gnbs")
		set("measurements", "senf_measurements")
		set("subscriptions", "senf_subscriptions")
	}
	return k
}

// ---- reading the NFs ---------------------------------------------------------------------------------------------------

type nfView struct {
	NF      string `json:"nf"`
	Kind    string `json:"kind"` // metrics | port
	Answers bool   `json:"answers"`
	Why     string `json:"why,omitempty"`
	KPIs    gin.H  `json:"kpis,omitempty"`
}

var nfClient = &http.Client{Timeout: 3 * time.Second}

func readNF(ctx context.Context, ns, nf, kind string, port, sbi int) nfView {
	v := nfView{NF: nf, Kind: kind}
	host := nfHost(nf, ns)
	if kind == "port" {
		if !dialOK(ctx, host, port) {
			v.Why = "its service port does not answer"
			return v
		}
		v.Answers = true
		return v
	}
	noKPIs := func(why string) nfView {
		if sbi > 0 && dialOK(ctx, host, sbi) {
			v.Answers = true
			v.Why = fmt.Sprintf("runs, but %s (port %d): an older build without it, or its service does not publish that port — Deploy, TossiCore updates it", why, port)
			return v
		}
		v.Why = why
		return v
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, fmt.Sprintf("http://%s/metrics", net.JoinHostPort(host, fmt.Sprint(port))), nil)
	if err != nil {
		v.Why = err.Error()
		return v
	}
	resp, err := nfClient.Do(req)
	if err != nil {
		if strings.Contains(err.Error(), "no such host") {
			v.Why = "not deployed"
			return v
		}
		return noKPIs("its KPI endpoint does not answer")
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return noKPIs(fmt.Sprintf("its KPI endpoint answered %d", resp.StatusCode))
	}
	var b strings.Builder
	sc := bufio.NewScanner(resp.Body)
	sc.Buffer(make([]byte, 0, 64*1024), 1<<20)
	for sc.Scan() {
		b.WriteString(sc.Text())
		b.WriteByte('\n')
	}
	v.Answers = true
	v.KPIs = kpisOf(nf, parseMetrics(b.String()))
	return v
}

func coreStatus(ctx context.Context) gin.H {
	ns := envOr("TOSSI_CORE_NAMESPACE", "tossi-core")
	nfs := make([]nfView, len(coreNFs))
	var wg sync.WaitGroup
	for i, n := range coreNFs {
		wg.Add(1)
		go func(i int, nf, kind string, port, sbi int) {
			defer wg.Done()
			nfs[i] = readNF(ctx, ns, nf, kind, port, sbi)
		}(i, n.nf, n.kind, n.port, n.sbi)
	}
	wg.Wait()
	deployed, up := 0, 0
	var gnbs, sessions any
	for _, n := range nfs {
		if n.Why == "not deployed" {
			continue
		}
		deployed++
		if n.Answers {
			up++
		}
		if n.NF == "amf" && n.KPIs != nil {
			gnbs = n.KPIs["gnbs_connected"]
		}
		if n.NF == "smf" && n.KPIs != nil {
			sessions = n.KPIs["pdu_sessions"]
		}
	}
	return gin.H{"namespace": ns, "at": time.Now().UTC().Format(time.RFC3339), "nfs": nfs,
		"summary": gin.H{"nfs": deployed, "answering": up, "gnbs_connected": gnbs, "pdu_sessions": sessions}}
}

// ---- /api/framework/status --------------------------------------------------------------------------------------------

type serviceView struct {
	Name    string `json:"name"`
	Env     string `json:"env"`
	Set     bool   `json:"set"`
	Answers bool   `json:"answers"`
	Code    int    `json:"code,omitempty"`
	Why     string `json:"why,omitempty"`
	// WithStack: an agent that runs only while its stack does (operator 2026-11-28): not answering is not a fault
	WithStack bool `json:"with_stack,omitempty"`
}

// the services the NMS forwards to, by their address variable
var services = []struct{ name, env string }{
	{"TOSSI Agents (master, MDO)", "TOSSI_AGENTS_URL"}, {"Core deploy agent", "TOSSI_DEPLOY_URL"},
	{"RAN deploy agent", "TOSSI_RAN_DEPLOY_URL"}, {"RAN live backend", "TOSSI_RAN_URL"},
	{"RAN layer agents", "TOSSI_RAN_AGENTS_URL"}, {"SMO deploy agent", "TOSSI_SMO_URL"},
	{"SMO ops agent (runs while an SMO does)", "TOSSI_SMO_OPS_URL"}, {"Near-RT RIC agent", "TOSSI_RIC_URL"}, {"O1 agent", "TOSSI_O1_URL"},
}

var probeClient = &http.Client{Timeout: 2 * time.Second}

// probe: any HTTP answer at the service's address (even 401/404) means it is up; no answer is the fault.
func probe(ctx context.Context, name, env string) serviceView {
	v := serviceView{Name: name, Env: env}
	url := strings.TrimRight(os.Getenv(env), "/")
	if url == "" {
		v.Why = "not connected to this NMS (" + env + " not set)"
		return v
	}
	v.Set = true
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url+"/", nil)
	if err != nil {
		v.Why = err.Error()
		return v
	}
	resp, err := probeClient.Do(req)
	if err != nil {
		v.Why = "not answering"
		if env == "TOSSI_SMO_OPS_URL" { // started by the SMO deploy agent with its SMO, stopped without one
			v.WithStack, v.Why = true, "not running: it runs only while an SMO is up (the SMO deploy agent starts it)"
		}
		return v
	}
	resp.Body.Close()
	v.Answers, v.Code = true, resp.StatusCode
	return v
}

func frameworkStatus(ctx context.Context) gin.H {
	svc := make([]serviceView, len(services))
	var wg sync.WaitGroup
	for i, s := range services {
		wg.Add(1)
		go func(i int, name, env string) {
			defer wg.Done()
			svc[i] = probe(ctx, name, env)
		}(i, s.name, s.env)
	}
	wg.Wait()
	return gin.H{"at": time.Now().UTC().Format(time.RFC3339), "services": svc}
}

// ---- routes -----------------------------------------------------------------------------------------------------------

type cached struct {
	mu  sync.Mutex
	at  time.Time
	val gin.H
}

func (c *cached) get(ttl time.Duration, f func(context.Context) gin.H) gin.H {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.val != nil && time.Since(c.at) < ttl {
		return c.val
	}
	ctx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
	defer cancel()
	c.val, c.at = f(ctx), time.Now()
	return c.val
}

var coreCache, frameworkCache cached

// AddCoreStatus serves the NMS's own core and framework views (any signed-in user; GET only).
func AddCoreStatus(engine *gin.Engine, middlewares ...gin.HandlerFunc) {
	core := append(append([]gin.HandlerFunc{}, middlewares...), func(c *gin.Context) {
		c.JSON(http.StatusOK, coreCache.get(5*time.Second, coreStatus))
	})
	fw := append(append([]gin.HandlerFunc{}, middlewares...), func(c *gin.Context) {
		c.JSON(http.StatusOK, frameworkCache.get(5*time.Second, frameworkStatus))
	})
	sensing := append(append([]gin.HandlerFunc{}, middlewares...), func(c *gin.Context) {
		c.JSON(http.StatusOK, sensingGnbs(c.Request.Context()))
	})
	engine.GET("/api/core/status", core...)
	engine.GET("/api/framework/status", fw...)
	engine.GET("/api/sensing/gnbs", sensing...)
	rounds := append(append([]gin.HandlerFunc{}, middlewares...), func(c *gin.Context) {
		c.JSON(http.StatusOK, sensingGet(c.Request.Context(), "/rounds", "rounds"))
	})
	engine.GET("/api/sensing/rounds", rounds...)
}

// sensingGnbs: the gNBs sensing for the SenF and the areas they cover, from the SenF's own GET /gnbs (beside its
// /metrics) — the Sensing page's defaults (operator 2026-11-28: "where does this data come from? a default").
func sensingGnbs(ctx context.Context) gin.H { return sensingGet(ctx, "/gnbs", "gnbs") }

// sensingGet: one of the SenF's read-only views beside its /metrics (/gnbs, /rounds: the echo points of its last
// measurement rounds, the Sensing page's Range-Doppler view), passed on as {ok, <key>: [...]}.
func sensingGet(ctx context.Context, path, key string) gin.H {
	ns := envOr("TOSSI_CORE_NAMESPACE", "tossi-core")
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, fmt.Sprintf("http://%s%s", net.JoinHostPort(nfHost("senf", ns), "9089"), path), nil)
	if err != nil {
		return gin.H{"ok": false, "why": err.Error(), key: []any{}}
	}
	resp, err := nfClient.Do(req)
	if err != nil {
		return gin.H{"ok": false, "why": "the SenF does not answer on its KPI port (9089)", key: []any{}}
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return gin.H{"ok": false, "why": fmt.Sprintf("the SenF answered %d: an older build without this view: Save on the Sensing page rolls the SenF to the release's build", resp.StatusCode), key: []any{}}
	}
	var out map[string]any
	if json.NewDecoder(io.LimitReader(resp.Body, 4<<20)).Decode(&out) != nil {
		return gin.H{"ok": false, "why": "the SenF's answer is not JSON", key: []any{}}
	}
	list, _ := out[key].([]any)
	if list == nil {
		list = []any{}
	}
	return gin.H{"ok": true, key: list}
}
