// SPDX-FileCopyrightText: 2026 coRAN LABS Private Limited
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

// an incident id the ops agent made: letters and digits, never a path
var smoOpsIncident = regexp.MustCompile(`^/incidents/\w+$`)
var smoOpsIncidentAct = regexp.MustCompile(`^/incidents/\w+/(approve|hold|reopen|answer|revert)$`)

// AddSmoOpsProxy forwards /api/smo-ops/* to the TOSSI SMO ops agent (smo-ops-agent/: it watches the SMO after it is deployed,
// and fixes it) whose address is TOSSI_SMO_OPS_URL (for example http://10.0.0.5:8101), adding its token
// (TOSSI_SMO_OPS_TOKEN) server side. The caller's NMS token and cookie are not passed on, and only the routes the agent has
// are forwarded.
//
// Any signed-in user may read what the agent sees (status, notifications, incidents, activity, learned fixes, its autonomy
// and its model connection: the key is never returned). Everything that changes something is for admins only: applying
// or holding a fix, answering a question, the autonomy level and the kill switch, the model connection, a scan now.
// Without TOSSI_SMO_OPS_URL every call answers 503 in plain words, so the page says what is missing instead of failing.
func AddSmoOpsProxy(engine *gin.Engine, admin func(func(*gin.Context)) func(*gin.Context), middlewares ...gin.HandlerFunc) {
	target := strings.TrimRight(os.Getenv("TOSSI_SMO_OPS_URL"), "/")
	handlers := append([]gin.HandlerFunc{}, middlewares...)
	if target == "" {
		handlers = append(handlers, func(c *gin.Context) {
			c.JSON(http.StatusServiceUnavailable, gin.H{"detail": "the TOSSI SMO ops agent is not connected to this NMS (TOSSI_SMO_OPS_URL)"})
		})
		engine.Any("/api/smo-ops/*path", handlers...)
		return
	}
	upstream, err := url.Parse(target)
	if err != nil || upstream.Scheme == "" || upstream.Host == "" {
		logger.WebUILog.Errorw("TOSSI_SMO_OPS_URL not valid", "url", target, "error", err)
		return
	}
	token := os.Getenv("TOSSI_SMO_OPS_TOKEN")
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
	proxy.FlushInterval = -1
	logger.WebUILog.Infow("TOSSI SMO ops agent API", "url", target)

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
		case method == http.MethodGet && (path == "/status" || path == "/notifications" || path == "/incidents" || path == "/activity" ||
			path == "/learned" || path == "/governance" || path == "/llm" || smoOpsIncident.MatchString(path)):
			forward(c)
		case method == http.MethodPost && (path == "/governance" || path == "/llm" || path == "/llm/test" || path == "/llm/clear" || path == "/scan" ||
			smoOpsIncidentAct.MatchString(path)):
			adminForward(c)
		default:
			c.JSON(http.StatusNotFound, gin.H{"detail": "no such SMO ops endpoint"})
		}
	})
	engine.Any("/api/smo-ops/*path", handlers...)
}
