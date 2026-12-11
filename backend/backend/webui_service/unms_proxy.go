// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

package webui_service

import (
	"bytes"
	"context"
	"io"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/TOSSI-Foundation/tossi-nms/backend/logger"
	"github.com/gin-gonic/gin"
)

// Where UNMS answers: TOSSI_UNMS_URL when it is set, else the address the SMO deploy agent reports for the UNMS it
// deployed (GET /api/smo/unms, its "url"), asked again at most every unmsAutoTTL. Nothing set TOSSI_UNMS_URL on a
// TOSSI install, so the UNMS console said "not connected" next to a running UNMS (live 12-11, four).
const unmsAutoTTL = 60 * time.Second

var unmsAuto struct {
	sync.Mutex
	at  time.Time
	url *url.URL
}

var unmsProxies sync.Map // upstream URL -> *httputil.ReverseProxy

func unmsFromSmoAgent(ctx context.Context) *url.URL {
	unmsAuto.Lock()
	defer unmsAuto.Unlock()
	if !unmsAuto.at.IsZero() && time.Since(unmsAuto.at) < unmsAutoTTL {
		return unmsAuto.url
	}
	unmsAuto.at, unmsAuto.url = time.Now(), nil
	v, err := getJSON(ctx, "TOSSI_SMO_URL", "TOSSI_SMO_TOKEN", "/api/smo/unms")
	if err != nil {
		return nil
	}
	m, _ := v.(map[string]any)
	installed, _ := m["installed"].(bool)
	raw, _ := m["url"].(string)
	if !installed || raw == "" {
		return nil
	}
	if u, err := url.Parse(strings.TrimRight(raw, "/")); err == nil && u.Scheme != "" && u.Host != "" {
		unmsAuto.url = u
	}
	return unmsAuto.url
}

func unmsProxyFor(upstream *url.URL) *httputil.ReverseProxy {
	if p, ok := unmsProxies.Load(upstream.String()); ok {
		return p.(*httputil.ReverseProxy)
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
	host := upstream.Host
	proxy.Director = func(r *http.Request) {
		base(r)
		r.Header.Del("Authorization")
		r.Header.Del("Cookie")
		r.Host = host
	}
	proxy.FlushInterval = -1
	logger.WebUILog.Infow("UNMS API", "url", upstream.String())
	p, _ := unmsProxies.LoadOrStore(upstream.String(), proxy)
	return p.(*httputil.ReverseProxy)
}

func AddUnmsProxy(engine *gin.Engine, middlewares ...gin.HandlerFunc) {
	target := strings.TrimRight(os.Getenv("TOSSI_UNMS_URL"), "/")
	var fixed *url.URL
	if target != "" {
		u, err := url.Parse(target)
		if err != nil || u.Scheme == "" || u.Host == "" {
			logger.WebUILog.Errorw("TOSSI_UNMS_URL not valid", "url", target, "error", err)
			return
		}
		fixed = u
	}
	handlers := append([]gin.HandlerFunc{}, middlewares...)
	handlers = append(handlers, func(c *gin.Context) {
		upstream := fixed
		if upstream == nil {
			upstream = unmsFromSmoAgent(c.Request.Context())
		}
		if upstream == nil {
			c.JSON(http.StatusServiceUnavailable, gin.H{"error": "UNMS is not connected to this NMS: TOSSI_UNMS_URL is not set " +
				"and the SMO deploy agent reports no deployed UNMS"})
			return
		}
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
		unmsProxyFor(upstream).ServeHTTP(c.Writer, c.Request)
	})
	engine.Any("/api/unms/*path", handlers...)
}
