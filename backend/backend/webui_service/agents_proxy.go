// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

package webui_service

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"regexp"
	"strings"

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
// approved (execute) or rejected.
var adminWrites = map[string]map[string]bool{
	"/api/v1/agents/servers": serverOpsAllowed,
	"/api/v1/agents/models":  {"test": true, "save": true},
	"/api/v1/agents/kb":      {"test": true, "save": true},
	"/api/v1/agents/intent":  nil,
	"/api/v1/agents/execute": nil,
	"/api/v1/agents/reject":  nil,
	"/api/v1/agents/report":  nil, // the operator tells one agent a problem (it investigates)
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
		proxy.ServeHTTP(c.Writer, c.Request)
	})
	engine.Any("/api/agents/*path", handlers...)
}
