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

// an xApp installed, removed or forgotten (admins only)
var xappAction = regexp.MustCompile(`^/xapps/[a-z0-9-]+/(install|remove|forget)$`)

// an xApp pod's log: read by admins only (a log can carry tokens and subscriber data)
var xappLogs = regexp.MustCompile(`^/xapps/[a-z0-9-]+/logs$`)

// an xApp's settings (`controls`): read by anyone, changed by admins
var xappConfig = regexp.MustCompile(`^/xapps/[a-z0-9-]+/config$`)

// AddXappProxy forwards /api/xapp/* to the TOSSI xApp deploy agent (ric-agent/, `python -m ric_agent xapps`, service
// tossi-xapp-deploy) whose address is TOSSI_XAPP_URL (for example http://10.0.0.5:8104), adding its token
// (TOSSI_XAPP_TOKEN) server side. The caller's NMS token and cookie are not passed on, and only the agent's routes are
// forwarded (operator 2026-11-29: "a deploy agent for xApps too").
//
// Any signed-in user reads (status, the RICs, the xApps, an xApp's settings, the jobs); an xApp's pod log is read by admins
// only. Onboarding a descriptor,
// choosing the RIC, installing, removing, forgetting, changing settings and cancelling a job are for admins only.
// Without TOSSI_XAPP_URL every call answers 503 in plain words.
func AddXappProxy(engine *gin.Engine, admin func(func(*gin.Context)) func(*gin.Context), middlewares ...gin.HandlerFunc) {
	target := strings.TrimRight(os.Getenv("TOSSI_XAPP_URL"), "/")
	handlers := append([]gin.HandlerFunc{}, middlewares...)
	if target == "" {
		handlers = append(handlers, func(c *gin.Context) {
			c.JSON(http.StatusServiceUnavailable, gin.H{"detail": "the TOSSI xApp deploy agent is not connected to this NMS (TOSSI_XAPP_URL)"})
		})
		engine.Any("/api/xapp/*path", handlers...)
		return
	}
	upstream, err := url.Parse(target)
	if err != nil || upstream.Scheme == "" || upstream.Host == "" {
		logger.WebUILog.Errorw("TOSSI_XAPP_URL not valid", "url", target, "error", err)
		return
	}
	token := os.Getenv("TOSSI_XAPP_TOKEN")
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
	proxy.FlushInterval = -1 // a job's log is read again and again while it runs
	logger.WebUILog.Infow("TOSSI xApp deploy agent API", "url", target)

	forward := func(c *gin.Context) {
		if c.Request.Method == http.MethodPost {
			body, err := io.ReadAll(io.LimitReader(c.Request.Body, ricBodyMax+1))
			if err != nil {
				c.JSON(http.StatusBadRequest, gin.H{"detail": "the request could not be read"})
				return
			}
			if len(body) > ricBodyMax {
				c.JSON(http.StatusRequestEntityTooLarge, gin.H{"detail": "the request is too big"})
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
		case method == http.MethodGet && (path == "/status" || path == "/targets" || path == "/xapps" || path == "/jobs" ||
			xappConfig.MatchString(path) || smoJob.MatchString(path)):
			forward(c)
		case method == http.MethodGet && xappLogs.MatchString(path):
			adminForward(c)
		case method == http.MethodPost && (path == "/onboard" || path == "/targets" || xappAction.MatchString(path) ||
			xappConfig.MatchString(path) || smoJobCancel.MatchString(path)):
			adminForward(c)
		default:
			c.JSON(http.StatusNotFound, gin.H{"detail": "no such xApp endpoint"})
		}
	})
	engine.Any("/api/xapp/*path", handlers...)
}
