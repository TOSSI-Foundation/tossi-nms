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
	"strings"

	"github.com/TOSSI-Foundation/tossi-nms/backend/logger"
	"github.com/gin-gonic/gin"
)

// AddSwitchProxy forwards /api/switch to the TOSSI switch (deps/switch, Q137: every agent and TOSSI service on and off,
// not an agent itself) at TOSSI_SWITCH_URL, adding its token (TOSSI_SWITCH_TOKEN) server side. The caller's NMS token
// and cookie are not passed on. Any signed-in user reads the list (GET); turning something on or off (POST) is for
// admins only. Without TOSSI_SWITCH_URL every call answers 503 in plain words.
func AddSwitchProxy(engine *gin.Engine, admin func(func(*gin.Context)) func(*gin.Context), middlewares ...gin.HandlerFunc) {
	target := strings.TrimRight(os.Getenv("TOSSI_SWITCH_URL"), "/")
	handlers := append([]gin.HandlerFunc{}, middlewares...)
	if target == "" {
		handlers = append(handlers, func(c *gin.Context) {
			c.JSON(http.StatusServiceUnavailable, gin.H{"ok": false, "why": "the TOSSI switch is not connected to this NMS (TOSSI_SWITCH_URL)"})
		})
		engine.Any("/api/switch", handlers...)
		return
	}
	upstream, err := url.Parse(target)
	if err != nil || upstream.Scheme == "" || upstream.Host == "" {
		logger.WebUILog.Errorw("TOSSI_SWITCH_URL not valid", "url", target, "error", err)
		return
	}
	token := os.Getenv("TOSSI_SWITCH_TOKEN")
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
	proxy.ErrorHandler = func(w http.ResponseWriter, _ *http.Request, _ error) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusBadGateway)
		_, _ = w.Write([]byte(`{"ok":false,"why":"the TOSSI switch does not answer on this server (systemctl status tossi-switch.socket)"}`))
	}
	logger.WebUILog.Infow("TOSSI switch API", "url", target)

	forward := func(c *gin.Context) {
		if c.Request.Method == http.MethodPost {
			body, err := io.ReadAll(io.LimitReader(c.Request.Body, 4097))
			if err != nil || len(body) > 4096 {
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
		switch c.Request.Method {
		case http.MethodGet:
			forward(c)
		case http.MethodPost:
			adminForward(c)
		default:
			c.JSON(http.StatusNotFound, gin.H{"ok": false, "why": "no such switch endpoint"})
		}
	})
	engine.Any("/api/switch", handlers...)
}
