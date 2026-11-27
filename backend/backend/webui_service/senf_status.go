// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

package webui_service

// GET /api/core/senf: the SenF (sensing function) as its own log tells it — its status line (gNBs, measurements, AF
// subscriptions), the gNBs that set up Ns, and its recent warnings — read by the NMS through Kubernetes (pods/log,
// read-only). The SenF has no status API of its own; its TossiCore log lines are that record.

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"os"
	"regexp"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
)

var (
	ansi   = regexp.MustCompile(`\x1b\[[0-9;]*m`)
	kvPair = regexp.MustCompile(`(\w+)=("[^"]*"|\S+)`)
)

type senfLine struct {
	At     string            `json:"at"`
	Level  string            `json:"level"`
	Area   string            `json:"area"`
	Msg    string            `json:"msg"`
	Fields map[string]string `json:"fields,omitempty"`
}

// parseTossiLine reads one TossiCore log line: "2026-11-27 16:33:06.813  SENF   MAIN      INFO   <msg>  k=v k=v".
func parseTossiLine(l string) (senfLine, bool) {
	l = ansi.ReplaceAllString(strings.TrimRight(l, "\r"), "")
	f := strings.Fields(l)
	if len(f) < 6 || len(f[0]) != 10 || f[2] != "SENF" {
		return senfLine{}, false
	}
	out := senfLine{At: f[0] + " " + f[1], Area: f[3], Level: f[4]}
	rest := strings.TrimSpace(l[strings.Index(l, f[4])+len(f[4]):])
	msg, kv := rest, ""
	if i := strings.Index(rest, "  "); i >= 0 {
		msg, kv = strings.TrimSpace(rest[:i]), rest[i:]
	}
	out.Msg = msg
	for _, m := range kvPair.FindAllStringSubmatch(kv, -1) {
		if out.Fields == nil {
			out.Fields = map[string]string{}
		}
		out.Fields[m[1]] = strings.Trim(m[2], `"`)
	}
	return out, true
}

func podLog(ctx context.Context, ns, pod string, lines int) (string, error) {
	host, port := os.Getenv("KUBERNETES_SERVICE_HOST"), os.Getenv("KUBERNETES_SERVICE_PORT")
	token, err := os.ReadFile(saDir + "/token")
	if host == "" || err != nil {
		return "", fmt.Errorf("not running in Kubernetes")
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet,
		fmt.Sprintf("https://%s:%s/api/v1/namespaces/%s/pods/%s/log?tailLines=%d", host, port, ns, pod, lines), nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("Authorization", "Bearer "+strings.TrimSpace(string(token)))
	resp, err := k8sClient.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("its log cannot be read (Kubernetes answered %d)", resp.StatusCode)
	}
	b, err := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
	return string(b), err
}

// senfFrom builds the view from the SenF's log lines (newest last).
func senfFrom(text string) gin.H {
	var status *senfLine
	gnbs := map[string]senfLine{}
	var problems []senfLine
	registered := false
	for _, l := range strings.Split(text, "\n") {
		s, ok := parseTossiLine(l)
		if !ok {
			continue
		}
		switch {
		case strings.HasPrefix(s.Msg, "TossiCore SENF status"):
			x := s
			status = &x
		case strings.HasPrefix(s.Msg, "gNB set up"):
			gnbs[s.Fields["gnb"]] = s
		case strings.HasPrefix(s.Msg, "Registered in the NRF"):
			registered = true
		case s.Level == "WARN" || s.Level == "ERROR":
			problems = append(problems, s)
		}
	}
	if len(problems) > 10 {
		problems = problems[len(problems)-10:]
	}
	list := make([]senfLine, 0, len(gnbs))
	for _, g := range gnbs {
		list = append(list, g)
	}
	return gin.H{"status": status, "gnbs": list, "problems": problems, "registered_seen": registered}
}

var senfCache cached

func senfStatus(ctx context.Context) gin.H {
	ns := envOr("TOSSI_CORE_NAMESPACE", "tossi-core")
	out := gin.H{"at": time.Now().UTC().Format(time.RFC3339)}
	pods, err := listPods(ctx, ns)
	if err != nil {
		out["error"] = err.Error()
		return out
	}
	for _, p := range pods {
		if workload(p) != "senf" {
			continue
		}
		v := view(p)
		out["pod"] = v
		text, lerr := podLog(ctx, ns, p.Metadata.Name, 400)
		if lerr != nil {
			out["log_error"] = lerr.Error()
			return out
		}
		for k, val := range senfFrom(text) {
			out[k] = val
		}
		return out
	}
	out["error"] = "the SenF is not deployed in " + ns
	return out
}

// AddSenfStatus serves GET /api/core/senf (any signed-in user).
func AddSenfStatus(engine *gin.Engine, middlewares ...gin.HandlerFunc) {
	h := append(append([]gin.HandlerFunc{}, middlewares...), func(c *gin.Context) {
		c.JSON(http.StatusOK, senfCache.get(5*time.Second, senfStatus))
	})
	engine.GET("/api/core/senf", h...)
}
