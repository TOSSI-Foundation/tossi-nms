// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

package webui_service

// GET /api/nms/host: the machine this NMS runs on, so the Servers page can mark it (any signed-in user). In order:
//  1. NODE_IP (and NODE_NAME) set by the install, e.g. from the Kubernetes downward API (status.hostIP, spec.nodeName);
//  2. in a pod: its own pod's node and host address, from the Kubernetes API (the NMS role lists pods);
//  3. on a cluster node itself (the NMS reaches the cluster with kubectl's config): the node named as this machine.
// Otherwise the address is empty, with why, and the page marks no server. The namespace is the NMS's own, so the page
// can name the stack the agents find there.

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
)

var (
	nmsHostCache   cached
	nmsHostCluster = &clusterResolver{}
)

type kubeItem struct {
	Metadata struct {
		Name      string `json:"name"`
		Namespace string `json:"namespace"`
	} `json:"metadata"`
	Spec struct {
		NodeName string `json:"nodeName"`
	} `json:"spec"`
	Status struct {
		HostIP    string `json:"hostIP"`
		Addresses []struct {
			Type    string `json:"type"`
			Address string `json:"address"`
		} `json:"addresses"`
	} `json:"status"`
}

// kubeList reads one list from the Kubernetes API, filtered to the object named name.
func kubeList(ctx context.Context, conn *clusterConn, path, name string) ([]kubeItem, error) {
	q := url.Values{"fieldSelector": {"metadata.name=" + name}}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, conn.base+path+"?"+q.Encode(), nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/json")
	if conn.token != "" {
		req.Header.Set("Authorization", "Bearer "+conn.token)
	}
	res, err := conn.client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("the Kubernetes API is not answering")
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("the Kubernetes API answered %d", res.StatusCode)
	}
	var v struct {
		Items []kubeItem `json:"items"`
	}
	if err := json.NewDecoder(res.Body).Decode(&v); err != nil {
		return nil, fmt.Errorf("the Kubernetes API sent an answer that is not JSON")
	}
	return v.Items, nil
}

func nmsHost(ctx context.Context) gin.H {
	name, _ := os.Hostname()
	ns := strings.TrimSpace(os.Getenv("POD_NAMESPACE"))
	if ns == "" {
		if b, err := os.ReadFile(filepath.Join(clusterServiceAccountDir, "namespace")); err == nil {
			ns = strings.TrimSpace(string(b))
		}
	}
	at := time.Now().UTC().Format(time.RFC3339)
	if ip := strings.TrimSpace(os.Getenv("NODE_IP")); net.ParseIP(ip) != nil {
		return gin.H{"address": ip, "node": os.Getenv("NODE_NAME"), "namespace": ns, "how": "install", "at": at}
	}
	if name == "" {
		return gin.H{"address": "", "namespace": ns, "why": "the NMS cannot read its own machine name", "at": at}
	}
	conn, err := nmsHostCluster.get()
	if err != nil {
		return gin.H{"address": "", "namespace": ns, "why": err.Error(), "at": at}
	}
	// in a pod, its name is the machine name: the pod says which node it runs on (one pod, else it is not ours)
	podPath := "/api/v1/pods"
	if ns != "" {
		podPath = "/api/v1/namespaces/" + url.PathEscape(ns) + "/pods"
	}
	pods, err := kubeList(ctx, conn, podPath, name)
	if err == nil && len(pods) == 1 && net.ParseIP(pods[0].Status.HostIP) != nil {
		return gin.H{"address": pods[0].Status.HostIP, "node": pods[0].Spec.NodeName, "namespace": pods[0].Metadata.Namespace, "how": "pod", "at": at}
	}
	// not in a pod: this machine is a node of the cluster, named as the machine
	nodes, nerr := kubeList(ctx, conn, "/api/v1/nodes", strings.ToLower(name))
	if nerr == nil && len(nodes) == 1 {
		for _, a := range nodes[0].Status.Addresses {
			if a.Type == "InternalIP" && net.ParseIP(a.Address) != nil {
				return gin.H{"address": a.Address, "node": nodes[0].Metadata.Name, "namespace": ns, "how": "node", "at": at}
			}
		}
	}
	why := "no pod or node named " + name + " in the cluster"
	if err != nil {
		why = err.Error()
	}
	return gin.H{"address": "", "namespace": ns, "why": why, "at": at}
}

// AddNmsHost serves GET /api/nms/host (any signed-in user). The machine does not change while the NMS runs, so the
// answer is kept for a minute.
func AddNmsHost(engine *gin.Engine, middlewares ...gin.HandlerFunc) {
	h := append(append([]gin.HandlerFunc{}, middlewares...), func(c *gin.Context) {
		c.JSON(http.StatusOK, nmsHostCache.get(time.Minute, nmsHost))
	})
	engine.GET("/api/nms/host", h...)
}
