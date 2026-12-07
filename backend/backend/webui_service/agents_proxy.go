// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

package webui_service

import (
	"bytes"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/TOSSI-Foundation/tossi-nms/backend/logger"
	"github.com/gin-gonic/gin"
)

// AddAgentsProxy forwards /api/agents/* to the TOSSI Agents master API set in
// TOSSI_AGENTS_URL (for example http://127.0.0.1:30890). Reads (GET) are
// forwarded for every signed-in user. The caller's NMS token is not passed on
// to the agents: the agents' operator token (TOSSI_AGENTS_TOKEN) is added here,
// server side, for the servers and fleet listings and for the admin writes.
//
// The writes (adminWrites) are allowed for admins only (`admin`, the NMS admin
// check) and only with TOSSI_AGENTS_TOKEN: servers (add one, connect it with its
// SSH password used once by the agents to install their key, remove it, scan the
// LAN, look again, choose the stacks they watch), the AI models, intents, and
// changes approved or rejected. The deploy agent has its own proxy (deploy_proxy.go).
var serverOpsAllowed = map[string]bool{
	"add": true, "connect": true, "remove": true, "scan": true, "rediscover": true, "stacks": true,
}

// adminWrites is every action an NMS admin sends to the agents, each with the agents' operator token: the path and
// the ops its body may carry (nil: any body). Servers (above); the AI models the agents use (tested from the agents'
// network, then kept and applied); TossiKB, the agents' knowledge base (tested and kept the same way); an intent (a question or a change, its reading confirmed or cancelled); a change
// approved (execute) or rejected; the RAN layers agent's kill switch and autonomy level.
var adminWrites = map[string]map[string]bool{
	"/api/v1/agents/servers": serverOpsAllowed,
	"/api/v1/agents/models":  {"test": true, "save": true},
	"/api/v1/agents/kb":      {"test": true, "save": true},
	"/api/v1/agents/intent":  nil,
	"/api/v1/agents/execute": nil,
	"/api/v1/agents/reject":  nil,
	"/api/v1/agents/report":  nil, // the operator tells one agent a problem (it investigates)
	// the RAN layers agent's brakes: its kill switch and its autonomy level (observe, recommend, act)
	"/api/v1/agents/ran-layers": {"kill": true, "autonomy": true},
}

// a change's decision through the Change Engine: POST /api/v1/agents/change-records/<id>/<op>
var changeDecision = regexp.MustCompile(`^/api/v1/agents/change-records/[A-Za-z0-9._:-]+/(approve|execute|answer|cancel|resume)$`)

// operatorReads are the read-only views that name servers (the fleet, and the master as MDO and MAO): like the
// servers listing they need the agents' operator token, which this NMS adds for any signed-in user
var operatorReads = map[string]bool{"/api/v1/agents/fleet": true, "/api/v1/agents/mdo": true, "/api/v1/agents/shared": true, "/api/v1/agents/mao": true}

// isAdminWrite says whether a path is one the NMS sends for an admin, and the ops its body may carry (nil: any body)
func isAdminWrite(path string) (map[string]bool, bool) {
	if ops, ok := adminWrites[path]; ok {
		return ops, true
	}
	return nil, changeDecision.MatchString(path)
}

// lastKnown keeps the last good answer of each read of the agents, served when they do not answer, marked
// "_last_known" with when it was read (operator 2026-12-05: "these pages should work without the agents too"; live four:
// the agents' images took 20 min to download and every page that reads them said 502 meanwhile). In memory, at most
// lastKnownMax reads of at most 1 MB each: what a page shows, never a write.
const lastKnownMax = 300

type lastKnownCache struct {
	mu sync.Mutex
	m  map[string]lastKnownEntry
}

type lastKnownEntry struct {
	body []byte
	at   time.Time
}

func (c *lastKnownCache) put(key string, body []byte) {
	if len(body) > 1<<20 {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if _, have := c.m[key]; !have && len(c.m) >= lastKnownMax {
		return
	}
	c.m[key] = lastKnownEntry{body: body, at: time.Now()}
}

func (c *lastKnownCache) get(key string) (lastKnownEntry, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	e, ok := c.m[key]
	return e, ok
}

// markLastKnown adds "_last_known": <when> to a JSON object (any other answer is given as it is)
func markLastKnown(body []byte, at time.Time) []byte {
	var obj map[string]any
	if json.Unmarshal(body, &obj) != nil || obj == nil {
		return body
	}
	obj["_last_known"] = at.UTC().Format(time.RFC3339)
	out, err := json.Marshal(obj)
	if err != nil {
		return body
	}
	return out
}

// agentsBreaker: after the agents fail to answer, reads are answered at once (last known, else 502) for breakerOpen,
// with one read every breakerProbe let through to see whether they are back (operator 2026-12-06: page changes lagged
// and needed 2-3 clicks: reads waiting up to 12 s on silent agents held the browser's 6 connections to the NMS, and the
// click's page load queued behind them)
const (
	breakerOpen  = 30 * time.Second
	breakerProbe = 10 * time.Second
)

type agentsBreaker struct {
	mu        sync.Mutex
	failedAt  time.Time
	probingAt time.Time
}

// pass: whether this read may go to the agents now
func (b *agentsBreaker) pass() bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.failedAt.IsZero() || time.Since(b.failedAt) > breakerOpen {
		return true
	}
	if time.Since(b.probingAt) > breakerProbe {
		b.probingAt = time.Now() // one read through, to see whether they answer again
		return true
	}
	return false
}

func (b *agentsBreaker) failed() { b.mu.Lock(); b.failedAt = time.Now(); b.mu.Unlock() }
func (b *agentsBreaker) ok()     { b.mu.Lock(); b.failedAt = time.Time{}; b.mu.Unlock() }

func AddAgentsProxy(engine *gin.Engine, admin func(func(*gin.Context)) func(*gin.Context), middlewares ...gin.HandlerFunc) {
	target := strings.TrimRight(os.Getenv("TOSSI_AGENTS_URL"), "/")
	handlers := append([]gin.HandlerFunc{}, middlewares...)
	if target == "" {
		handlers = append(handlers, func(c *gin.Context) {
			c.JSON(http.StatusServiceUnavailable, gin.H{"error": "TOSSI Agents are not connected to this NMS"})
		})
		engine.Any("/api/agents/*path", handlers...)
		return
	}
	upstream, err := url.Parse(target)
	if err != nil {
		logger.WebUILog.Errorw("TOSSI_AGENTS_URL not valid", "url", target, "error", err)
		return
	}
	operatorToken := os.Getenv("TOSSI_AGENTS_TOKEN")
	proxy := httputil.NewSingleHostReverseProxy(upstream)
	base := proxy.Director
	proxy.Director = func(r *http.Request) {
		base(r)
		r.URL.Path = strings.TrimPrefix(r.URL.Path, "/api/agents")
		if r.URL.Path == "" {
			r.URL.Path = "/"
		}
		r.Header.Del("Authorization")
		r.Header.Del("Cookie")
		if _, write := isAdminWrite(r.URL.Path); operatorToken != "" && (write || operatorReads[r.URL.Path]) {
			r.Header.Set("Authorization", "Bearer "+operatorToken)
		}
		r.Host = upstream.Host
	}
	proxy.FlushInterval = -1
	// the agents not answering in 12 s is an answer here (the page waits 15 s): the last known one, else 502
	proxy.Transport = &http.Transport{
		Proxy:                 http.ProxyFromEnvironment,
		DialContext:           (&net.Dialer{Timeout: 5 * time.Second, KeepAlive: 30 * time.Second}).DialContext,
		ResponseHeaderTimeout: 12 * time.Second,
		IdleConnTimeout:       90 * time.Second,
		MaxIdleConnsPerHost:   16,
	}
	cache := &lastKnownCache{m: map[string]lastKnownEntry{}}
	keyOf := func(r *http.Request) string { return r.URL.Path + "?" + r.URL.RawQuery }
	breaker := &agentsBreaker{}
	proxy.ModifyResponse = func(res *http.Response) error {
		breaker.ok()
		if res.Request.Method != http.MethodGet || res.StatusCode != http.StatusOK ||
			!strings.HasPrefix(res.Header.Get("Content-Type"), "application/json") {
			return nil
		}
		body, err := io.ReadAll(res.Body)
		res.Body.Close()
		if err != nil {
			return err
		}
		res.Body = io.NopCloser(bytes.NewReader(body))
		cache.put(keyOf(res.Request), body)
		return nil
	}
	// a read answered without the agents: their last answer, else 502
	lastKnownOr502 := func(w http.ResponseWriter, r *http.Request) {
		if e, ok := cache.get(keyOf(r)); ok {
			w.Header().Set("Content-Type", "application/json")
			w.Header().Set("X-Tossi-Last-Known", e.at.UTC().Format(time.RFC3339))
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write(markLastKnown(e.body, e.at))
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusBadGateway)
		_ = json.NewEncoder(w).Encode(gin.H{"error": "TOSSI Agents are not answering"})
	}
	proxy.ErrorHandler = func(w http.ResponseWriter, r *http.Request, err error) {
		breaker.failed()
		if r.Method == http.MethodGet {
			if e, ok := cache.get(keyOf(r)); ok {
				w.Header().Set("Content-Type", "application/json")
				w.Header().Set("X-Tossi-Last-Known", e.at.UTC().Format(time.RFC3339))
				w.WriteHeader(http.StatusOK)
				_, _ = w.Write(markLastKnown(e.body, e.at))
				return
			}
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusBadGateway)
		_ = json.NewEncoder(w).Encode(gin.H{"error": "TOSSI Agents are not answering"})
	}
	logger.WebUILog.Infow("TossiANAF agents API", "url", target)
	adminWrite := func(c *gin.Context) {
		if operatorToken == "" {
			c.JSON(http.StatusServiceUnavailable, gin.H{"error": "this NMS has no TOSSI Agents operator token"})
			return
		}
		ops, _ := isAdminWrite(c.Param("path"))
		body, err := io.ReadAll(io.LimitReader(c.Request.Body, 1<<20))
		var req struct {
			Op string `json:"op"`
		}
		if err != nil || json.Unmarshal(body, &req) != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "a JSON body is needed"})
			return
		}
		if ops != nil && !ops[req.Op] {
			c.JSON(http.StatusForbidden, gin.H{"error": "not an operation the NMS sends: " + req.Op})
			return
		}
		c.Request.Body = io.NopCloser(bytes.NewReader(body))
		c.Request.ContentLength = int64(len(body))
		c.Request.Header.Set("Content-Type", "application/json")
		proxy.ServeHTTP(c.Writer, c.Request)
	}
	if admin != nil {
		adminWrite = admin(adminWrite)
	}
	// one catch-all route: gin cannot hold a fixed route next to /*path
	handlers = append(handlers, func(c *gin.Context) {
		if _, write := isAdminWrite(c.Param("path")); write && c.Request.Method == http.MethodPost {
			adminWrite(c)
			return
		}
		if c.Request.Method != http.MethodGet {
			c.JSON(http.StatusMethodNotAllowed, gin.H{"error": "not an action the NMS sends to TOSSI Agents"})
			return
		}
		if !breaker.pass() {
			c.Request.URL.Path = strings.TrimPrefix(c.Request.URL.Path, "/api/agents")
			lastKnownOr502(c.Writer, c.Request)
			return
		}
		proxy.ServeHTTP(c.Writer, c.Request)
	})
	engine.Any("/api/agents/*path", handlers...)
}
