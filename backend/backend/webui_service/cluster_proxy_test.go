// SPDX-FileCopyrightText: 2026 coRAN LABS Private Limited
// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

package webui_service

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/base64"
	"encoding/pem"
	"fmt"
	"io"
	"math/big"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
)

func clusterUpstream(t *testing.T) *httptest.Server {
	up := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, r.Method+" "+r.URL.Path+"?"+r.URL.RawQuery+" accept="+r.Header.Get("Accept")+" auth="+r.Header.Get("Authorization")+" cookie="+r.Header.Get("Cookie"))
	}))
	t.Cleanup(up.Close)
	return up
}

func clusterRouterFor(t *testing.T, target string) *httptest.Server {
	dir := clusterIsolate(t)
	token, ca := filepath.Join(dir, "token"), filepath.Join(dir, "ca.crt")
	if err := os.WriteFile(token, []byte("kube-token\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if clusterServers[target] != nil {
		cert := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: clusterCert(t, target)})
		if err := os.WriteFile(ca, cert, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	t.Setenv("TOSSI_KUBE_URL", target)
	t.Setenv("TOSSI_KUBE_TOKEN_FILE", token)
	t.Setenv("TOSSI_KUBE_CA_FILE", ca)
	return clusterServe(t)
}

func clusterIsolate(t *testing.T) string {
	dir := t.TempDir()
	adminConf, saDir := clusterAdminConf, clusterServiceAccountDir
	clusterAdminConf, clusterServiceAccountDir = filepath.Join(dir, "admin.conf"), filepath.Join(dir, "sa")
	t.Cleanup(func() { clusterAdminConf, clusterServiceAccountDir = adminConf, saDir })
	for _, k := range []string{"TOSSI_KUBE_URL", "TOSSI_KUBE_TOKEN_FILE", "TOSSI_KUBE_CA_FILE", "TOSSI_KUBECONFIG", "KUBECONFIG", "KUBERNETES_SERVICE_HOST", "KUBERNETES_SERVICE_PORT"} {
		t.Setenv(k, "")
	}
	t.Setenv("HOME", dir)
	return dir
}

func clusterServe(t *testing.T) *httptest.Server {
	gin.SetMode(gin.TestMode)
	r := gin.New()
	AddClusterProxy(r)
	srv := httptest.NewServer(r)
	t.Cleanup(srv.Close)
	return srv
}

func clusterCert(t *testing.T, target string) []byte {
	return clusterServers[target].Certificate().Raw
}

var clusterServers = map[string]*httptest.Server{}

func clusterStart(t *testing.T) *httptest.Server {
	up := clusterUpstream(t)
	clusterServers[up.URL] = up
	return clusterRouterFor(t, up.URL)
}

func clusterDo(t *testing.T, method, url string, header map[string]string) (int, string) {
	req, _ := http.NewRequest(method, url, nil)
	for k, v := range header {
		req.Header.Set(k, v)
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	b, _ := io.ReadAll(res.Body)
	return res.StatusCode, string(b)
}

func TestClusterRefusesAnythingButGet(t *testing.T) {
	srv := clusterStart(t)
	code, got := clusterDo(t, http.MethodPost, srv.URL+"/api/cluster/api/v1/nodes", nil)
	if code != http.StatusMethodNotAllowed || !strings.Contains(got, "read only") {
		t.Fatalf("POST: %d %q", code, got)
	}
}

func TestClusterAnswers404OutsideTheAllowlist(t *testing.T) {
	srv := clusterStart(t)
	for _, p := range []string{
		"/api/v1/secrets",
		"/api/v1/namespaces/kube-system/secrets",
		"/api/v1/namespaces/nonrtric/services/other:8081/proxy/x",
		"/api/v1/namespaces/nonrtric/services/rappmanager:8080/proxy/../../x",
		"/api/v1/namespaces/default/services/rappmanager:8080/proxy/x",
		"/api/v1/namespaces/nonrtric/services/rappmanager:8080/proxy/%2e%2e/x",
		"/api/v1/namespaces/nonrtric/services/policymanagementservice:8081/proxy/actuator/heapdump",
		"/api/v1/namespaces/nonrtric/services/policymanagementservice:8081/proxy/a1-policy/v2/rics/../x",
		"/api/v1/namespaces/nonrtric/services/policymanagementservice:8081/proxy/a1-policy/v2/rics/x",
		"/api/v1/namespaces/ricplt/services/service-ricplt-a1mediator-http:10000/proxy/a1mediator/healthcheck",
		"/apis/apps/v1/namespaces/x/deployments/y",
		"/api/v1/namespaces/ricplt/services/r4-infrastructure-prometheus-server:80/proxy/api/v1/admin/tsdb/snapshot",
		"/api/v1/namespaces/ricplt/services/r4-infrastructure-prometheus-server:80/proxy/graph",
	} {
		code, got := clusterDo(t, http.MethodGet, srv.URL+"/api/cluster"+p, nil)
		if code != http.StatusNotFound || !strings.Contains(got, "not readable through the NMS") {
			t.Fatalf("%s: %d %q", p, code, got)
		}
	}
}

func TestClusterPodsAreAlwaysATableWithoutObjects(t *testing.T) {
	srv := clusterStart(t)
	code, got := clusterDo(t, http.MethodGet, srv.URL+"/api/cluster/api/v1/namespaces/ricplt/pods?includeObject=Object&limit=5", map[string]string{"Accept": "application/json"})
	want := "GET /api/v1/namespaces/ricplt/pods?includeObject=None&limit=5 accept=application/json;as=Table;v=v1;g=meta.k8s.io"
	if code != http.StatusOK || !strings.HasPrefix(got, want) {
		t.Fatalf("%d %q, want prefix %q", code, got, want)
	}
}

func TestClusterGetsItsOwnBearerAndNoClientCredentials(t *testing.T) {
	srv := clusterStart(t)
	code, got := clusterDo(t, http.MethodGet, srv.URL+"/api/cluster/api/v1/nodes?limit=1", map[string]string{"Authorization": "Bearer nms-user", "Cookie": "user_token=nms"})
	want := "GET /api/v1/nodes?limit=1 accept=application/json auth=Bearer kube-token cookie="
	if code != http.StatusOK || got != want {
		t.Fatalf("%d %q, want %q", code, got, want)
	}
}

func TestClusterNotConfiguredAnswers503(t *testing.T) {
	srv := clusterRouterFor(t, "")
	code, got := clusterDo(t, http.MethodGet, srv.URL+"/api/cluster/api/v1/nodes", nil)
	if code != http.StatusServiceUnavailable || !strings.Contains(got, "the NMS has no access to the cluster") {
		t.Fatalf("%d %q", code, got)
	}
}

func TestClusterForwardsAnAllowedServicePath(t *testing.T) {
	srv := clusterStart(t)
	code, got := clusterDo(t, http.MethodGet, srv.URL+"/api/cluster/api/v1/namespaces/nonrtric/services/policymanagementservice:8081/proxy/a1-policy/v2/rics", nil)
	if code != http.StatusOK || !strings.HasPrefix(got, "GET /api/v1/namespaces/nonrtric/services/policymanagementservice:8081/proxy/a1-policy/v2/rics?") {
		t.Fatalf("%d %q", code, got)
	}
}

func TestClusterStripsWatchAndFollow(t *testing.T) {
	srv := clusterStart(t)
	code, got := clusterDo(t, http.MethodGet, srv.URL+"/api/cluster/api/v1/nodes?watch=true&follow=true&limit=1", nil)
	if code != http.StatusOK || !strings.HasPrefix(got, "GET /api/v1/nodes?limit=1 ") {
		t.Fatalf("%d %q", code, got)
	}
}

func TestClusterRefusesClearTextAwayFromLoopback(t *testing.T) {
	srv := clusterRouterFor(t, "http://10.0.0.1:6443")
	code, got := clusterDo(t, http.MethodGet, srv.URL+"/api/cluster/api/v1/nodes", nil)
	if code != http.StatusServiceUnavailable || !strings.Contains(got, "the cluster connection is not valid: the URL must be https") {
		t.Fatalf("%d %q", code, got)
	}
}

func clusterPair(t *testing.T) (certPEM, keyPEM []byte) {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	tpl := &x509.Certificate{
		SerialNumber: big.NewInt(1),
		Subject:      pkix.Name{CommonName: "nms-test"},
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().Add(time.Hour),
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageClientAuth},
	}
	der, err := x509.CreateCertificate(rand.Reader, tpl, tpl, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	keyDER, err := x509.MarshalPKCS8PrivateKey(key)
	if err != nil {
		t.Fatal(err)
	}
	return pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}), pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: keyDER})
}

func writeKubeconfig(t *testing.T, path string, up *httptest.Server, user string) {
	ca := base64.StdEncoding.EncodeToString(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: up.Certificate().Raw}))
	doc := fmt.Sprintf(`apiVersion: v1
kind: Config
current-context: c
contexts:
- name: c
  context: {cluster: k, user: u}
- name: other
  context: {cluster: nope, user: nope}
clusters:
- name: k
  cluster: {server: %s, certificate-authority-data: %s}
users:
- name: u
  user: %s
`, up.URL, ca, user)
	if err := os.WriteFile(path, []byte(doc), 0o600); err != nil {
		t.Fatal(err)
	}
}

func clusterNodes(t *testing.T, srv *httptest.Server) (int, string) {
	return clusterDo(t, http.MethodGet, srv.URL+"/api/cluster/api/v1/nodes", nil)
}

func TestClusterKubeconfigWithAToken(t *testing.T) {
	dir := clusterIsolate(t)
	up := clusterUpstream(t)
	writeKubeconfig(t, filepath.Join(dir, "cfg"), up, "{token: from-kubeconfig}")
	t.Setenv("KUBECONFIG", filepath.Join(dir, "cfg")+":"+filepath.Join(dir, "unused"))
	code, got := clusterNodes(t, clusterServe(t))
	if code != http.StatusOK || !strings.Contains(got, "auth=Bearer from-kubeconfig") {
		t.Fatalf("%d %q", code, got)
	}
}

func TestClusterKubeconfigWithAClientCertificate(t *testing.T) {
	dir := clusterIsolate(t)
	up := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, "cn="+r.TLS.PeerCertificates[0].Subject.CommonName+" auth="+r.Header.Get("Authorization"))
	}))
	up.TLS = &tls.Config{ClientAuth: tls.RequireAnyClientCert}
	up.StartTLS()
	t.Cleanup(up.Close)
	cert, key := clusterPair(t)
	b64 := base64.StdEncoding.EncodeToString
	writeKubeconfig(t, filepath.Join(dir, ".kube-admin"), up, "{client-certificate-data: "+b64(cert)+", client-key-data: "+b64(key)+"}")
	t.Setenv("TOSSI_KUBECONFIG", filepath.Join(dir, ".kube-admin"))
	code, got := clusterNodes(t, clusterServe(t))
	if code != http.StatusOK || got != "cn=nms-test auth=" {
		t.Fatalf("%d %q", code, got)
	}
}

func TestClusterKubeconfigWithClientCertificateFiles(t *testing.T) {
	dir := clusterIsolate(t)
	up := clusterUpstream(t)
	cert, key := clusterPair(t)
	for name, b := range map[string][]byte{"c.crt": cert, "c.key": key} {
		if err := os.WriteFile(filepath.Join(dir, name), b, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	writeKubeconfig(t, filepath.Join(dir, "admin.conf"), up, "{client-certificate: c.crt, client-key: c.key}")
	code, got := clusterNodes(t, clusterServe(t))
	if code != http.StatusOK || !strings.HasPrefix(got, "GET /api/v1/nodes") {
		t.Fatalf("%d %q", code, got)
	}
}

func TestClusterKubeconfigWithAnExecPluginAnswers503(t *testing.T) {
	dir := clusterIsolate(t)
	writeKubeconfig(t, filepath.Join(dir, "cfg"), clusterUpstream(t), "{exec: {command: tool}}")
	t.Setenv("TOSSI_KUBECONFIG", filepath.Join(dir, "cfg"))
	code, got := clusterNodes(t, clusterServe(t))
	want := "the kubeconfig " + filepath.Join(dir, "cfg") + " needs an exec plugin, which the NMS does not run"
	if code != http.StatusServiceUnavailable || !strings.Contains(got, want) {
		t.Fatalf("%d %q", code, got)
	}
}

func TestClusterDiscoveryOrder(t *testing.T) {
	dir := clusterIsolate(t)
	up := clusterUpstream(t)
	write := func(path, token string) {
		if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
			t.Fatal(err)
		}
		writeKubeconfig(t, path, up, "{token: "+token+"}")
	}
	write(clusterAdminConf, "admin")
	if _, got := clusterNodes(t, clusterServe(t)); !strings.Contains(got, "auth=Bearer admin") {
		t.Fatalf("admin.conf: %q", got)
	}
	write(filepath.Join(dir, ".kube", "config"), "home")
	if _, got := clusterNodes(t, clusterServe(t)); !strings.Contains(got, "auth=Bearer home") {
		t.Fatalf("home: %q", got)
	}
	write(filepath.Join(dir, "env"), "env")
	t.Setenv("KUBECONFIG", filepath.Join(dir, "env"))
	if _, got := clusterNodes(t, clusterServe(t)); !strings.Contains(got, "auth=Bearer env") {
		t.Fatalf("KUBECONFIG: %q", got)
	}
	write(filepath.Join(dir, "own"), "own")
	t.Setenv("TOSSI_KUBECONFIG", filepath.Join(dir, "own"))
	if _, got := clusterNodes(t, clusterServe(t)); !strings.Contains(got, "auth=Bearer own") {
		t.Fatalf("TOSSI_KUBECONFIG: %q", got)
	}
	host, port, _ := strings.Cut(strings.TrimPrefix(up.URL, "https://"), ":")
	if err := os.MkdirAll(clusterServiceAccountDir, 0o700); err != nil {
		t.Fatal(err)
	}
	ca := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: up.Certificate().Raw})
	for name, b := range map[string][]byte{"token": []byte("pod\n"), "ca.crt": ca} {
		if err := os.WriteFile(filepath.Join(clusterServiceAccountDir, name), b, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	t.Setenv("KUBERNETES_SERVICE_HOST", host)
	t.Setenv("KUBERNETES_SERVICE_PORT", port)
	if _, got := clusterNodes(t, clusterServe(t)); !strings.Contains(got, "auth=Bearer pod") {
		t.Fatalf("in-cluster: %q", got)
	}
	t.Setenv("TOSSI_KUBE_URL", up.URL)
	t.Setenv("TOSSI_KUBE_TOKEN_FILE", filepath.Join(dir, "tok"))
	if err := os.WriteFile(filepath.Join(dir, "tok"), []byte("explicit"), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("TOSSI_KUBE_CA_FILE", filepath.Join(clusterServiceAccountDir, "ca.crt"))
	if _, got := clusterNodes(t, clusterServe(t)); !strings.Contains(got, "auth=Bearer explicit") {
		t.Fatalf("explicit: %q", got)
	}
}

func TestClusterDeploymentsAreAlwaysATableWithoutObjects(t *testing.T) {
	srv := clusterStart(t)
	code, got := clusterDo(t, http.MethodGet, srv.URL+"/api/cluster/apis/apps/v1/namespaces/tossi-unms/deployments?includeObject=Object", map[string]string{"Accept": "application/json"})
	want := "GET /apis/apps/v1/namespaces/tossi-unms/deployments?includeObject=None accept=application/json;as=Table;v=v1;g=meta.k8s.io"
	if code != http.StatusOK || !strings.HasPrefix(got, want) {
		t.Fatalf("%d %q, want prefix %q", code, got, want)
	}
}

const clusterProm = "/api/cluster/api/v1/namespaces/ricplt/services/r4-infrastructure-prometheus-server:80/proxy/api/v1/"

func TestClusterForwardsOnlyTheUsageQueries(t *testing.T) {
	srv := clusterStart(t)
	for q := range clusterInstant {
		code, got := clusterDo(t, http.MethodGet, srv.URL+clusterProm+"query?timeout=1h&limit=9&query="+url.QueryEscape(q), nil)
		want := "GET " + strings.TrimPrefix(clusterProm, "/api/cluster") + "query?query=" + url.QueryEscape(q) + " "
		if code != http.StatusOK || !strings.HasPrefix(got, want) {
			t.Fatalf("%d %q, want prefix %q", code, got, want)
		}
	}
}

func TestClusterRefusesOtherPrometheusRequests(t *testing.T) {
	srv := clusterStart(t)
	cpu := url.QueryEscape(clusterCPU)
	for _, p := range []string{
		"query?query=up",
		"query",
		"query_range?query=up&start=1&end=2&step=60",
		"query_range?query=" + cpu + "&start=0&end=3601&step=60",
		"query_range?query=" + cpu + "&start=0&end=3600&step=30",
		"query_range?query=" + cpu + "&start=10&end=0&step=60",
		"query_range?query=" + cpu + "&start=a&end=b&step=60",
		"query_range?query=" + cpu + "&start=0&end=60",
	} {
		code, got := clusterDo(t, http.MethodGet, srv.URL+clusterProm+p, nil)
		if code != http.StatusNotFound || !strings.Contains(got, "not readable through the NMS") {
			t.Fatalf("%s: %d %q", p, code, got)
		}
	}
}

func TestClusterForwardsTheCPURangeWithoutExtraParameters(t *testing.T) {
	srv := clusterStart(t)
	code, got := clusterDo(t, http.MethodGet, srv.URL+clusterProm+"query_range?lookback_delta=9h&step=120&end=3600&start=0&query="+url.QueryEscape(clusterCPU), nil)
	want := "GET " + strings.TrimPrefix(clusterProm, "/api/cluster") + "query_range?end=3600&query=" + url.QueryEscape(clusterCPU) + "&start=0&step=120 "
	if code != http.StatusOK || !strings.HasPrefix(got, want) {
		t.Fatalf("%d %q, want prefix %q", code, got, want)
	}
}

func TestClusterDeploymentsOutsideTheUnmsNamespaceAre404(t *testing.T) {
	srv := clusterStart(t)
	code, _ := clusterDo(t, http.MethodGet, srv.URL+"/api/cluster/apis/apps/v1/namespaces/ricplt/deployments", nil)
	if code != http.StatusNotFound {
		t.Fatalf("%d", code)
	}
}
