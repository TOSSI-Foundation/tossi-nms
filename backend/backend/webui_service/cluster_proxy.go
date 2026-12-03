// SPDX-FileCopyrightText: 2026 coRAN LABS Private Limited
// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

package webui_service

import (
	"errors"
	"io"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/TOSSI-Foundation/tossi-nms/backend/logger"
	"github.com/gin-gonic/gin"
)

const (
	clusterTable      = "application/json;as=Table;v=v1;g=meta.k8s.io"
	clusterResolveTTL = 60 * time.Second
)

var clusterReadable = []*regexp.Regexp{
	regexp.MustCompile(`^/api/v1/(namespaces|nodes|events)$`),
	regexp.MustCompile(`^/api/v1/namespaces/[a-z0-9-]{1,63}/(pods|services|events)$`),
	regexp.MustCompile(`^/apis/apps/v1/namespaces/tossi-unms/deployments$`),
}

var clusterServices = map[string][]string{
	"nonrtric/policymanagementservice:8081": {
		"/a1-policy/v2/rics", "/a1-policy/v2/policy-types", "/a1-policy/v2/policies",
		"/a1-policy-management/v1/rics", "/a1-policy-management/v1/policy-types", "/a1-policy-management/v1/policies",
	},
	"nonrtric/rappmanager:8080":                     {"/rapps"},
	"nonrtric/informationservice:9082":              {"/data-producer/v1/info-types"},
	"ricplt/service-ricplt-e2mgr-http:3800":         {"/v1/nodeb/states"},
	"ricplt/service-ricplt-appmgr-http:8080":        {"/ric/v1/xapps"},
	"ricplt/service-ricplt-alarmmanager-http:8080":  {"/ric/v1/alarms/active"},
	"ricplt/r4-infrastructure-prometheus-server:80": {"/api/v1/query", "/api/v1/query_range"},
}

const (
	clusterPrometheus = "/api/v1/namespaces/ricplt/services/r4-infrastructure-prometheus-server:80/proxy/api/v1/"
	clusterCPU        = `sum by (namespace) (rate(container_cpu_usage_seconds_total{container!=""}[5m]))`
	clusterPodMem     = `sum by (namespace,pod) (container_memory_working_set_bytes{container!=""})`
	clusterPodCPU     = `sum by (namespace,pod) (rate(container_cpu_usage_seconds_total{container!=""}[5m]))`
)

var clusterInstant = map[string]bool{
	clusterCPU: true,
	`sum by (namespace) (container_memory_working_set_bytes{container!=""})`: true,
	"topk(5, " + clusterPodMem + ")":                                         true,
	clusterPodCPU + " and on (namespace,pod) topk(5, " + clusterPodMem + ")": true,
}

var clusterProxied = func() map[string]bool {
	m := map[string]bool{}
	for svc, paths := range clusterServices {
		ns, name, _ := strings.Cut(svc, "/")
		for _, p := range paths {
			m["/api/v1/namespaces/"+ns+"/services/"+name+"/proxy"+p] = true
		}
	}
	return m
}()

var clusterTableOnly = regexp.MustCompile(`^/(api|apis/apps)/v1/namespaces/[a-z0-9-]{1,63}/(pods|services|deployments)$`)

func clusterAllowed(path string) bool {
	if strings.Contains(path, "..") {
		return false
	}
	if clusterProxied[path] {
		return true
	}
	for _, re := range clusterReadable {
		if re.MatchString(path) {
			return true
		}
	}
	return false
}

func clusterQuery(path string, q url.Values) (url.Values, bool) {
	kind := strings.TrimPrefix(path, clusterPrometheus)
	if kind == path {
		return q, true
	}
	out := url.Values{"query": {q.Get("query")}}
	if kind == "query" {
		return out, clusterInstant[q.Get("query")]
	}
	if kind != "query_range" || q.Get("query") != clusterCPU {
		return nil, false
	}
	var n [3]float64
	for i, k := range []string{"start", "end", "step"} {
		out.Set(k, q.Get(k))
		var err error
		if n[i], err = strconv.ParseFloat(q.Get(k), 64); err != nil {
			return nil, false
		}
	}
	span := n[1] - n[0]
	return out, span >= 0 && span <= 3600 && n[2] >= 60
}

func clusterRequest(c *gin.Context, conn *clusterConn, path string, q url.Values) (*http.Request, error) {
	q.Del("watch")
	q.Del("follow")
	accept := c.GetHeader("Accept")
	if clusterTableOnly.MatchString(path) {
		q.Set("includeObject", "None")
		accept = clusterTable
	}
	if accept == "" {
		accept = "application/json"
	}
	req, err := http.NewRequestWithContext(c.Request.Context(), http.MethodGet, conn.base+path, nil)
	if err != nil {
		return nil, err
	}
	req.URL.RawQuery = q.Encode()
	req.Header.Set("Accept", accept)
	if conn.token != "" {
		req.Header.Set("Authorization", "Bearer "+conn.token)
	}
	return req, nil
}

func clusterCheck(base string) error {
	u, err := url.Parse(base)
	if err != nil || u.Scheme == "" || u.Host == "" {
		return errors.New("the URL is not valid")
	}
	ip := net.ParseIP(u.Hostname())
	if u.Scheme != "https" && !(u.Scheme == "http" && (u.Hostname() == "localhost" || ip != nil && ip.IsLoopback())) {
		return errors.New("the URL must be https")
	}
	return nil
}

type clusterResolver struct {
	mu   sync.Mutex
	at   time.Time
	conn *clusterConn
	err  error
	seen string
}

func (r *clusterResolver) get() (*clusterConn, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.at.IsZero() || time.Since(r.at) >= clusterResolveTTL {
		if r.conn != nil {
			r.conn.client.CloseIdleConnections()
		}
		r.conn, r.err = resolveCluster()
		r.at = time.Now()
		r.log()
	}
	return r.conn, r.err
}

func (r *clusterResolver) log() {
	seen := "none"
	if r.err != nil {
		seen = r.err.Error()
	} else if r.conn != nil {
		seen = r.conn.source + " " + r.conn.base
	}
	if seen == r.seen {
		return
	}
	r.seen = seen
	if r.err != nil {
		logger.WebUILog.Errorw("no access to the Kubernetes API", "error", r.err)
		return
	}
	logger.WebUILog.Infow("Kubernetes API", "source", r.conn.source, "url", r.conn.base)
	if r.conn.insecure {
		logger.WebUILog.Warnw("the Kubernetes API certificate is not verified", "url", r.conn.base)
	}
}

func AddClusterProxy(engine *gin.Engine, middlewares ...gin.HandlerFunc) {
	handlers := append([]gin.HandlerFunc{}, middlewares...)
	resolver := &clusterResolver{}
	client := func(c *gin.Context) *clusterConn {
		conn, err := resolver.get()
		if err != nil {
			c.JSON(http.StatusServiceUnavailable, gin.H{"error": err.Error()})
		}
		return conn
	}
	handlers = append(handlers, func(c *gin.Context) {
		if c.Request.Method != http.MethodGet {
			c.JSON(http.StatusMethodNotAllowed, gin.H{"error": "read only"})
			return
		}
		path, err := url.PathUnescape(strings.TrimPrefix(c.Request.URL.EscapedPath(), "/api/cluster"))
		q, ok := clusterQuery(path, c.Request.URL.Query())
		if err != nil || !ok || !clusterAllowed(path) {
			c.JSON(http.StatusNotFound, gin.H{"error": "not readable through the NMS"})
			return
		}
		conn := client(c)
		if conn == nil {
			return
		}
		req, err := clusterRequest(c, conn, path, q)
		if err == nil {
			var res *http.Response
			if res, err = conn.client.Do(req); err == nil {
				defer res.Body.Close()
				c.Header("Content-Type", res.Header.Get("Content-Type"))
				c.Status(res.StatusCode)
				_, _ = io.Copy(c.Writer, res.Body)
				return
			}
		}
		c.JSON(http.StatusBadGateway, gin.H{"error": "the Kubernetes API is not answering: " + clusterReason(err)})
	})
	engine.Any("/api/cluster/*path", handlers...)
}

func clusterReason(err error) string {
	if ue, ok := err.(*url.Error); ok {
		err = ue.Err
	}
	return err.Error()
}
