// SPDX-FileCopyrightText: 2026 coRAN LABS Private Limited
// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

package webui_service

import (
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"errors"
	"fmt"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"gopkg.in/yaml.v2"
)

var (
	clusterServiceAccountDir = "/var/run/secrets/kubernetes.io/serviceaccount"
	clusterAdminConf         = "/etc/kubernetes/admin.conf"
	errClusterExec           = errors.New("exec plugin")
	errClusterNone           = errors.New("the NMS has no access to the cluster: run it in the cluster, or where kubectl works for its user")
)

type clusterConn struct {
	source   string
	base     string
	token    string
	insecure bool
	client   *http.Client
}

type kubeConfig struct {
	CurrentContext string `yaml:"current-context"`
	Clusters       []struct {
		Name    string `yaml:"name"`
		Cluster struct {
			Server   string `yaml:"server"`
			CAData   string `yaml:"certificate-authority-data"`
			CA       string `yaml:"certificate-authority"`
			Insecure bool   `yaml:"insecure-skip-tls-verify"`
		} `yaml:"cluster"`
	} `yaml:"clusters"`
	Users []struct {
		Name string   `yaml:"name"`
		User kubeUser `yaml:"user"`
	} `yaml:"users"`
	Contexts []struct {
		Name    string `yaml:"name"`
		Context struct {
			Cluster string `yaml:"cluster"`
			User    string `yaml:"user"`
		} `yaml:"context"`
	} `yaml:"contexts"`
}

type kubeUser struct {
	Token        string      `yaml:"token"`
	TokenFile    string      `yaml:"tokenFile"`
	CertData     string      `yaml:"client-certificate-data"`
	KeyData      string      `yaml:"client-key-data"`
	Cert         string      `yaml:"client-certificate"`
	Key          string      `yaml:"client-key"`
	Exec         interface{} `yaml:"exec"`
	AuthProvider interface{} `yaml:"auth-provider"`
}

func clusterTLS(ca []byte, insecure bool, certs []tls.Certificate) (*tls.Config, error) {
	cfg := &tls.Config{MinVersion: tls.VersionTLS12, InsecureSkipVerify: insecure, Certificates: certs}
	if len(ca) > 0 {
		pool := x509.NewCertPool()
		if !pool.AppendCertsFromPEM(ca) {
			return nil, errors.New("the CA is not a PEM certificate")
		}
		cfg.RootCAs = pool
	}
	return cfg, nil
}

func clusterBuild(source, base, token string, cfg *tls.Config, insecure bool) (*clusterConn, error) {
	if err := clusterCheck(base); err != nil {
		return nil, err
	}
	transport := &http.Transport{
		DialContext:           (&net.Dialer{Timeout: 5 * time.Second, KeepAlive: 30 * time.Second}).DialContext,
		TLSClientConfig:       cfg,
		TLSHandshakeTimeout:   5 * time.Second,
		ResponseHeaderTimeout: 15 * time.Second,
		IdleConnTimeout:       90 * time.Second,
		MaxIdleConnsPerHost:   8,
	}
	client := &http.Client{Transport: transport, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	return &clusterConn{source: source, base: base, token: token, insecure: insecure, client: client}, nil
}

func clusterFiles(source, base, tokenFile, caFile string) (*clusterConn, error) {
	if err := clusterCheck(base); err != nil {
		return nil, err
	}
	var token string
	var ca []byte
	var err error
	if tokenFile != "" {
		b, err := os.ReadFile(tokenFile)
		if err != nil {
			return nil, err
		}
		token = strings.TrimSpace(string(b))
	}
	if caFile != "" {
		if ca, err = os.ReadFile(caFile); err != nil {
			return nil, err
		}
	}
	cfg, err := clusterTLS(ca, false, nil)
	if err != nil {
		return nil, err
	}
	return clusterBuild(source, base, token, cfg, false)
}

func resolveCluster() (*clusterConn, error) {
	if base := strings.TrimRight(os.Getenv("TOSSI_KUBE_URL"), "/"); base != "" {
		conn, err := clusterFiles("TOSSI_KUBE_URL", base, os.Getenv("TOSSI_KUBE_TOKEN_FILE"), os.Getenv("TOSSI_KUBE_CA_FILE"))
		if err != nil {
			return nil, fmt.Errorf("the cluster connection is not valid: %w", err)
		}
		return conn, nil
	}
	token := filepath.Join(clusterServiceAccountDir, "token")
	if host := os.Getenv("KUBERNETES_SERVICE_HOST"); host != "" {
		if _, err := os.ReadFile(token); err == nil {
			base := "https://" + net.JoinHostPort(host, os.Getenv("KUBERNETES_SERVICE_PORT"))
			conn, err := clusterFiles("in-cluster", base, token, filepath.Join(clusterServiceAccountDir, "ca.crt"))
			if err != nil {
				return nil, fmt.Errorf("the cluster connection is not valid: %w", err)
			}
			return conn, nil
		}
	}
	return clusterKubeconfig()
}

func clusterKubeconfig() (*clusterConn, error) {
	paths := []string{os.Getenv("TOSSI_KUBECONFIG")}
	if list := filepath.SplitList(os.Getenv("KUBECONFIG")); len(list) > 0 {
		paths = append(paths, list[0])
	}
	if home := os.Getenv("HOME"); home != "" {
		paths = append(paths, filepath.Join(home, ".kube", "config"))
	}
	for _, path := range append(paths, clusterAdminConf) {
		if path == "" {
			continue
		}
		raw, err := os.ReadFile(path)
		if err != nil {
			continue
		}
		conn, err := clusterFromKubeconfig(path, raw)
		if errors.Is(err, errClusterExec) {
			return nil, fmt.Errorf("the kubeconfig %s needs an exec plugin, which the NMS does not run", path)
		}
		if err != nil {
			return nil, fmt.Errorf("the kubeconfig %s is not valid: %w", path, err)
		}
		return conn, nil
	}
	return nil, errClusterNone
}

func kubeData(dir, b64, file string) ([]byte, error) {
	if b64 != "" {
		return base64.StdEncoding.DecodeString(b64)
	}
	if file == "" {
		return nil, nil
	}
	if !filepath.IsAbs(file) {
		file = filepath.Join(dir, file)
	}
	return os.ReadFile(file)
}

func kubeCredentials(dir string, u kubeUser) (string, []tls.Certificate, error) {
	if u.Exec != nil || u.AuthProvider != nil {
		return "", nil, errClusterExec
	}
	token := u.Token
	if u.TokenFile != "" {
		b, err := kubeData(dir, "", u.TokenFile)
		if err != nil {
			return "", nil, err
		}
		token = strings.TrimSpace(string(b))
	}
	cert, err := kubeData(dir, u.CertData, u.Cert)
	if err != nil {
		return "", nil, err
	}
	key, err := kubeData(dir, u.KeyData, u.Key)
	if err != nil || len(cert) == 0 && len(key) == 0 {
		return token, nil, err
	}
	pair, err := tls.X509KeyPair(cert, key)
	return token, []tls.Certificate{pair}, err
}

func clusterFromKubeconfig(path string, raw []byte) (*clusterConn, error) {
	var kc kubeConfig
	if err := yaml.Unmarshal(raw, &kc); err != nil {
		return nil, err
	}
	var cluster, user string
	for _, c := range kc.Contexts {
		if c.Name == kc.CurrentContext {
			cluster, user = c.Context.Cluster, c.Context.User
		}
	}
	dir := filepath.Dir(path)
	for _, c := range kc.Clusters {
		if c.Name != cluster {
			continue
		}
		var cred kubeUser
		for _, u := range kc.Users {
			if u.Name == user {
				cred = u.User
			}
		}
		token, certs, err := kubeCredentials(dir, cred)
		if err != nil {
			return nil, err
		}
		ca, err := kubeData(dir, c.Cluster.CAData, c.Cluster.CA)
		if err != nil {
			return nil, err
		}
		cfg, err := clusterTLS(ca, c.Cluster.Insecure, certs)
		if err != nil {
			return nil, err
		}
		return clusterBuild("kubeconfig "+path, strings.TrimRight(c.Cluster.Server, "/"), token, cfg, c.Cluster.Insecure)
	}
	return nil, errors.New("the current context names no cluster")
}
