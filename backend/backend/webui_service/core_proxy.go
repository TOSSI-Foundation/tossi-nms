// SPDX-FileCopyrightText: 2026 coRAN LABS Private Limited
// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

package webui_service

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/TOSSI-Foundation/tossi-nms/backend/logger"
	"github.com/gin-gonic/gin"
)

// CoreHeader names the TossiCore a configuration call is for: a server's name
// from the deploy agent's targets. Without it the call is this NMS's own.
const CoreHeader = "X-Tossi-Core"

var coreName = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,62}$`)

// Every TossiCore has its own NMS, its configuration server, on this port of
// its server (the deploy agent writes the PLMN, slice and subscribers there).
func corePort() string {
	if p := os.Getenv("TOSSI_CORE_NMS_PORT"); p != "" {
		return p
	}
	return "5002"
}

type coreProxy struct {
	deployURL, deployToken, user, password string
	client                                 *http.Client
	mu                                     sync.Mutex
	tokens                                 map[string]string // core NMS address -> its token
	where                                  map[string]string // core name -> its NMS address
	whereAt                                time.Time
}

// CoreForward sends the configuration calls (subscribers, device groups,
// network slices, gNB and UPF inventory) to the NMS of the TossiCore the
// caller picked (CoreHeader), signed in with this NMS's service account
// (TOSSI_NMS_USER / TOSSI_NMS_PASSWORD, the account the deploy agent made
// there), and passes the answer back unchanged. It runs after the caller's own
// sign-in check, so the caller's rights are the same as on this NMS.
func CoreForward() gin.HandlerFunc {
	p := &coreProxy{
		deployURL:   strings.TrimRight(os.Getenv("TOSSI_DEPLOY_URL"), "/"),
		deployToken: os.Getenv("TOSSI_DEPLOY_TOKEN"),
		user:        os.Getenv("TOSSI_NMS_USER"),
		password:    os.Getenv("TOSSI_NMS_PASSWORD"),
		client:      &http.Client{Timeout: 30 * time.Second},
		tokens:      map[string]string{},
	}
	return func(c *gin.Context) {
		name := c.GetHeader(CoreHeader)
		if name == "" || c.IsAborted() {
			c.Next()
			return
		}
		c.Abort()
		if !coreName.MatchString(name) {
			c.JSON(http.StatusBadRequest, gin.H{"error": "not a server name: " + CoreHeader})
			return
		}
		if p.deployURL == "" || p.user == "" {
			c.JSON(http.StatusServiceUnavailable, gin.H{"error": "this NMS is not linked to the deploy agent, so it cannot reach TossiCore on " + name})
			return
		}
		base, err := p.address(name)
		if err != nil {
			c.JSON(http.StatusNotFound, gin.H{"error": err.Error()})
			return
		}
		body, err := io.ReadAll(io.LimitReader(c.Request.Body, 8<<20))
		if err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "the request could not be read"})
			return
		}
		res, err := p.send(base, c.Request, body, false)
		if err == nil && res.StatusCode == http.StatusUnauthorized {
			res.Body.Close()
			res, err = p.send(base, c.Request, body, true) // its token expired: sign in again, once
		}
		if err != nil {
			logger.WebUILog.Warnw("TossiCore NMS proxy failed", "target", name, "error", err)
			c.JSON(http.StatusBadGateway, gin.H{"error": fmt.Sprintf("the NMS of TossiCore on %s does not answer", name)})
			return
		}
		defer res.Body.Close()
		out, _ := io.ReadAll(io.LimitReader(res.Body, 32<<20))
		c.Data(res.StatusCode, res.Header.Get("Content-Type"), out)
	}
}

// address is where the NMS of TossiCore on `name` answers, from the deploy
// agent's targets (kept for 30 s); only a server TossiCore is deployed on.
func (p *coreProxy) address(name string) (string, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if time.Since(p.whereAt) > 30*time.Second || p.where[name] == "" {
		req, _ := http.NewRequest(http.MethodGet, p.deployURL+"/api/deploy/targets", nil)
		req.Header.Set("Authorization", "Bearer "+p.deployToken)
		res, err := p.client.Do(req)
		if err != nil {
			return "", fmt.Errorf("the deploy agent does not answer")
		}
		defer res.Body.Close()
		var got struct {
			Targets []struct {
				Name     string `json:"name"`
				Address  string `json:"address"`
				Deployed bool   `json:"deployed"`
			} `json:"targets"`
		}
		if err := json.NewDecoder(res.Body).Decode(&got); err != nil {
			return "", fmt.Errorf("the deploy agent's answer could not be read")
		}
		p.where, p.whereAt = map[string]string{}, time.Now()
		for _, t := range got.Targets {
			if t.Deployed && t.Address != "" {
				p.where[t.Name] = "http://" + t.Address + ":" + corePort()
			}
		}
	}
	if a := p.where[name]; a != "" {
		return a, nil
	}
	return "", fmt.Errorf("TossiCore is not deployed on %s", name)
}

func (p *coreProxy) send(base string, in *http.Request, body []byte, fresh bool) (*http.Response, error) {
	token, err := p.token(base, fresh)
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequest(in.Method, base+in.URL.RequestURI(), bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	if ct := in.Header.Get("Content-Type"); ct != "" {
		req.Header.Set("Content-Type", ct)
	}
	req.Header.Set("Authorization", "Bearer "+token)
	return p.client.Do(req)
}

// token signs in to a core's NMS with the service account (kept until it is refused).
func (p *coreProxy) token(base string, fresh bool) (string, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if t := p.tokens[base]; t != "" && !fresh {
		return t, nil
	}
	cred, _ := json.Marshal(map[string]string{"username": p.user, "password": p.password})
	res, err := p.client.Post(base+"/login", "application/json", bytes.NewReader(cred))
	if err != nil {
		return "", err
	}
	defer res.Body.Close()
	var got struct {
		Token string `json:"token"`
	}
	if res.StatusCode != http.StatusOK || json.NewDecoder(res.Body).Decode(&got) != nil || got.Token == "" {
		return "", fmt.Errorf("sign-in refused (%d)", res.StatusCode)
	}
	p.tokens[base] = got.Token
	return got.Token, nil
}
