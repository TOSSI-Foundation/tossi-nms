// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

package webui_service

import "testing"

func TestSenfFromItsLog(t *testing.T) {
	text := "\x1b[90m2026-11-27 16:01:06.842\x1b[0m  SENF   NRF       INFO   Registered in the NRF  nf_instance=0da4 heartbeat_s=60\n" +
		"2026-11-27 16:32:28.703  SENF   NS        INFO   gNB set up  peer=192.168.1.111:41483 gnb=00f110-411/22 name=tossi-senf-sensing-gnb areas=1 trps=1\n" +
		"2026-11-27 16:33:06.813  SENF   MAIN      INFO   TossiCore SENF status  subscriptions=0 gnbs=1 measurements=0 uptime=2h32m0s\n" +
		"2026-11-27 16:34:00.000  SENF   SBI       WARN   AF refused  af=utm-1 why=\"not authorized\"\n"
	v := senfFrom(text)
	st := v["status"].(*senfLine)
	if st.Fields["gnbs"] != "1" || st.Fields["measurements"] != "0" {
		t.Fatalf("%+v", st)
	}
	g := v["gnbs"].([]senfLine)
	if len(g) != 1 || g[0].Fields["name"] != "tossi-senf-sensing-gnb" {
		t.Fatalf("%+v", g)
	}
	p := v["problems"].([]senfLine)
	if len(p) != 1 || p[0].Fields["why"] != "not authorized" || v["registered_seen"] != true {
		t.Fatalf("%+v %v", p, v["registered_seen"])
	}
}
