// SPDX-FileCopyrightText: 2026 coRAN LABS Private Limited
// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

package webui_service

import (
	"bytes"
	"io"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"strings"
	"time"

	"github.com/TOSSI-Foundation/tossi-nms/backend/logger"
	"github.com/gin-gonic/gin"
)

func AddUnmsProxy(engine *gin.Engine, middlewares ...gin.HandlerFunc) {
	target := strings.TrimRight(os.Getenv("TOSSI_UNMS_URL"), "/")
	handlers := append([]gin.HandlerFunc{}, middlewares...)
	if target == "" {
		handlers = append(handlers, func(c *gin.Context) {
			c.JSON(http.StatusServiceUnavailable, gin.H{"error": "UNMS is not connected to this NMS (TOSSI_UNMS_URL)"})
		})
		engine.Any("/api/unms/*path", handlers...)
		return
	}
	upstream, err := url.Parse(target)
	if err != nil || upstream.Scheme == "" || upstream.Host == "" {
		logger.WebUILog.Errorw("TOSSI_UNMS_URL not valid", "url", target, "error", err)
		return
	}
	proxy := httputil.NewSingleHostReverseProxy(upstream)
	proxy.Transport = &http.Transport{
		Proxy:                 http.ProxyFromEnvironment,
		DialContext:           (&net.Dialer{Timeout: 10 * time.Second, KeepAlive: 30 * time.Second}).DialContext,
		TLSHandshakeTimeout:   10 * time.Second,
		ResponseHeaderTimeout: 10 * time.Minute,
		IdleConnTimeout:       90 * time.Second,
		MaxIdleConnsPerHost:   8,
	}
	base := proxy.Director
	proxy.Director = func(r *http.Request) {
		base(r)
		r.Header.Del("Authorization")
		r.Header.Del("Cookie")
		r.Host = upstream.Host
	}
	proxy.FlushInterval = -1
	logger.WebUILog.Infow("UNMS API", "url", target)

	handlers = append(handlers, func(c *gin.Context) {
		if c.Request.Method == http.MethodPost || c.Request.Method == http.MethodPut || c.Request.Method == http.MethodDelete {
			body, err := io.ReadAll(io.LimitReader(c.Request.Body, smoBodyMax+1))
			if err != nil {
				c.JSON(http.StatusBadRequest, gin.H{"error": "the request could not be read"})
				return
			}
			if len(body) > smoBodyMax {
				c.JSON(http.StatusRequestEntityTooLarge, gin.H{"error": "the request is too big"})
				return
			}
			c.Request.Body = io.NopCloser(bytes.NewReader(body))
			c.Request.ContentLength = int64(len(body))
		}
		raw := strings.TrimPrefix(c.Request.URL.EscapedPath(), "/api/unms")
		path, err := url.PathUnescape(raw)
		if err != nil || !strings.HasPrefix(path, "/") || strings.Contains(path, "..") {
			c.JSON(http.StatusNotFound, gin.H{"error": "no such UNMS endpoint"})
			return
		}
		c.Request.URL.Path = "/api" + path
		c.Request.URL.RawPath = "/api" + raw
		proxy.ServeHTTP(c.Writer, c.Request)
	})
	engine.Any("/api/unms/*path", handlers...)
}
