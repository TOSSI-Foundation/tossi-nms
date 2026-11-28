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

// ricBodyMax is the biggest request body the NMS passes on (the agent refuses more than 1 MB too).
const ricBodyMax = smoBodyMax

// AddRicProxy forwards /api/ric/* to the TOSSI Near-RT RIC deploy agent (ric-agent/, the O-RAN SC Near-RT RIC, M release) whose
// address is TOSSI_RIC_URL (for example http://10.0.0.5:8102), adding its token (TOSSI_RIC_TOKEN) server side. The caller's NMS
// token and cookie are not passed on, and only the routes the agent has are forwarded.
//
// Any signed-in user may read what is deployed (the release it offers, the servers it can go on and what each one is, the status,
// the registration the SMO reads, the jobs) and ask for a check (it changes nothing). Choosing the server, deploying, reinstalling,
// keeping a RIC that is up with problems, stopping it and cancelling a job are for admins only (`admin`, the NMS admin check).
// Without TOSSI_RIC_URL every call answers 503 in plain words, so the pages say what is missing instead of failing.
//
// The job ids use the same pattern as the SMO's (smoJob, smoJobCancel): letters, digits, dash and underscore, never a path.
// an xApp of the RIC agent's catalog installed or removed (admins only)
var ricXapp = regexp.MustCompile(`^/xapps/[\w-]+/(install|remove)$`)

// an xApp's settings (`controls`): read by anyone, changed by admins; an A1 policy set or deleted (admins only)
var ricXappConfig = regexp.MustCompile(`^/xapps/[\w-]+/config$`)
var ricA1Policy = regexp.MustCompile(`^/a1/policies/\d+/[\w.-]+(/delete)?$`)

func AddRicProxy(engine *gin.Engine, admin func(func(*gin.Context)) func(*gin.Context), middlewares ...gin.HandlerFunc) {
	target := strings.TrimRight(os.Getenv("TOSSI_RIC_URL"), "/")
	handlers := append([]gin.HandlerFunc{}, middlewares...)
	if target == "" {
		handlers = append(handlers, func(c *gin.Context) {
			c.JSON(http.StatusServiceUnavailable, gin.H{"detail": "the TOSSI Near-RT RIC deploy agent is not connected to this NMS (TOSSI_RIC_URL)"})
		})
		engine.Any("/api/ric/*path", handlers...)
		return
	}
	upstream, err := url.Parse(target)
	if err != nil || upstream.Scheme == "" || upstream.Host == "" {
		logger.WebUILog.Errorw("TOSSI_RIC_URL not valid", "url", target, "error", err)
		return
	}
	token := os.Getenv("TOSSI_RIC_TOKEN")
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
	logger.WebUILog.Infow("TOSSI Near-RT RIC deploy agent API", "url", target)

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
		case method == http.MethodGet && (path == "/flavours" || path == "/targets" || path == "/servers" || path == "/status" || path == "/registration" || path == "/e2/nodes" || path == "/xapps" || path == "/jobs" || path == "/a1/policies" || ricXappConfig.MatchString(path) || smoJob.MatchString(path)):
			forward(c)
		case method == http.MethodPost && path == "/check":
			forward(c)
		case method == http.MethodPost && (path == "/deploy" || path == "/reinstall" || path == "/accept" || path == "/stop" || path == "/targets" || smoJobCancel.MatchString(path) || ricXapp.MatchString(path) || ricXappConfig.MatchString(path) || ricA1Policy.MatchString(path)):
			adminForward(c)
		default:
			c.JSON(http.StatusNotFound, gin.H{"detail": "no such RIC endpoint"})
		}
	})
	engine.Any("/api/ric/*path", handlers...)
}
