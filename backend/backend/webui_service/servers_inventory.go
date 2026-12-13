// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

package webui_service

// The servers TOSSI manages (address, SSH login, the stacks watched there) are kept HERE, in the NMS's own database: the
// NMS is their system of record (operator 2026-12-06: "you are using the agents as the backend"). Adding, connecting and
// removing a server work with no TOSSI Agent running: the record is the NMS's, and the one-time install of TOSSI's SSH
// key on a server is the deploy agent's (a service on the host, always there). The deploy agent and the agents read this
// list (GET /api/internal/servers, each with the token it already has); the agents add live health on top, which the
// Servers page shows when they answer. The servers the agents knew before are imported once.

import (
	"bytes"
	"context"
	"crypto/subtle"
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
	"github.com/TOSSI-Foundation/tossi-nms/dbadapter"
	"github.com/gin-gonic/gin"
	"go.mongodb.org/mongo-driver/bson"
)

const (
	serversColl     = "webconsoleData.servers"
	serversMetaColl = "webconsoleData.meta"
	serversImported = "servers-imported" // the meta record: the agents' servers were imported once
)

type serverRec struct {
	Name        string   `json:"name"`
	Address     string   `json:"address"`
	User        string   `json:"user"`
	Port        int      `json:"port"`
	Site        string   `json:"site,omitempty"`
	WatchStacks []string `json:"watch_stacks"` // null: not chosen yet (nothing watched there)
	Connected   bool     `json:"connected"`
	ConnectedAt string   `json:"connected_at,omitempty"`
	AddedAt     string   `json:"added_at,omitempty"`
	Problem     string   `json:"problem,omitempty"` // why the last connect did not work
}

var (
	srvName  = regexp.MustCompile(`^[a-z0-9]([a-z0-9-]{0,40}[a-z0-9])?$`)
	srvHost  = regexp.MustCompile(`^[A-Za-z0-9.:-]{1,253}$`)
	srvUser  = regexp.MustCompile(`^[a-z_][a-z0-9_.-]{0,31}$`)
	srvStack = regexp.MustCompile(`^[a-z0-9-]{1,32}$`)
	srvID    = regexp.MustCompile(`[^a-z0-9-]`)
	srvMu    sync.Mutex // one change at a time
)

// serverID: a server's id from its address, as the agents name it ("192.168.1.114" -> "192-168-1-114")
func serverID(address string) string {
	id := strings.Trim(srvID.ReplaceAllString(strings.ToLower(strings.TrimSpace(address)), "-"), "-")
	if len(id) > 42 {
		id = id[:42]
	}
	return id
}

func (s serverRec) problem() string {
	switch {
	case !srvName.MatchString(s.Name):
		return "name: lowercase letters, digits and '-'"
	case !srvHost.MatchString(s.Address):
		return "address: an IP address or a host name"
	case !srvUser.MatchString(s.User):
		return "SSH user: a Linux user name"
	case s.Port < 1 || s.Port > 65535:
		return "SSH port: 1 to 65535"
	}
	for _, x := range s.WatchStacks {
		if !srvStack.MatchString(x) {
			return "stacks: a list of stack ids"
		}
	}
	return ""
}

func toMap(v any) map[string]any {
	b, _ := json.Marshal(v)
	var m map[string]any
	_ = json.Unmarshal(b, &m)
	return m
}

func fromMap(m map[string]any) serverRec {
	var s serverRec
	b, _ := json.Marshal(m)
	_ = json.Unmarshal(b, &s)
	return s
}

func listServers() ([]serverRec, error) {
	if dbadapter.WebuiDBClient == nil {
		return nil, fmt.Errorf("the NMS database is not ready")
	}
	raw, err := dbadapter.WebuiDBClient.RestfulAPIGetMany(serversColl, bson.M{})
	if err != nil {
		return nil, err
	}
	out := make([]serverRec, 0, len(raw))
	for _, m := range raw {
		out = append(out, fromMap(m))
	}
	return out, nil
}

func getServer(name string) (serverRec, bool) {
	if dbadapter.WebuiDBClient == nil {
		return serverRec{}, false
	}
	m, err := dbadapter.WebuiDBClient.RestfulAPIGetOne(serversColl, bson.M{"name": name})
	if err != nil || len(m) == 0 {
		return serverRec{}, false
	}
	return fromMap(m), true
}

func putServer(s serverRec) error {
	if dbadapter.WebuiDBClient == nil {
		return fmt.Errorf("the NMS database is not ready")
	}
	_, err := dbadapter.WebuiDBClient.RestfulAPIPutOne(serversColl, bson.M{"name": s.Name}, toMap(s))
	return err
}

// connectServer asks the deploy agent to install TOSSI's SSH key on the server with its password, once (the password
// goes to the deploy agent only, is never stored, never logged): "" when it worked, else why not, in plain words.
var connectServer = func(s serverRec, password string) string {
	base := strings.TrimRight(os.Getenv("TOSSI_DEPLOY_URL"), "/")
	if base == "" {
		return "this NMS has no deploy agent to connect servers with"
	}
	body, _ := json.Marshal(map[string]any{"name": s.Name, "address": s.Address, "user": s.User, "port": s.Port, "password": password})
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, http.MethodPost, base+"/api/deploy/servers/connect", bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	if t := os.Getenv("TOSSI_DEPLOY_TOKEN"); t != "" {
		req.Header.Set("Authorization", "Bearer "+t)
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return "the deploy agent did not answer: connect again in a moment"
	}
	defer res.Body.Close()
	var r struct {
		Ok    bool   `json:"ok"`
		Error string `json:"error"`
	}
	_ = json.NewDecoder(io.LimitReader(res.Body, 1<<16)).Decode(&r)
	if res.StatusCode == http.StatusOK && r.Ok {
		return ""
	}
	if r.Error != "" {
		return r.Error
	}
	return fmt.Sprintf("the deploy agent answered %d", res.StatusCode)
}

// serversOp: one change from the Servers page (an admin): add, connect, remove, stacks
func serversOp(c *gin.Context) {
	var b struct {
		Op       string    `json:"op"`
		Name     string    `json:"name"`
		Address  string    `json:"address"`
		User     string    `json:"user"`
		Port     int       `json:"port"`
		Site     string    `json:"site"`
		Password string    `json:"password"`
		Stacks   *[]string `json:"stacks"`
	}
	if json.NewDecoder(io.LimitReader(c.Request.Body, 1<<16)).Decode(&b) != nil {
		c.JSON(http.StatusBadRequest, gin.H{"ok": false, "error": "a JSON body is needed"})
		return
	}
	srvMu.Lock()
	defer srvMu.Unlock()
	name := strings.ToLower(strings.TrimSpace(b.Name))
	switch b.Op {
	case "add":
		if name == "" {
			name = serverID(b.Address)
		}
		if b.Port == 0 {
			b.Port = 22
		}
		s := serverRec{Name: name, Address: strings.TrimSpace(b.Address), User: strings.TrimSpace(b.User), Port: b.Port,
			Site: strings.TrimSpace(b.Site), AddedAt: time.Now().UTC().Format(time.RFC3339)}
		if p := s.problem(); p != "" {
			c.JSON(http.StatusBadRequest, gin.H{"ok": false, "error": p})
			return
		}
		if old, have := getServer(name); have {
			s.WatchStacks, s.Connected, s.ConnectedAt, s.AddedAt = old.WatchStacks, old.Connected, old.ConnectedAt, old.AddedAt
		}
		note := s.Name + " added"
		if b.Password != "" {
			if why := connectServer(s, b.Password); why != "" {
				s.Problem, note = why, s.Name+" added, not connected: "+why
			} else {
				s.Connected, s.ConnectedAt, s.Problem = true, time.Now().UTC().Format(time.RFC3339), ""
				note = s.Name + " added and connected"
			}
		}
		if err := putServer(s); err != nil {
			c.JSON(http.StatusServiceUnavailable, gin.H{"ok": false, "error": err.Error()})
			return
		}
		c.JSON(http.StatusOK, gin.H{"ok": true, "server": s, "note": note})
	case "connect":
		s, have := getServer(name)
		if !have {
			c.JSON(http.StatusNotFound, gin.H{"ok": false, "error": "no server " + name})
			return
		}
		if b.User != "" {
			s.User = strings.TrimSpace(b.User)
		}
		if b.Port != 0 {
			s.Port = b.Port
		}
		if p := s.problem(); p != "" || b.Password == "" {
			if p == "" {
				p = "its SSH password is needed once, to install TOSSI's key there"
			}
			c.JSON(http.StatusBadRequest, gin.H{"ok": false, "error": p})
			return
		}
		why := connectServer(s, b.Password)
		if why == "" {
			s.Connected, s.ConnectedAt, s.Problem = true, time.Now().UTC().Format(time.RFC3339), ""
		} else {
			s.Problem = why
		}
		if err := putServer(s); err != nil {
			c.JSON(http.StatusServiceUnavailable, gin.H{"ok": false, "error": err.Error()})
			return
		}
		if why != "" {
			c.JSON(http.StatusOK, gin.H{"ok": false, "error": why, "server": s})
			return
		}
		c.JSON(http.StatusOK, gin.H{"ok": true, "server": s, "note": s.Name + " connected"})
	case "remove":
		if dbadapter.WebuiDBClient == nil {
			c.JSON(http.StatusServiceUnavailable, gin.H{"ok": false, "error": "the NMS database is not ready"})
			return
		}
		if err := dbadapter.WebuiDBClient.RestfulAPIDeleteOne(serversColl, bson.M{"name": name}); err != nil {
			c.JSON(http.StatusServiceUnavailable, gin.H{"ok": false, "error": err.Error()})
			return
		}
		c.JSON(http.StatusOK, gin.H{"ok": true, "note": name + " removed"})
	case "stacks":
		s, have := getServer(name)
		if !have || b.Stacks == nil {
			c.JSON(http.StatusBadRequest, gin.H{"ok": false, "error": "stacks needs a server and a list of stack ids"})
			return
		}
		s.WatchStacks = *b.Stacks
		if p := s.problem(); p != "" {
			c.JSON(http.StatusBadRequest, gin.H{"ok": false, "error": p})
			return
		}
		if err := putServer(s); err != nil {
			c.JSON(http.StatusServiceUnavailable, gin.H{"ok": false, "error": err.Error()})
			return
		}
		c.JSON(http.StatusOK, gin.H{"ok": true, "server": s, "note": "stacks watched on " + s.Name + " changed"})
	default:
		c.JSON(http.StatusBadRequest, gin.H{"ok": false, "error": "op: add, connect, remove or stacks"})
	}
}

func serversList(c *gin.Context) {
	list, err := listServers()
	if err != nil {
		c.JSON(http.StatusServiceUnavailable, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusOK, gin.H{"servers": list})
}

// internalToken: the deploy agent's and the agents' own tokens let them read the list (they hold no NMS login)
func internalToken(c *gin.Context) bool {
	got := strings.TrimPrefix(c.GetHeader("Authorization"), "Bearer ")
	for _, k := range []string{"TOSSI_DEPLOY_TOKEN", "TOSSI_AGENTS_TOKEN"} {
		if want := os.Getenv(k); want != "" && subtle.ConstantTimeCompare([]byte(got), []byte(want)) == 1 {
			return true
		}
	}
	return false
}

// AddServersAPI: GET /api/servers (any signed-in user), POST /api/servers (admins), GET /api/internal/servers (the
// deploy agent and the agents, with their tokens)
func AddServersAPI(engine *gin.Engine, admin func(func(*gin.Context)) func(*gin.Context), middlewares ...gin.HandlerFunc) {
	op := serversOp
	if admin != nil {
		op = admin(serversOp)
	}
	engine.GET("/api/servers", append(append([]gin.HandlerFunc{}, middlewares...), serversList)...)
	engine.POST("/api/servers", append(append([]gin.HandlerFunc{}, middlewares...), op)...)
	engine.GET("/api/internal/servers", func(c *gin.Context) {
		if !internalToken(c) {
			c.JSON(http.StatusUnauthorized, gin.H{"error": "a deploy agent or agents token is needed"})
			return
		}
		list, err := listServers()
		if err != nil {
			c.JSON(http.StatusServiceUnavailable, gin.H{"error": err.Error()})
			return
		}
		// imported: the agents' servers were taken over once (or there is nothing to take over), so a server missing
		// here was removed on purpose and the agents may drop it too
		imported := os.Getenv("TOSSI_AGENTS_URL") == ""
		if m, err := dbadapter.WebuiDBClient.RestfulAPIGetOne(serversMetaColl, bson.M{"_id": serversImported}); err == nil && len(m) > 0 {
			imported = true
		}
		c.JSON(http.StatusOK, gin.H{"servers": list, "imported": imported})
	})
	go importAgentsServers()
}

// importAgentsServers copies the servers the agents knew before this NMS kept them, once: tried every minute until the
// agents answer (a fresh install: they may still be downloading), then marked done and never again
func importAgentsServers() {
	base, token := strings.TrimRight(os.Getenv("TOSSI_AGENTS_URL"), "/"), os.Getenv("TOSSI_AGENTS_TOKEN")
	if base == "" || token == "" {
		return
	}
	for try := 0; try < 24*60; try++ {
		if try > 0 {
			time.Sleep(time.Minute)
		}
		if dbadapter.WebuiDBClient == nil {
			continue
		}
		if m, err := dbadapter.WebuiDBClient.RestfulAPIGetOne(serversMetaColl, bson.M{"_id": serversImported}); err == nil && len(m) > 0 {
			return
		}
		n, err := importOnce(base, token)
		if err != nil {
			if try%30 == 0 { // once in half an hour: a failure here leaves the NMS with no servers (live 12-13, one)
				logger.WebUILog.Warnw("servers not imported from TOSSI Agents yet", "error", err.Error())
			}
			continue
		}
		_, _ = dbadapter.WebuiDBClient.RestfulAPIPutOne(serversMetaColl, bson.M{"_id": serversImported},
			map[string]any{"_id": serversImported, "at": time.Now().UTC().Format(time.RFC3339), "count": n})
		logger.WebUILog.Infow("servers imported from TOSSI Agents", "count", n)
		return
	}
}

// agentServer: a server as the agents list it. Their times are Unix seconds (numbers), the NMS keeps RFC 3339 text: decoded
// as text only, one number failed the whole list, the import never happened and a server removed here stayed on the
// map of the agents (live 12-13, one: 192.168.1.11)
type agentServer struct {
	serverRec
	ConnectedAt any `json:"connected_at"`
	AddedAt     any `json:"added_at"`
}

func (a agentServer) record() serverRec {
	s := a.serverRec
	s.ConnectedAt, s.AddedAt = stamp(a.ConnectedAt), stamp(a.AddedAt)
	if s.ConnectedAt != "" {
		s.Connected = true // the agents reach it: its key is there
	}
	return s
}

// stamp: Unix seconds or RFC 3339 text -> RFC 3339 text ("" for none)
func stamp(v any) string {
	switch t := v.(type) {
	case float64:
		if t > 0 {
			return time.Unix(int64(t), 0).UTC().Format(time.RFC3339)
		}
	case string:
		return t
	}
	return ""
}

func importOnce(base, token string) (int, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, base+"/api/v1/agents/servers", nil)
	req.Header.Set("Authorization", "Bearer "+token)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return 0, err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return 0, fmt.Errorf("agents answered %d", res.StatusCode)
	}
	var l struct {
		Servers []agentServer `json:"servers"`
	}
	if err := json.NewDecoder(io.LimitReader(res.Body, 8<<20)).Decode(&l); err != nil {
		return 0, err
	}
	srvMu.Lock()
	defer srvMu.Unlock()
	n := 0
	for _, a := range l.Servers {
		s := a.record()
		if s.Port == 0 {
			s.Port = 22
		}
		if _, have := getServer(s.Name); have || s.problem() != "" {
			continue // one the NMS keeps already wins
		}
		if s.Connected && s.ConnectedAt == "" {
			s.ConnectedAt = time.Now().UTC().Format(time.RFC3339)
		}
		if putServer(s) == nil {
			n++
		}
	}
	return n, nil
}
