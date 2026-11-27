// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

package webui_service

// The NMS's own view of the core and of the framework, read with plain APIs (Kubernetes, the core's NRF records,
// each service's HTTP endpoint) — never through TOSSI Agents, so the pages keep showing the network when the agents
// are down (operator 2026-11-27: "it should show that this agent is not running, but not destroy our simple stack live
// health"). Read-only; every source has its own short timeout and a failed source says why instead of failing the call.
//
//	GET /api/core/status       every core NF: its pods (ready, restarts, image, why not ready) and its NRF registration
//	GET /api/framework/status  the agents' pods (running or why not) and whether each service the NMS uses answers

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
	"go.mongodb.org/mongo-driver/bson"
	"go.mongodb.org/mongo-driver/mongo"
	"go.mongodb.org/mongo-driver/mongo/options"
)

const saDir = "/var/run/secrets/kubernetes.io/serviceaccount"

// the core's network functions (3GPP TS 23.501, the LMF of TS 23.273, the SenF of TS 23.137, TossiCore MCX); any other
// workload of the core's namespace (its database, message bus, helpers) is listed as supporting
var coreNFs = map[string]bool{"amf": true, "smf": true, "upf": true, "eupf": true, "nrf": true, "ausf": true, "udm": true,
	"udr": true, "pcf": true, "nssf": true, "nef": true, "nwdaf": true, "lmf": true, "senf": true, "mcx": true, "bsf": true,
	"chf": true, "scp": true, "sepp": true, "smsf": true}

func envOr(k, def string) string {
	if v := strings.TrimSpace(os.Getenv(k)); v != "" {
		return v
	}
	return def
}

// ---- Kubernetes (in-cluster, the NMS's ServiceAccount, read-only) ----------------------------------------------------

type podView struct {
	Name     string `json:"name"`
	Ready    bool   `json:"ready"`
	Phase    string `json:"phase"`
	Restarts int    `json:"restarts"`
	Image    string `json:"image"`
	Node     string `json:"node"`
	Since    string `json:"since,omitempty"`
	Why      string `json:"why,omitempty"` // CrashLoopBackOff, ImagePullBackOff, Pending: Unschedulable, OOMKilled...
}

type k8sPod struct {
	Metadata struct {
		Name   string            `json:"name"`
		Labels map[string]string `json:"labels"`
	} `json:"metadata"`
	Spec struct {
		NodeName   string `json:"nodeName"`
		Containers []struct {
			Image string `json:"image"`
		} `json:"containers"`
	} `json:"spec"`
	Status struct {
		Phase      string `json:"phase"`
		StartTime  string `json:"startTime"`
		Conditions []struct {
			Type    string `json:"type"`
			Status  string `json:"status"`
			Reason  string `json:"reason"`
			Message string `json:"message"`
		} `json:"conditions"`
		ContainerStatuses []struct {
			Ready        bool `json:"ready"`
			RestartCount int  `json:"restartCount"`
			State        struct {
				Waiting *struct {
					Reason string `json:"reason"`
				} `json:"waiting"`
			} `json:"state"`
			LastState struct {
				Terminated *struct {
					Reason string `json:"reason"`
				} `json:"terminated"`
			} `json:"lastState"`
		} `json:"containerStatuses"`
	} `json:"status"`
}

var k8sClient = func() *http.Client {
	pool := x509.NewCertPool()
	if ca, err := os.ReadFile(saDir + "/ca.crt"); err == nil {
		pool.AppendCertsFromPEM(ca)
	}
	return &http.Client{Timeout: 4 * time.Second, Transport: &http.Transport{TLSClientConfig: &tls.Config{RootCAs: pool, MinVersion: tls.VersionTLS12}}}
}()

// listPods reads one namespace's pods from the API server, as the NMS's ServiceAccount (get/list pods only).
func listPods(ctx context.Context, ns string) ([]k8sPod, error) {
	host, port := os.Getenv("KUBERNETES_SERVICE_HOST"), os.Getenv("KUBERNETES_SERVICE_PORT")
	if host == "" {
		return nil, fmt.Errorf("not running in Kubernetes")
	}
	token, err := os.ReadFile(saDir + "/token")
	if err != nil {
		return nil, fmt.Errorf("no ServiceAccount token: %w", err)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, fmt.Sprintf("https://%s:%s/api/v1/namespaces/%s/pods", host, port, ns), nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+strings.TrimSpace(string(token)))
	resp, err := k8sClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("Kubernetes API not answering: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusForbidden {
		return nil, fmt.Errorf("the NMS may not read pods in %s (its ServiceAccount needs get/list pods there)", ns)
	}
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("Kubernetes API answered %d for namespace %s", resp.StatusCode, ns)
	}
	var out struct {
		Items []k8sPod `json:"items"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		return nil, err
	}
	return out.Items, nil
}

// view is a pod as the pages show it, with the one reason it is not ready when it is not.
func view(p k8sPod) podView {
	v := podView{Name: p.Metadata.Name, Phase: p.Status.Phase, Node: p.Spec.NodeName, Since: p.Status.StartTime, Ready: len(p.Status.ContainerStatuses) > 0}
	if len(p.Spec.Containers) > 0 {
		v.Image = p.Spec.Containers[0].Image
	}
	for _, c := range p.Status.ContainerStatuses {
		v.Ready = v.Ready && c.Ready
		v.Restarts += c.RestartCount
		if c.State.Waiting != nil && c.State.Waiting.Reason != "" && v.Why == "" {
			v.Why = c.State.Waiting.Reason
		}
		if c.LastState.Terminated != nil && c.LastState.Terminated.Reason == "OOMKilled" && v.Why == "" && !c.Ready {
			v.Why = "OOMKilled"
		}
	}
	if v.Why == "" && p.Status.Phase == "Pending" {
		for _, cd := range p.Status.Conditions {
			if cd.Type == "PodScheduled" && cd.Status == "False" {
				v.Why = "Pending: " + firstNonEmpty(cd.Reason, cd.Message)
			}
		}
		if v.Why == "" {
			v.Why = "Pending"
		}
	}
	if p.Status.Phase == "Succeeded" {
		v.Ready, v.Why = true, "" // a finished job (an init pod): not a fault
	}
	return v
}

func firstNonEmpty(a ...string) string {
	for _, s := range a {
		if s != "" {
			return s
		}
	}
	return ""
}

// workload is the name a pod's workload goes by: its app label, else its name without the ReplicaSet / pod hashes.
func workload(p k8sPod) string {
	if a := p.Metadata.Labels["app"]; a != "" {
		return a
	}
	if a := p.Metadata.Labels["app.kubernetes.io/name"]; a != "" {
		return a
	}
	parts := strings.Split(p.Metadata.Name, "-")
	if len(parts) > 2 {
		return strings.Join(parts[:len(parts)-2], "-")
	}
	return p.Metadata.Name
}

// ---- the core's NRF records (the core's MongoDB, read-only) ------------------------------------------------------------

type nrfView struct {
	Type       string `json:"type"`
	Status     string `json:"status"`
	InstanceID string `json:"instance_id"`
}

func nrfRecords(ctx context.Context) ([]nrfView, error) {
	url := envOr("TOSSI_CORE_DB_URL", "mongodb://mongodb-headless."+envOr("TOSSI_CORE_NAMESPACE", "tossi-core")+".svc.cluster.local:27017/?replicaSet=rs0&readPreference=secondaryPreferred")
	cl, err := mongo.Connect(ctx, options.Client().ApplyURI(url).SetServerSelectionTimeout(3*time.Second).SetConnectTimeout(3*time.Second))
	if err != nil {
		return nil, err
	}
	defer func() { _ = cl.Disconnect(context.Background()) }()
	cur, err := cl.Database(envOr("TOSSI_CORE_DB_NAME", "tossi")).Collection("NfProfile").Find(ctx, bson.M{},
		options.Find().SetProjection(bson.M{"nftype": 1, "nfstatus": 1, "nfinstanceid": 1, "_id": 0}))
	if err != nil {
		return nil, fmt.Errorf("the core's NRF records cannot be read: %w", err)
	}
	defer cur.Close(ctx)
	var out []nrfView
	for cur.Next(ctx) {
		var d struct {
			Type     string `bson:"nftype"`
			Status   string `bson:"nfstatus"`
			Instance string `bson:"nfinstanceid"`
		}
		if cur.Decode(&d) == nil && d.Type != "" {
			out = append(out, nrfView{Type: d.Type, Status: d.Status, InstanceID: d.Instance})
		}
	}
	return out, nil
}

// ---- /api/core/status -------------------------------------------------------------------------------------------------

type nfView struct {
	NF         string    `json:"nf"`
	Core       bool      `json:"core"` // a network function (else a supporting workload: database, message bus...)
	Ready      int       `json:"ready"`
	Total      int       `json:"total"`
	Restarts   int       `json:"restarts"`
	Pods       []podView `json:"pods"`
	Registered *bool     `json:"registered,omitempty"` // in the NRF (nil: the NRF's records were not read)
}

func coreStatus(ctx context.Context) gin.H {
	ns := envOr("TOSSI_CORE_NAMESPACE", "tossi-core")
	out := gin.H{"namespace": ns, "at": time.Now().UTC().Format(time.RFC3339)}
	pods, perr := listPods(ctx, ns)
	nrf, nerr := nrfRecords(ctx)
	reg := map[string]bool{}
	for _, r := range nrf {
		if r.Status == "REGISTERED" {
			reg[strings.ToLower(r.Type)] = true
		}
	}
	by := map[string]*nfView{}
	for _, p := range pods {
		w := workload(p)
		if w == "" {
			continue
		}
		n := by[w]
		if n == nil {
			n = &nfView{NF: w, Core: coreNFs[w]}
			by[w] = n
		}
		v := view(p)
		n.Pods = append(n.Pods, v)
		n.Total++
		n.Restarts += v.Restarts
		if v.Ready {
			n.Ready++
		}
	}
	list := make([]nfView, 0, len(by))
	for _, n := range by {
		if n.Core && nerr == nil && n.NF != "upf" && n.NF != "eupf" && n.NF != "mcx" { // the UPF and MCX register elsewhere / optionally
			r := reg[n.NF]
			n.Registered = &r
		}
		list = append(list, *n)
	}
	sort.Slice(list, func(i, j int) bool {
		if list[i].Core != list[j].Core {
			return list[i].Core
		}
		return list[i].NF < list[j].NF
	})
	nfs, ready := 0, 0
	for _, n := range list {
		if n.Core {
			nfs++
			if n.Ready == n.Total && n.Total > 0 {
				ready++
			}
		}
	}
	out["nfs"] = list
	out["summary"] = gin.H{"nfs": nfs, "ready": ready, "registered": len(reg)}
	if perr != nil {
		out["pods_error"] = perr.Error()
	}
	if nerr != nil {
		out["nrf_error"] = nerr.Error()
	} else {
		out["nrf"] = nrf
	}
	return out
}

// ---- /api/framework/status --------------------------------------------------------------------------------------------

type serviceView struct {
	Name    string `json:"name"`
	Env     string `json:"env"`
	Set     bool   `json:"set"`
	Answers bool   `json:"answers"`
	Code    int    `json:"code,omitempty"`
	Why     string `json:"why,omitempty"`
}

// the services the NMS forwards to, by their address variable
var services = []struct{ name, env string }{
	{"TOSSI Agents (master, MDO)", "TOSSI_AGENTS_URL"}, {"Core deploy agent", "TOSSI_DEPLOY_URL"},
	{"RAN deploy agent", "TOSSI_RAN_DEPLOY_URL"}, {"RAN live backend", "TOSSI_RAN_URL"},
	{"RAN layer agents", "TOSSI_RAN_AGENTS_URL"}, {"SMO deploy agent", "TOSSI_SMO_URL"},
	{"SMO ops agent", "TOSSI_SMO_OPS_URL"}, {"Near-RT RIC agent", "TOSSI_RIC_URL"}, {"O1 agent", "TOSSI_O1_URL"},
}

var probeClient = &http.Client{Timeout: 2 * time.Second}

// answers: any HTTP answer at the service's address (even 401/404) means it is up; no answer is the fault.
func probe(ctx context.Context, name, env string) serviceView {
	v := serviceView{Name: name, Env: env}
	url := strings.TrimRight(os.Getenv(env), "/")
	if url == "" {
		v.Why = "not connected to this NMS (" + env + " not set)"
		return v
	}
	v.Set = true
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url+"/", nil)
	if err != nil {
		v.Why = err.Error()
		return v
	}
	resp, err := probeClient.Do(req)
	if err != nil {
		v.Why = "not answering"
		return v
	}
	resp.Body.Close()
	v.Answers, v.Code = true, resp.StatusCode
	return v
}

func frameworkStatus(ctx context.Context) gin.H {
	out := gin.H{"at": time.Now().UTC().Format(time.RFC3339)}
	svc := make([]serviceView, len(services))
	var wg sync.WaitGroup
	for i, s := range services {
		wg.Add(1)
		go func(i int, name, env string) {
			defer wg.Done()
			svc[i] = probe(ctx, name, env)
		}(i, s.name, s.env)
	}
	ans := envOr("TOSSI_ANAF_NAMESPACE", "tossi-anaf")
	agents := []gin.H{}
	pods, err := listPods(ctx, ans)
	if err != nil {
		out["agents_error"] = err.Error()
	}
	for _, p := range pods {
		v := view(p)
		agents = append(agents, gin.H{"agent": workloadOfDeploy(p), "pod": v})
	}
	sort.Slice(agents, func(i, j int) bool { return agents[i]["agent"].(string) < agents[j]["agent"].(string) })
	wg.Wait()
	out["services"] = svc
	out["agents"] = agents
	out["agents_namespace"] = ans
	return out
}

// workloadOfDeploy: an agent's Deployment name (cu-agent-192-168-1-113-6bd588bc76-dcnjf -> cu-agent-192-168-1-113).
func workloadOfDeploy(p k8sPod) string {
	parts := strings.Split(p.Metadata.Name, "-")
	if len(parts) > 2 {
		return strings.Join(parts[:len(parts)-2], "-")
	}
	return p.Metadata.Name
}

// ---- routes -----------------------------------------------------------------------------------------------------------

type cached struct {
	mu  sync.Mutex
	at  time.Time
	val gin.H
}

func (c *cached) get(ttl time.Duration, f func(context.Context) gin.H) gin.H {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.val != nil && time.Since(c.at) < ttl {
		return c.val
	}
	ctx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
	defer cancel()
	c.val, c.at = f(ctx), time.Now()
	return c.val
}

var coreCache, frameworkCache cached

// AddCoreStatus serves the NMS's own core and framework views (any signed-in user; GET only).
func AddCoreStatus(engine *gin.Engine, middlewares ...gin.HandlerFunc) {
	core := append(append([]gin.HandlerFunc{}, middlewares...), func(c *gin.Context) {
		c.JSON(http.StatusOK, coreCache.get(5*time.Second, coreStatus))
	})
	fw := append(append([]gin.HandlerFunc{}, middlewares...), func(c *gin.Context) {
		c.JSON(http.StatusOK, frameworkCache.get(5*time.Second, frameworkStatus))
	})
	engine.GET("/api/core/status", core...)
	engine.GET("/api/framework/status", fw...)
}
