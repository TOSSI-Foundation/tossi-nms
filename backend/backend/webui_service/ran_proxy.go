// SPDX-FileCopyrightText: 2026 coRAN LABS Private Limited
// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

package webui_service

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/TOSSI-Foundation/tossi-nms/backend/logger"
	"github.com/gin-gonic/gin"
)

// AddRanProxy forwards the TOSSI RAN pages' calls, as the dev server's rewrites do (frontend/next.config.js):
//
//	/api/ran/deploy/* -> the TOSSI RAN deploy agent (tossi-ran-helm/agent) at TOSSI_RAN_DEPLOY_URL + /api/deploy/*,
//	                     its token (TOSSI_RAN_DEPLOY_TOKEN) added server side
//	/api/ran/agents*  -> the TOSSI RAN layer agents (ran-agents) at TOSSI_RAN_AGENTS_URL + /api/agents*, their token
//	                     (TOSSI_RAN_AGENTS_TOKEN) added server side: agents, agents-..., agents/... as the dev gate routes
//	/api/ran/isac-sim/* -> the TOSSI ISAC simulation service (nms185/isac-sim, on a GPU host) at TOSSI_ISAC_SIM_URL + /*:
//	                     scenes, scenario builder, ISAC simulations, its map module; its token (TOSSI_ISAC_SIM_TOKEN)
//	/api/ran/*        -> the TOSSI RAN live backend at TOSSI_RAN_URL + /api/* (gNB, cells, UEs, alarms), its token
//	                     (TOSSI_RAN_LIVE_TOKEN) added server side
//
// The caller's NMS token and cookies are never passed on. Any signed-in user may read (GET); everything that changes
// something (a deploy, a stop, a setting) is for admins only (`admin`, the NMS admin check). A part that is not set
// answers 503 in plain words, so the pages say what is missing instead of failing.
func AddRanProxy(engine *gin.Engine, admin func(func(*gin.Context)) func(*gin.Context), middlewares ...gin.HandlerFunc) {
	deploy := ranUpstream("TOSSI_RAN_DEPLOY_URL", os.Getenv("TOSSI_RAN_DEPLOY_TOKEN"), "/api/ran/deploy", "/api/deploy")
	agents := ranUpstream("TOSSI_RAN_AGENTS_URL", os.Getenv("TOSSI_RAN_AGENTS_TOKEN"), "/api/ran", "/api")
	backend := ranUpstream("TOSSI_RAN_URL", os.Getenv("TOSSI_RAN_LIVE_TOKEN"), "/api/ran", "/api")
	isacSim := ranUpstream("TOSSI_ISAC_SIM_URL", os.Getenv("TOSSI_ISAC_SIM_TOKEN"), "/api/ran/isac-sim", "")
	// not set here: the RAN deploy agent that deployed the ISAC service says where it answers and its token
	isacFromAgent := newIsacLookup(os.Getenv("TOSSI_RAN_DEPLOY_URL"), os.Getenv("TOSSI_RAN_DEPLOY_TOKEN"))
	handle := func(c *gin.Context) {
		p := c.Param("path")
		target, missing := backend, "the TOSSI RAN backend is not connected to this NMS (TOSSI_RAN_URL)"
		limit := int64(4 << 20)
		switch {
		case p == "/isac-sim" || strings.HasPrefix(p, "/isac-sim/"):
			// mesh uploads (the service takes up to 64 MB) and scene snapshots are bigger than a RAN call
			target, missing, limit = isacSim, "the TOSSI ISAC simulation service is not connected to this NMS (TOSSI_ISAC_SIM_URL)", 64<<20
			if target == nil {
				if px, why := isacFromAgent.proxy(); px != nil {
					target = px
				} else if why != "" {
					missing = why
				}
			}
		case p == "/deploy" || strings.HasPrefix(p, "/deploy/"):
			target, missing = deploy, "the TOSSI RAN deploy agent is not connected to this NMS (TOSSI_RAN_DEPLOY_URL)"
		case agentsPath.MatchString(p):
			target, missing = agents, "the TOSSI RAN layer agents are not connected to this NMS (TOSSI_RAN_AGENTS_URL)"
		}
		if target == nil {
			c.JSON(http.StatusServiceUnavailable, gin.H{"ok": false, "why": missing})
			return
		}
		if c.Request.Method != http.MethodGet && c.Request.Method != http.MethodHead {
			body, err := io.ReadAll(io.LimitReader(c.Request.Body, limit))
			if err != nil {
				c.JSON(http.StatusBadRequest, gin.H{"ok": false, "why": "the request could not be read"})
				return
			}
			c.Request.Body = io.NopCloser(bytes.NewReader(body))
			c.Request.ContentLength = int64(len(body))
		}
		target.ServeHTTP(c.Writer, c.Request)
	}
	change := handle
	if admin != nil {
		change = admin(handle)
	}
	// signInFromCookie first: the RAN pages send their own RAN token (their standalone setup) or none, never the NMS's
	handlers := append([]gin.HandlerFunc{signInFromCookie}, middlewares...)
	handlers = append(handlers, func(c *gin.Context) {
		if c.Request.Method == http.MethodGet || c.Request.Method == http.MethodHead {
			handle(c)
			return
		}
		change(c)
	})
	engine.Any("/api/ran/*path", handlers...)
}

// agentsPath is what the RAN layer agents answer, as frontend/live/dev.mjs routes it: /agents, /agents-..., /agents/...
var agentsPath = regexp.MustCompile(`^/agents($|[-/])`)

// ranUpstream is the reverse proxy to the URL in env (nil when it is not set or not valid): the NMS path prefix
// `from` becomes `to` there.
func ranUpstream(env, token, from, to string) *httputil.ReverseProxy {
	raw := strings.TrimRight(os.Getenv(env), "/")
	if raw == "" {
		return nil
	}
	up, err := url.Parse(raw)
	if err != nil || up.Scheme == "" || up.Host == "" {
		logger.WebUILog.Errorw("TOSSI RAN address not valid", "env", env, "url", raw)
		return nil
	}
	logger.WebUILog.Infow("TOSSI RAN", "env", env, "url", raw)
	return upstreamTo(up, token, from, to)
}

// upstreamTo forwards from+rest to up's to+rest with token as its bearer (the caller's own token and cookies dropped).
func upstreamTo(up *url.URL, token, from, to string) *httputil.ReverseProxy {
	proxy := httputil.NewSingleHostReverseProxy(up)
	base := proxy.Director
	proxy.Director = func(r *http.Request) {
		r.URL.Path = to + strings.TrimPrefix(r.URL.Path, from)
		r.URL.RawPath = ""
		base(r)
		r.Header.Del("Authorization")
		r.Header.Del("Cookie")
		if token != "" {
			r.Header.Set("Authorization", "Bearer "+token)
		}
		r.Host = up.Host
	}
	return proxy
}

// signInFromCookie: the RAN team's pages call /api/ran/* with the token of their standalone RAN backend (or none),
// never the NMS sign-in, so the NMS refused them and its pages signed the operator out a second after signing in (live
// 2026-11-13). Their requests carry the browser's NMS sign-in cookie (user_token): it becomes the request's token, only
// for a request from the NMS's own pages (Sec-Fetch-Site: same-origin, or no fetch metadata and an Origin that is this
// server, or a plain read with no Origin), never for another site's. The sign-in check after it decides as for any
// page, and changes stay admin-only.
func signInFromCookie(c *gin.Context) {
	tok, err := c.Cookie("user_token")
	if err != nil || tok == "" || !fromThisNms(c.Request) {
		return
	}
	if t, e := url.QueryUnescape(tok); e == nil {
		tok = t
	}
	c.Request.Header.Set("Authorization", "Bearer "+tok)
}

func fromThisNms(r *http.Request) bool {
	switch r.Header.Get("Sec-Fetch-Site") {
	case "same-origin":
		return true
	case "":
		origin := r.Header.Get("Origin")
		if origin == "" {
			return r.Method == http.MethodGet || r.Method == http.MethodHead
		}
		u, err := url.Parse(origin)
		return err == nil && u.Host == r.Host
	default:
		return false // same-site, cross-site, none: not the NMS's own page
	}
}

// isacLookup asks the RAN deploy agent where the ISAC simulation service it deployed answers (GET
// /api/deploy/isac-service: url, token) and keeps the answer 30 s, so the NMS needs no TOSSI_ISAC_SIM_URL of its own.
type isacLookup struct {
	agent, token string
	mu           sync.Mutex
	at           time.Time
	url          string
	p            *httputil.ReverseProxy
	why          string
}

func newIsacLookup(agent, token string) *isacLookup {
	return &isacLookup{agent: strings.TrimRight(agent, "/"), token: token}
}

// proxy: the forwarder to the service, or nil and why not (asked again after 30 s).
func (l *isacLookup) proxy() (*httputil.ReverseProxy, string) {
	if l == nil || l.agent == "" {
		return nil, ""
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if !l.at.IsZero() && time.Since(l.at) < 30*time.Second {
		return l.p, l.why
	}
	l.at = time.Now()
	req, err := http.NewRequest(http.MethodGet, l.agent+"/api/deploy/isac-service", nil)
	if err != nil {
		l.p, l.why = nil, "the RAN deploy agent address is not valid"
		return l.p, l.why
	}
	if l.token != "" {
		req.Header.Set("Authorization", "Bearer "+l.token)
	}
	resp, err := (&http.Client{Timeout: 5 * time.Second}).Do(req)
	if err != nil {
		l.p, l.why = nil, "the RAN deploy agent does not answer (it says where the ISAC simulation service runs)"
		return l.p, l.why
	}
	defer resp.Body.Close()
	var info struct {
		Ok    bool   `json:"ok"`
		URL   string `json:"url"`
		Token string `json:"token"`
		Why   string `json:"why"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<16)).Decode(&info); err != nil || !info.Ok || info.URL == "" {
		why := info.Why
		if why == "" {
			why = "the RAN deploy agent runs no ISAC simulation service"
		}
		l.p, l.why = nil, why
		return l.p, l.why
	}
	if info.URL != l.url || l.p == nil {
		up, err := url.Parse(info.URL)
		if err != nil || up.Host == "" {
			l.p, l.why = nil, "the RAN deploy agent gave no valid ISAC service address"
			return l.p, l.why
		}
		l.url, l.p = info.URL, upstreamTo(up, info.Token, "/api/ran/isac-sim", "")
	}
	l.why = ""
	return l.p, ""
}
