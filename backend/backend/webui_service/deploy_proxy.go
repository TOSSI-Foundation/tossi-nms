// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

package webui_service

import (
	"bytes"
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

// AddDeployProxy forwards /api/deploy/* to the TOSSI deploy agent's API set in
// TOSSI_DEPLOY_URL (for example http://127.0.0.1:8095), adding its token
// (TOSSI_DEPLOY_TOKEN) server side. The caller's NMS token is not passed on.
//
// Any signed-in user may read the questions, the status and where TossiCore
// can go (targets), and ask for a check (it changes nothing). Starting a deploy and removing one are for
// admins only (`admin`, the NMS admin check).
var agentAction = regexp.MustCompile(`^/agents/[a-z0-9.-]+/(start|stop|restart)$`)

// an earlier plan job by its id (the Deploy page's earlier deploy windows, Q154): read-only
var planJob = regexp.MustCompile(`^/plan/jobs/[A-Za-z0-9_-]{1,40}$`)

func AddDeployProxy(engine *gin.Engine, admin func(func(*gin.Context)) func(*gin.Context), middlewares ...gin.HandlerFunc) {
	target := strings.TrimRight(os.Getenv("TOSSI_DEPLOY_URL"), "/")
	handlers := append([]gin.HandlerFunc{}, middlewares...)
	if target == "" {
		handlers = append(handlers, func(c *gin.Context) {
			c.JSON(http.StatusServiceUnavailable, gin.H{"ok": false, "why": "the deploy agent is not connected to this NMS"})
		})
		engine.Any("/api/deploy/*path", handlers...)
		return
	}
	upstream, err := url.Parse(target)
	if err != nil {
		logger.WebUILog.Errorw("TOSSI_DEPLOY_URL not valid", "url", target, "error", err)
		return
	}
	token := os.Getenv("TOSSI_DEPLOY_TOKEN")
	proxy := httputil.NewSingleHostReverseProxy(upstream)
	base := proxy.Director
	proxy.Director = func(r *http.Request) {
		base(r)
		r.Header.Del("Authorization")
		r.Header.Del("Cookie")
		if token != "" {
			r.Header.Set("Authorization", "Bearer "+token)
		}
		r.Host = upstream.Host
	}
	logger.WebUILog.Infow("TOSSI deploy agent API", "url", target)

	forward := func(c *gin.Context) {
		if c.Request.Method == http.MethodPost {
			body, err := io.ReadAll(io.LimitReader(c.Request.Body, 4<<20))
			if err != nil {
				c.JSON(http.StatusBadRequest, gin.H{"ok": false, "why": "the request could not be read"})
				return
			}
			c.Request.Body = io.NopCloser(bytes.NewReader(body))
			c.Request.ContentLength = int64(len(body))
			c.Request.Header.Set("Content-Type", "application/json")
		}
		proxy.ServeHTTP(c.Writer, c.Request)
	}
	adminForward := forward
	if admin != nil {
		adminForward = admin(forward)
	}
	handlers = append(handlers, func(c *gin.Context) {
		path, method := c.Param("path"), c.Request.Method
		switch {
		case method == http.MethodGet && (path == "/questions" || path == "/status" || path == "/targets" || path == "/workloads" || path == "/links" || path == "/links/prepare" || path == "/agents" || path == "/agents/install" || path == "/platform" || path == "/aif" || path == "/aif/logs" || path == "/aif/alarms" || path == "/senf" || path == "/senf/test" || path == "/mcx" || path == "/plan" || path == "/jobs" || planJob.MatchString(path)):
			forward(c)
		// a whole-network plan (the network builder, Q104): checking it changes nothing, starting it is an admin's
		case method == http.MethodPost && (path == "/check" || path == "/plan/check"):
			forward(c)
		// a RAN stack set up for a TossiCore before its deploy (ranlink prepare): an admin's, like connecting them
		// Kubernetes on a server TossiRAN deploys on that has none (the RAN deploy installs it first): it changes the server
		// an agent or TOSSI service started / stopped / restarted (agent_control): an admin's
		case method == http.MethodPost && (agentAction.MatchString(path) || path == "/change" || path == "/senf" || path == "/senf/test" || path == "/mcx" || path == "/mcx/users" || path == "/mcx/groups"):
			adminForward(c)
		case method == http.MethodPost && (path == "/apply" || path == "/destroy" || path == "/links/connect" || path == "/links/cancel" || path == "/links/prepare" || path == "/kubernetes" || path == "/plan" || path == "/plan/destroy" || path == "/plan/cancel" || path == "/cancel" || path == "/agents/install"):
			adminForward(c)
		// the platform parts the NMS governs (TOSSI Agents, metrics, the host deploy agents): one installed or redeployed
		// alone by the deploy agent (operator 2026-12-07: "the NMS controls the agents and redeploys them when down")
		case method == http.MethodPost && path == "/platform/step":
			adminForward(c)
		default:
			c.JSON(http.StatusNotFound, gin.H{"ok": false, "why": "no such deploy endpoint"})
		}
	})
	engine.Any("/api/deploy/*path", handlers...)
}
