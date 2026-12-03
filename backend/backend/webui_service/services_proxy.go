// SPDX-FileCopyrightText: 2026 coRAN LABS Private Limited
// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

package webui_service

import (
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"regexp"
	"strings"

	"github.com/TOSSI-Foundation/tossi-nms/backend/logger"
	"github.com/gin-gonic/gin"
)

var servicesAct = regexp.MustCompile(`^/[\w-]+/(start|stop|restart)$`)

func AddServicesProxy(engine *gin.Engine, admin func(func(*gin.Context)) func(*gin.Context), middlewares ...gin.HandlerFunc) {
	target := strings.TrimRight(os.Getenv("TOSSI_AGENT_CONTROL_URL"), "/")
	handlers := append([]gin.HandlerFunc{}, middlewares...)
	register := func(h ...gin.HandlerFunc) {
		engine.Any("/api/services", append(handlers, h...)...)
		engine.Any("/api/services/*path", append(handlers, h...)...)
	}
	if target == "" {
		register(func(c *gin.Context) {
			c.JSON(http.StatusServiceUnavailable, gin.H{"error": "agent control is not connected to this NMS (TOSSI_AGENT_CONTROL_URL)"})
		})
		return
	}
	upstream, err := url.Parse(target)
	if err != nil || upstream.Scheme == "" || upstream.Host == "" {
		logger.WebUILog.Errorw("TOSSI_AGENT_CONTROL_URL not valid", "url", target, "error", err)
		return
	}
	token := os.Getenv("TOSSI_AGENT_CONTROL_TOKEN")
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
	logger.WebUILog.Infow("TOSSI agent control API", "url", target)

	forward := func(c *gin.Context) { proxy.ServeHTTP(c.Writer, c.Request) }
	adminForward := forward
	if admin != nil {
		adminForward = admin(forward)
	}
	register(func(c *gin.Context) {
		path, method := strings.TrimRight(c.Param("path"), "/"), c.Request.Method
		switch {
		case method == http.MethodGet && path == "":
			c.Request.URL.Path = "/api/services"
			forward(c)
		case method == http.MethodPost && servicesAct.MatchString(path):
			adminForward(c)
		default:
			c.JSON(http.StatusNotFound, gin.H{"error": "not found"})
		}
	})
}
