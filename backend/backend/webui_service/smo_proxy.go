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

// smoBodyMax is the biggest request body the NMS passes on (the agent refuses more than 1 MB too).
const smoBodyMax = 1 << 20

// smoJob is an id the agent made for a job: letters, digits, dash and underscore, never a path.
var smoJob = regexp.MustCompile(`^/jobs/[\w-]+$`)
var smoJobCancel = regexp.MustCompile(`^/jobs/[\w-]+/cancel$`)

// AddSmoProxy forwards /api/smo/* to the TOSSI SMO deploy agent (smo-agent/, the O-RAN SC SMO) whose address is
// TOSSI_SMO_URL (for example http://10.0.0.5:8097), adding its token (TOSSI_SMO_TOKEN) server side. The caller's NMS token
// and cookie are not passed on, and only the routes the agent has are forwarded.
//
// Any signed-in user may read what is deployed (flavours, components, targets, servers, status, jobs) and ask for a check (it
// changes nothing). Choosing the server, deploying, reinstalling, keeping an SMO that is up with problems, stopping it and
// cancelling a job are for admins only (`admin`, the NMS admin check). Without TOSSI_SMO_URL every call answers 503 in plain
// words, so the pages say what is missing instead of failing.
func AddSmoProxy(engine *gin.Engine, admin func(func(*gin.Context)) func(*gin.Context), middlewares ...gin.HandlerFunc) {
	target := strings.TrimRight(os.Getenv("TOSSI_SMO_URL"), "/")
	handlers := append([]gin.HandlerFunc{}, middlewares...)
	if target == "" {
		handlers = append(handlers, func(c *gin.Context) {
			c.JSON(http.StatusServiceUnavailable, gin.H{"detail": "the TOSSI SMO deploy agent is not connected to this NMS (TOSSI_SMO_URL)"})
		})
		engine.Any("/api/smo/*path", handlers...)
		return
	}
	upstream, err := url.Parse(target)
	if err != nil || upstream.Scheme == "" || upstream.Host == "" {
		logger.WebUILog.Errorw("TOSSI_SMO_URL not valid", "url", target, "error", err)
		return
	}
	token := os.Getenv("TOSSI_SMO_TOKEN")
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
	// a job's log is read again and again while it runs: never held back
	proxy.FlushInterval = -1
	logger.WebUILog.Infow("TOSSI SMO deploy agent API", "url", target)

	forward := func(c *gin.Context) {
		if c.Request.Method == http.MethodPost {
			body, err := io.ReadAll(io.LimitReader(c.Request.Body, smoBodyMax+1))
			if err != nil {
				c.JSON(http.StatusBadRequest, gin.H{"detail": "the request could not be read"})
				return
			}
			if len(body) > smoBodyMax {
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
		case method == http.MethodGet && (path == "/flavours" || path == "/components" || path == "/targets" || path == "/servers" || path == "/status" || path == "/pms" || path == "/a1" || path == "/unms" || path == "/unms/issues" || path == "/unms/chartmuseum" || path == "/unms/logs" || path == "/jobs" || smoJob.MatchString(path)):
			forward(c)
		case method == http.MethodPost && path == "/check":
			forward(c)
		case method == http.MethodPost && (path == "/deploy" || path == "/reinstall" || path == "/accept" || path == "/stop" || path == "/targets" || path == "/pms/sync" || path == "/a1" || path == "/unms/deploy" || path == "/unms/destroy" || path == "/unms/redeploy" || path == "/unms/restart" || path == "/unms/password" || path == "/unms/fix" || path == "/unms/chartmuseum/install" || path == "/unms/chartmuseum/verify" || path == "/aif/restart" || path == "/aif/delegations" || path == "/aif/destroy" || smoJobCancel.MatchString(path)):
			adminForward(c)
		default:
			c.JSON(http.StatusNotFound, gin.H{"detail": "no such SMO endpoint"})
		}
	})
	engine.Any("/api/smo/*path", handlers...)
}
