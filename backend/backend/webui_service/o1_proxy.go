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

// o1BodyMax is the biggest request body the NMS passes on (the agent refuses more than 1 MB too).
const o1BodyMax = smoBodyMax

// the agent's own name rule for a RAN (o1-agent api.py NAME): never a path, never a dot
var (
	o1Status = regexp.MustCompile(`^/rans/[a-z][a-z0-9-]{1,30}/status$`)
	o1Check  = regexp.MustCompile(`^/rans/[a-z][a-z0-9-]{1,30}/check$`)
	o1Ran    = regexp.MustCompile(`^/rans/[a-z][a-z0-9-]{1,30}$`)
	o1Bundle = regexp.MustCompile(`^/rans/[a-z][a-z0-9-]{1,30}/bundle$`)
	o1Act    = regexp.MustCompile(`^/rans/[a-z][a-z0-9-]{1,30}/(deploy|verify|pm|stop)$`)
)

// AddO1Proxy forwards /api/o1/* to the TOSSI O1 integration agent (o1-agent/, which runs next to the SMO and connects each RAN to it
// over O1) whose address is TOSSI_O1_URL (for example http://10.0.0.5:8098), adding its token (TOSSI_O1_TOKEN) server side. The
// caller's NMS token and cookie are not passed on, and only the routes the agent has are forwarded.
//
// Any signed-in user may read what is connected (the images and what a RAN needs, the RANs and their phase, a RAN's checks along the
// data path, the jobs and their logs) and ask for a check (it changes nothing). Everything else is for admins only (`admin`, the NMS
// admin check): adding, changing or removing a RAN (the body of an add carries the RAN cluster's kubeconfig), deploying, stopping,
// setting the PM consumer, cancelling a job, the support bundle (it holds the pods' logs and events) and the verify: its deep look writes
// a slice policy value to the live gNB through SDNC and puts it back, so it is a change.
// Without TOSSI_O1_URL every call answers 503 in plain words, so the pages say what is missing instead of failing.
func AddO1Proxy(engine *gin.Engine, admin func(func(*gin.Context)) func(*gin.Context), middlewares ...gin.HandlerFunc) {
	target := strings.TrimRight(os.Getenv("TOSSI_O1_URL"), "/")
	handlers := append([]gin.HandlerFunc{}, middlewares...)
	if target == "" {
		handlers = append(handlers, func(c *gin.Context) {
			c.JSON(http.StatusServiceUnavailable, gin.H{"detail": "the TOSSI O1 integration agent is not connected to this NMS (TOSSI_O1_URL)"})
		})
		engine.Any("/api/o1/*path", handlers...)
		return
	}
	upstream, err := url.Parse(target)
	if err != nil || upstream.Scheme == "" || upstream.Host == "" {
		logger.WebUILog.Errorw("TOSSI_O1_URL not valid", "url", target, "error", err)
		return
	}
	token := os.Getenv("TOSSI_O1_TOKEN")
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
	logger.WebUILog.Infow("TOSSI O1 integration agent API", "url", target)

	forward := func(c *gin.Context) {
		if c.Request.Method == http.MethodPost || c.Request.Method == http.MethodPut {
			body, err := io.ReadAll(io.LimitReader(c.Request.Body, o1BodyMax+1))
			if err != nil {
				c.JSON(http.StatusBadRequest, gin.H{"detail": "the request could not be read"})
				return
			}
			if len(body) > o1BodyMax {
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
		// /discover: the gNBs the RAN deploy agent sees, as ready "add a RAN" forms (it changes nothing; no kubeconfig in it)
		case method == http.MethodGet && (path == "/config" || path == "/rans" || path == "/discover" || path == "/jobs" || smoJob.MatchString(path) || o1Status.MatchString(path)):
			forward(c)
		case method == http.MethodPost && o1Check.MatchString(path):
			forward(c)
		case method == http.MethodPost && (path == "/rans" || o1Act.MatchString(path) || smoJobCancel.MatchString(path)),
			method == http.MethodPut && o1Ran.MatchString(path),
			method == http.MethodDelete && o1Ran.MatchString(path),
			method == http.MethodGet && o1Bundle.MatchString(path):
			adminForward(c)
		default:
			c.JSON(http.StatusNotFound, gin.H{"detail": "no such O1 endpoint"})
		}
	})
	engine.Any("/api/o1/*path", handlers...)
}
