// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

package webui_service

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/TOSSI-Foundation/tossi-nms/dbadapter"
	"github.com/gin-gonic/gin"
	"go.mongodb.org/mongo-driver/bson"
)

// memDB: the NMS database in memory, by collection and the record's name (or _id)
type memDB struct {
	dbadapter.DBInterface
	c map[string]map[string]map[string]any
}

func srvKey(f bson.M) string {
	for _, k := range []string{"name", "_id"} {
		if v, ok := f[k]; ok {
			return v.(string)
		}
	}
	return ""
}

func (m *memDB) coll(n string) map[string]map[string]any {
	if m.c[n] == nil {
		m.c[n] = map[string]map[string]any{}
	}
	return m.c[n]
}
func (m *memDB) RestfulAPIGetMany(n string, _ bson.M) ([]map[string]any, error) {
	out := []map[string]any{}
	for _, v := range m.coll(n) {
		out = append(out, v)
	}
	return out, nil
}
func (m *memDB) RestfulAPIGetOne(n string, f bson.M) (map[string]any, error) {
	return m.coll(n)[srvKey(f)], nil
}
func (m *memDB) RestfulAPIPutOne(n string, f bson.M, d map[string]any) (bool, error) {
	m.coll(n)[srvKey(f)] = d
	return true, nil
}
func (m *memDB) RestfulAPIDeleteOne(n string, f bson.M) error {
	delete(m.coll(n), srvKey(f))
	return nil
}

func serversEngine(t *testing.T) (*gin.Engine, *memDB) {
	gin.SetMode(gin.TestMode)
	db := &memDB{c: map[string]map[string]map[string]any{}}
	old := dbadapter.WebuiDBClient
	dbadapter.WebuiDBClient = db
	t.Cleanup(func() { dbadapter.WebuiDBClient = old })
	t.Setenv("TOSSI_AGENTS_URL", "") // no import in these tests
	t.Setenv("TOSSI_DEPLOY_TOKEN", "deploy-token")
	r := gin.New()
	AddServersAPI(r, nil)
	return r, db
}

func srvCall(r *gin.Engine, method, path string, body any, token string) (int, map[string]any) {
	var rd io.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		rd = bytes.NewReader(b)
	}
	req := httptest.NewRequest(method, path, rd)
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	var out map[string]any
	_ = json.Unmarshal(w.Body.Bytes(), &out)
	return w.Code, out
}

// Operator 2026-12-06: adding, connecting and removing a server work with no TOSSI Agent running.
func TestServersAddConnectRemoveWithoutAgents(t *testing.T) {
	r, _ := serversEngine(t)
	asked := ""
	old := connectServer
	connectServer = func(s serverRec, pw string) string {
		asked = s.Address + " " + s.User + " " + pw
		if pw == "wrong" {
			return "wrong password, or user four does not exist on 192-168-1-114"
		}
		return ""
	}
	t.Cleanup(func() { connectServer = old })

	code, out := srvCall(r, "POST", "/api/servers", map[string]any{"op": "add", "address": "192.168.1.114", "user": "four"}, "")
	if code != 200 || out["ok"] != true {
		t.Fatalf("add: %d %v", code, out)
	}
	_, out = srvCall(r, "GET", "/api/servers", nil, "")
	list := out["servers"].([]any)
	if len(list) != 1 || list[0].(map[string]any)["name"] != "192-168-1-114" || list[0].(map[string]any)["connected"] != false {
		t.Fatalf("listed: %v", list)
	}
	_, out = srvCall(r, "POST", "/api/servers", map[string]any{"op": "connect", "name": "192-168-1-114", "password": "wrong"}, "")
	if out["ok"] != false || out["error"] == nil {
		t.Fatalf("a wrong password: %v", out)
	}
	_, out = srvCall(r, "POST", "/api/servers", map[string]any{"op": "connect", "name": "192-168-1-114", "password": "example-password"}, "")
	if out["ok"] != true || asked != "192.168.1.114 four example-password" {
		t.Fatalf("connect: %v (asked %q)", out, asked)
	}
	_, out = srvCall(r, "GET", "/api/servers", nil, "")
	s := out["servers"].([]any)[0].(map[string]any)
	if s["connected"] != true || s["problem"] != nil {
		t.Fatalf("connected: %v", s)
	}
	_, out = srvCall(r, "POST", "/api/servers", map[string]any{"op": "stacks", "name": "192-168-1-114", "stacks": []string{"tossicore"}}, "")
	if out["ok"] != true {
		t.Fatalf("stacks: %v", out)
	}
	_, out = srvCall(r, "POST", "/api/servers", map[string]any{"op": "remove", "name": "192-168-1-114"}, "")
	_, out2 := srvCall(r, "GET", "/api/servers", nil, "")
	if out["ok"] != true || len(out2["servers"].([]any)) != 0 {
		t.Fatalf("remove: %v %v", out, out2)
	}
}

func TestServersRefusesWhatIsNotAServer(t *testing.T) {
	r, _ := serversEngine(t)
	for _, b := range []map[string]any{
		{"op": "add", "address": "bad address!", "user": "four"},
		{"op": "add", "address": "10.0.0.1", "user": "Bad User"},
		{"op": "connect", "name": "nobody", "password": "x"},
		{"op": "drop"},
	} {
		if _, out := srvCall(r, "POST", "/api/servers", b, ""); out["ok"] != false {
			t.Fatalf("%v accepted: %v", b, out)
		}
	}
}

// The deploy agent and the agents read the list with their own token; nobody else without a login.
func TestServersInternalListNeedsAToken(t *testing.T) {
	r, _ := serversEngine(t)
	srvCall(r, "POST", "/api/servers", map[string]any{"op": "add", "address": "10.0.0.7", "user": "ops"}, "")
	if code, _ := srvCall(r, "GET", "/api/internal/servers", nil, ""); code != http.StatusUnauthorized {
		t.Fatalf("no token: %d", code)
	}
	if code, out := srvCall(r, "GET", "/api/internal/servers", nil, "deploy-token"); code != 200 || len(out["servers"].([]any)) != 1 {
		t.Fatalf("deploy agent token: %d %v", code, out)
	}
}

// The servers the agents knew before are imported once; one the NMS keeps already wins.
func TestServersImportedOnceFromTheAgents(t *testing.T) {
	_, db := serversEngine(t)
	agents := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"servers":[{"name":"192-168-1-113","address":"192.168.1.113","user":"three","port":22,"watch_stacks":["ocudu"],"connected":true},{"name":"keep","address":"10.0.0.9","user":"x","connected":false}]}`))
	}))
	defer agents.Close()
	_ = putServer(serverRec{Name: "keep", Address: "10.0.0.9", User: "mine", Port: 22})
	n, err := importOnce(agents.URL, "t")
	if err != nil || n != 1 {
		t.Fatalf("imported %d, %v", n, err)
	}
	got, _ := getServer("192-168-1-113")
	keep, _ := getServer("keep")
	if !got.Connected || len(got.WatchStacks) != 1 || keep.User != "mine" {
		t.Fatalf("imported %+v, kept %+v", got, keep)
	}
	_ = db
}
