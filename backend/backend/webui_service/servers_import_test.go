// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

package webui_service

import (
	"encoding/json"
	"testing"
)

// the agents send their times as Unix seconds: the whole list must still decode (live 12-13, one)
func TestAgentServersWithNumericTimesDecode(t *testing.T) {
	body := `{"servers":[{"name":"192-168-1-11","address":"192.168.1.11","user":"master","port":2222,` +
		`"added_at":1795446951.08,"connected_at":1795446957.83,"watch_stacks":[],"host":{}}]}`
	var l struct {
		Servers []agentServer `json:"servers"`
	}
	if err := json.Unmarshal([]byte(body), &l); err != nil {
		t.Fatalf("decode: %v", err)
	}
	s := l.Servers[0].record()
	if s.Name != "192-168-1-11" || s.Port != 2222 || !s.Connected || s.ConnectedAt == "" || s.AddedAt == "" {
		t.Fatalf("record: %+v", s)
	}
	if stamp("2026-12-13T07:00:00Z") != "2026-12-13T07:00:00Z" || stamp(nil) != "" {
		t.Fatal("stamp")
	}
}
