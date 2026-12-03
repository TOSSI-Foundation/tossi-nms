// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 coRAN LABS Private Limited
// Copyright 2026 TOSSI Foundation

package configapi

import (
	"encoding/json"
	"testing"

	"github.com/TOSSI-Foundation/tossi-nms/configmodels"
	"github.com/TOSSI-Foundation/tossi-nms/models"
)

// Live 2026-10-29: every SIM the NMS wrote was refused by TossiCore's UDM ("Nil PermanentKey") — it reads
// encPermanentKey / encOpcKey / sequenceNumber.sqn (openapi v2), the NMS wrote permanentKey / opc / a SQN string.
func TestARecordIsStoredInTheFormTheCoreReads(t *testing.T) {
	a := authenticationSubscription()
	m := toCoreAuth(a, "imsi-001010100007489")
	if m["encPermanentKey"] != a.PermanentKey.PermanentKeyValue || m["encOpcKey"] != a.Opc.OpcValue {
		t.Fatalf("key / OPc not under encPermanentKey / encOpcKey")
	}
	sq, ok := asMap(m["sequenceNumber"])
	if !ok || sq["sqn"] != a.SequenceNumber {
		t.Fatalf("SQN not under sequenceNumber.sqn: %v", m["sequenceNumber"])
	}
	for _, old := range []string{"permanentKey", "opc"} {
		if _, there := m[old]; there {
			t.Errorf("old-form field %s written", old)
		}
	}
	if _, there := m["encTopcKey"]; there {
		t.Errorf("an empty OP written as encTopcKey")
	}
}

func TestBothFormsReadBack(t *testing.T) {
	a := authenticationSubscription()
	for name, doc := range map[string]map[string]any{
		"core form": toCoreAuth(a, "imsi-1"),
		"old form":  configmodels.ToBsonM(a),
	} {
		var got models.AuthenticationSubscription
		if err := json.Unmarshal(configmodels.MapToByte(fromStoredAuth(doc)), &got); err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		if got.PermanentKey == nil || got.PermanentKey.PermanentKeyValue != a.PermanentKey.PermanentKeyValue ||
			got.Opc == nil || got.Opc.OpcValue != a.Opc.OpcValue || got.SequenceNumber != a.SequenceNumber {
			t.Errorf("%s: read back wrong", name)
		}
	}
}

func TestTheCoresFieldsWinOverAStaleOldFormCopy(t *testing.T) {
	// an update merges into the stored record: the old-form key left beside the new one is stale
	doc := map[string]any{"encPermanentKey": "0123456789abcdef0123456789abcdef",
		"permanentKey": map[string]any{"permanentKeyValue": "ffffffffffffffffffffffffffffffff"},
		"sequenceNumber": map[string]any{"sqn": "000000000021"}}
	var got models.AuthenticationSubscription
	if err := json.Unmarshal(configmodels.MapToByte(fromStoredAuth(doc)), &got); err != nil {
		t.Fatal(err)
	}
	if got.PermanentKey.PermanentKeyValue != "0123456789abcdef0123456789abcdef" || got.SequenceNumber != "000000000021" {
		t.Errorf("stale old-form value read")
	}
}

// Live 2026-10-29: after registering, every PDU session failed (SubscriptionError): the session record's ARP had
// empty preemptCap / preemptVuln, which the core's models reject ("" is not a valid PreemptionCapability).
func TestEmptyArpPreemptionIsRepairedAndNewRecordsAreValid(t *testing.T) {
	dnns := map[string]any{"internet": map[string]any{"5gQosProfile": map[string]any{
		"arp": map[string]any{"priorityLevel": 8, "preemptCap": "", "preemptVuln": ""}}}}
	if !fixArps(dnns) {
		t.Fatal("empty pre-emption not repaired")
	}
	arp := dnns["internet"].(map[string]any)["5gQosProfile"].(map[string]any)["arp"].(map[string]any)
	if arp["preemptCap"] != "NOT_PREEMPT" || arp["preemptVuln"] != "PREEMPTABLE" || arp["priorityLevel"] != 8 {
		t.Errorf("repaired wrong: %v", arp)
	}
	if fixArps(dnns) {
		t.Error("a valid record changed again")
	}
	a := defaultSessionArp(8)
	if a.PreemptCap == "" || a.PreemptVuln == "" {
		t.Error("new session records still written with empty pre-emption")
	}
}

// Live 2026-10-29: the UDR filters a SIM's session record on "singlenssai.*" and "dnnconfigurations.<dnn>"; stored
// as singleNssai / dnnConfigurations no query with a slice matched (UDR null, UDM 404, SubscriptionError).
func TestSessionRecordKeysAreTheOnesTheUdrQueries(t *testing.T) {
	doc := toCoreSmData(map[string]any{"singleNssai": map[string]any{"sst": 1, "sd": "010203"},
		"dnnConfigurations": map[string]any{"internet": map[string]any{}}, "ueId": "imsi-1"})
	if _, ok := doc["singlenssai"]; !ok {
		t.Error("slice not under singlenssai")
	}
	if _, ok := doc["dnnconfigurations"]; !ok {
		t.Error("DNN configurations not under dnnconfigurations")
	}
	if _, ok := doc["singleNssai"]; ok {
		t.Error("old slice key kept")
	}
	if doc["ueId"] != "imsi-1" {
		t.Error("ueId changed")
	}
	// the NMS reads it back: JSON decoding matches keys case-insensitively
	var back models.SessionManagementSubscriptionData
	if err := json.Unmarshal(configmodels.MapToByte(doc), &back); err != nil || back.SingleNssai == nil || back.SingleNssai.Sd != "010203" {
		t.Errorf("not read back: %v", err)
	}
}
