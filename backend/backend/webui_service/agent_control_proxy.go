// SPDX-FileCopyrightText: 2026 coRAN LABS Private Limited
// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

package webui_service

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/TOSSI-Foundation/tossi-nms/backend/logger"
	"github.com/gin-gonic/gin"
)

// Agent Control (Q137/Q140, operator 2026-11-30: "can't our NMS backend handle it?"): every agent on this server on or off.
//
//   - The TOSSI Agents run in Kubernetes: the NMS turns them on and off itself, through the Kubernetes API with its own
//     service account (deployments/scale in the agents' namespace, and the RAN layer agents' Deployment in its own; nothing
//     else). start = 1 replica (a running one is never changed), stop = 0, restart = a rollout.
//   - The deploy agents are systemd services on the server, which a pod cannot run: only those go to TOSSI Agent Control on
//     the host (TOSSI_AGENT_CONTROL_URL, its token TOSSI_AGENT_CONTROL_TOKEN added here). When it does not answer, the
//     Kubernetes agents are still listed and switched.
//
// GET /api/agent-control: {services, agents, errors} for any signed-in user; POST {name, action}: admins only.

const fleetAnnotation = "agents.tossi.org/fleet-hash" // the MDO fleet's mark on the Deployments it gives to a running stack

var agentDeploy = regexp.MustCompile(`^([a-z0-9-]{1,63})/([a-z0-9][a-z0-9.-]{0,62})$`)

type agentRow struct {
	Name   string `json:"name"`
	On     bool   `json:"on"`
	Wanted int    `json:"wanted"`
	Ready  int    `json:"ready"`
	State  string `json:"state"`
	Why    string `json:"why"`
	Fleet  bool   `json:"fleet"`
}

type agentControl struct {
	cluster  *clusterResolver
	hostURL  string
	token    string
	agentsNS string
	extra    map[string][]string // namespace -> the only Deployments switched there (the RAN layer agents)
	client   *http.Client
}

// agentControlTestConn: tests hand the cluster connection in (a fake Kubernetes API); nil in the NMS
var agentControlTestConn *clusterConn

func newAgentControl() *agentControl {
	ns := os.Getenv("TOSSI_AGENTS_NAMESPACE")
	if ns == "" {
		ns = "tossi-anaf"
	}
	extra := map[string][]string{}
	for _, x := range strings.Split(envOr("TOSSI_AGENT_CONTROL_EXTRA", "tossi-nms/ran-agents"), ",") {
		if m := agentDeploy.FindStringSubmatch(strings.TrimSpace(x)); m != nil {
			extra[m[1]] = append(extra[m[1]], m[2])
		}
	}
	return &agentControl{cluster: &clusterResolver{}, hostURL: strings.TrimRight(os.Getenv("TOSSI_AGENT_CONTROL_URL"), "/"),
		token: os.Getenv("TOSSI_AGENT_CONTROL_TOKEN"), agentsNS: ns, extra: extra, client: &http.Client{Timeout: 70 * time.Second}}
}

// kube: one call to the Kubernetes API with the NMS's own account
func (a *agentControl) kube(ctx context.Context, method, path, ctype string, body []byte) (int, []byte, error) {
	conn := agentControlTestConn
	if conn == nil {
		var err error
		if conn, err = a.cluster.get(); err != nil {
			return 0, nil, err
		}
	}
	req, err := http.NewRequestWithContext(ctx, method, conn.base+path, bytes.NewReader(body))
	if err != nil {
		return 0, nil, err
	}
	req.Header.Set("Accept", "application/json")
	if ctype != "" {
		req.Header.Set("Content-Type", ctype)
	}
	if conn.token != "" {
		req.Header.Set("Authorization", "Bearer "+conn.token)
	}
	res, err := conn.client.Do(req)
	if err != nil {
		return 0, nil, err
	}
	defer res.Body.Close()
	b, _ := io.ReadAll(io.LimitReader(res.Body, 8<<20))
	return res.StatusCode, b, nil
}

type k8sList struct {
	Items []struct {
		Metadata struct {
			Name        string            `json:"name"`
			Annotations map[string]string `json:"annotations"`
		} `json:"metadata"`
		Spec struct {
			Replicas *int `json:"replicas"`
		} `json:"spec"`
		Status struct {
			ReadyReplicas     int `json:"readyReplicas"`
			Phase             string
			ContainerStatuses []struct {
				State struct {
					Waiting *struct {
						Reason string `json:"reason"`
					} `json:"waiting"`
				} `json:"state"`
			} `json:"containerStatuses"`
		} `json:"status"`
	} `json:"items"`
}

// agents: the Deployments of one namespace (only `only` when given), with why a pod is not ready
func (a *agentControl) agents(ctx context.Context, ns string, only []string) ([]agentRow, error) {
	code, b, err := a.kube(ctx, http.MethodGet, "/apis/apps/v1/namespaces/"+ns+"/deployments", "", nil)
	if err != nil || code != http.StatusOK {
		return nil, fmt.Errorf("the agents in %s cannot be read (%d %v)", ns, code, err)
	}
	var deps k8sList
	if err := json.Unmarshal(b, &deps); err != nil {
		return nil, err
	}
	var pods k8sList
	if code, pb, err := a.kube(ctx, http.MethodGet, "/api/v1/namespaces/"+ns+"/pods", "", nil); err == nil && code == http.StatusOK {
		_ = json.Unmarshal(pb, &pods)
	}
	keep := map[string]bool{}
	for _, n := range only {
		keep[n] = true
	}
	var out []agentRow
	for _, d := range deps.Items {
		n := d.Metadata.Name
		if only != nil && !keep[n] {
			continue
		}
		want := 0
		if d.Spec.Replicas != nil {
			want = *d.Spec.Replicas
		}
		r := agentRow{Name: ns + "/" + n, On: want > 0, Wanted: want, Ready: d.Status.ReadyReplicas, Fleet: d.Metadata.Annotations[fleetAnnotation] != ""}
		switch {
		case want == 0:
			r.State = "off"
		case r.Ready >= want:
			r.State = "running"
		default:
			r.State = "starting"
			for _, p := range pods.Items {
				if !strings.HasPrefix(p.Metadata.Name, n+"-") {
					continue
				}
				for _, c := range p.Status.ContainerStatuses {
					if c.State.Waiting != nil && c.State.Waiting.Reason != "" && r.Why == "" {
						r.Why = c.State.Waiting.Reason
					}
				}
			}
		}
		out = append(out, r)
	}
	return out, nil
}

// switched: the namespace/Deployment is one the NMS may turn on and off
func (a *agentControl) switched(ns, name string) bool {
	if ns == a.agentsNS {
		return true
	}
	for _, n := range a.extra[ns] {
		if n == name {
			return true
		}
	}
	return false
}

// host: one call to Agent Control on the host (the deploy agents)
func (a *agentControl) host(ctx context.Context, method string, body []byte) (int, []byte, error) {
	if a.hostURL == "" {
		return 0, nil, fmt.Errorf("TOSSI Agent Control is not connected to this NMS (TOSSI_AGENT_CONTROL_URL)")
	}
	req, err := http.NewRequestWithContext(ctx, method, a.hostURL+"/api/agent-control", bytes.NewReader(body))
	if err != nil {
		return 0, nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	if a.token != "" {
		req.Header.Set("Authorization", "Bearer "+a.token)
	}
	res, err := a.client.Do(req)
	if err != nil {
		return 0, nil, fmt.Errorf("TOSSI Agent Control does not answer on this server (systemctl status tossi-agent-control.socket)")
	}
	defer res.Body.Close()
	b, _ := io.ReadAll(io.LimitReader(res.Body, 1<<20))
	return res.StatusCode, b, nil
}

func (a *agentControl) list(c *gin.Context) {
	ctx := c.Request.Context()
	out := gin.H{"services": []any{}, "agents": []agentRow{}, "errors": []string{}}
	errs := []string{}
	if code, b, err := a.host(ctx, http.MethodGet, nil); err != nil {
		errs = append(errs, err.Error())
	} else if code == http.StatusOK {
		var h struct {
			Services []any    `json:"services"`
			Errors   []string `json:"errors"`
		}
		if json.Unmarshal(b, &h) == nil {
			out["services"] = h.Services
			errs = append(errs, h.Errors...)
		}
	} else {
		errs = append(errs, fmt.Sprintf("TOSSI Agent Control answered %d", code))
	}
	rows := []agentRow{}
	if got, err := a.agents(ctx, a.agentsNS, nil); err != nil {
		errs = append(errs, err.Error())
	} else {
		rows = append(rows, got...)
	}
	for ns, names := range a.extra {
		if got, err := a.agents(ctx, ns, names); err != nil {
			errs = append(errs, err.Error())
		} else {
			rows = append(rows, got...)
		}
	}
	sort.Slice(rows, func(i, j int) bool { return rows[i].Name < rows[j].Name })
	out["agents"], out["errors"] = rows, errs
	c.JSON(http.StatusOK, out)
}

func (a *agentControl) act(c *gin.Context) {
	var body struct {
		Name   string `json:"name"`
		Action string `json:"action"`
	}
	raw, _ := io.ReadAll(io.LimitReader(c.Request.Body, 4097))
	if len(raw) > 4096 || json.Unmarshal(raw, &body) != nil || (body.Action != "start" && body.Action != "stop" && body.Action != "restart") {
		c.JSON(http.StatusBadRequest, gin.H{"ok": false, "why": "name and action (start, stop or restart) are needed"})
		return
	}
	m := agentDeploy.FindStringSubmatch(body.Name)
	if m == nil { // a TOSSI service on the host: Agent Control does it
		code, b, err := a.host(c.Request.Context(), http.MethodPost, raw)
		if err != nil {
			c.JSON(http.StatusBadGateway, gin.H{"ok": false, "why": err.Error()})
			return
		}
		c.Data(code, "application/json", b)
		return
	}
	ns, name := m[1], m[2]
	if !a.switched(ns, name) {
		c.JSON(http.StatusNotFound, gin.H{"ok": false, "why": "not an agent the NMS turns on and off: " + body.Name})
		return
	}
	ctx := c.Request.Context()
	rows, err := a.agents(ctx, ns, []string{name})
	if err != nil || len(rows) == 0 {
		c.JSON(http.StatusNotFound, gin.H{"ok": false, "why": "no agent " + body.Name + " on this server"})
		return
	}
	cur := rows[0]
	if body.Action == "start" && cur.On {
		c.JSON(http.StatusOK, gin.H{"ok": true, "name": body.Name, "action": "start", "changed": false, "said": "already on: nothing changed"})
		return
	}
	var code int
	var b []byte
	if body.Action == "restart" {
		patch := fmt.Sprintf(`{"spec":{"template":{"metadata":{"annotations":{"kubectl.kubernetes.io/restartedAt":%q}}}}}`, time.Now().UTC().Format(time.RFC3339))
		code, b, err = a.kube(ctx, http.MethodPatch, "/apis/apps/v1/namespaces/"+ns+"/deployments/"+name, "application/strategic-merge-patch+json", []byte(patch))
	} else {
		n := 0
		if body.Action == "start" {
			n = 1
		}
		code, b, err = a.kube(ctx, http.MethodPatch, "/apis/apps/v1/namespaces/"+ns+"/deployments/"+name+"/scale", "application/merge-patch+json",
			[]byte(fmt.Sprintf(`{"spec":{"replicas":%d}}`, n)))
	}
	if err != nil || code/100 != 2 {
		logger.WebUILog.Warnw("agent control: Kubernetes refused", "agent", body.Name, "action", body.Action, "code", code)
		why := strings.TrimSpace(string(b))
		if len(why) > 200 {
			why = why[:200]
		}
		c.JSON(http.StatusBadGateway, gin.H{"ok": false, "why": fmt.Sprintf("Kubernetes answered %d: %s", code, why)})
		return
	}
	res := gin.H{"ok": true, "name": body.Name, "action": body.Action, "changed": true}
	if body.Action == "stop" && cur.Fleet {
		res["note"] = "the MDO's fleet starts it again while its stack runs"
	}
	c.JSON(http.StatusOK, res)
}

// AddAgentControlProxy serves /api/agent-control: reads for everyone signed in, on/off for admins.
func AddAgentControlProxy(engine *gin.Engine, admin func(func(*gin.Context)) func(*gin.Context), middlewares ...gin.HandlerFunc) {
	a := newAgentControl()
	act := a.act
	if admin != nil {
		act = admin(a.act)
	}
	handlers := append([]gin.HandlerFunc{}, middlewares...)
	handlers = append(handlers, func(c *gin.Context) {
		switch c.Request.Method {
		case http.MethodGet:
			a.list(c)
		case http.MethodPost:
			act(c)
		default:
			c.JSON(http.StatusNotFound, gin.H{"ok": false, "why": "no such Agent Control endpoint"})
		}
	})
	engine.Any("/api/agent-control", handlers...)
}
