// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 coRAN LABS Private Limited
// Copyright 2026 TOSSI Foundation

package configapi

// A SIM's authentication record, in the form the core reads it. TossiCore's UDR/UDM are built on openapi v2:
// they read the key from encPermanentKey, the OPc from encOpcKey (or the OP from encTopcKey) and the SQN from
// sequenceNumber.sqn, and write the SQN back to /sequenceNumber/sqn after each authentication. This NMS's models
// are openapi v1 (permanentKey.permanentKeyValue, opc.opcValue, a plain sequenceNumber string): a record stored in
// that form authenticates no phone — the UDM finds no key ("Nil PermanentKey", 403; live 2026-10-29, every SIM).
// Records are stored in the core's form and read back in either.

import (
	"encoding/json"

	"github.com/TOSSI-Foundation/tossi-nms/backend/logger"
	"github.com/TOSSI-Foundation/tossi-nms/configmodels"
	"github.com/TOSSI-Foundation/tossi-nms/dbadapter"
	"github.com/TOSSI-Foundation/tossi-nms/models"
	"go.mongodb.org/mongo-driver/bson"
)

// toCoreAuth is the record as the core's UDM reads it.
func toCoreAuth(a *models.AuthenticationSubscription, imsi string) bson.M {
	m := bson.M{
		"ueId":                          imsi,
		"authenticationMethod":          a.AuthenticationMethod,
		"authenticationManagementField": a.AuthenticationManagementField,
		"sequenceNumber":                bson.M{"sqn": a.SequenceNumber},
	}
	if a.PermanentKey != nil && a.PermanentKey.PermanentKeyValue != "" {
		m["encPermanentKey"] = a.PermanentKey.PermanentKeyValue
	}
	if a.Opc != nil && a.Opc.OpcValue != "" {
		m["encOpcKey"] = a.Opc.OpcValue
	}
	if a.Milenage != nil && a.Milenage.Op != nil && a.Milenage.Op.OpValue != "" {
		m["encTopcKey"] = a.Milenage.Op.OpValue
	}
	return m
}

// fromStoredAuth turns a stored record, in either form, into the form this NMS's models read. The core's fields win:
// an update merges into the stored record, so an old-form field left beside them may hold a value since replaced.
func fromStoredAuth(doc map[string]any) map[string]any {
	if doc == nil {
		return nil
	}
	out := make(map[string]any, len(doc))
	for k, v := range doc {
		out[k] = v
	}
	if sq, ok := asMap(doc["sequenceNumber"]); ok {
		out["sequenceNumber"], _ = sq["sqn"].(string)
	}
	if k, ok := doc["encPermanentKey"].(string); ok {
		out["permanentKey"] = map[string]any{"permanentKeyValue": k, "encryptionKey": 0, "encryptionAlgorithm": 0}
	}
	if o, ok := doc["encOpcKey"].(string); ok {
		out["opc"] = map[string]any{"opcValue": o, "encryptionKey": 0, "encryptionAlgorithm": 0}
	}
	if op, ok := doc["encTopcKey"].(string); ok {
		out["milenage"] = map[string]any{"op": map[string]any{"opValue": op, "encryptionKey": 0, "encryptionAlgorithm": 0}}
	}
	return out
}

func asMap(v any) (map[string]any, bool) {
	switch m := v.(type) {
	case map[string]any:
		return m, true
	case bson.M:
		return m, true
	case bson.D:
		return m.Map(), true
	}
	return nil, false
}

// defaultSessionArp is the ARP of a SIM's default (non-GBR) session: it pre-empts no one and may be pre-empted.
func defaultSessionArp(priority int32) *models.Arp {
	return &models.Arp{PriorityLevel: priority, PreemptCap: models.PreemptionCapability_NOT_PREEMPT,
		PreemptVuln: models.PreemptionVulnerability_PREEMPTABLE}
}

// UpgradeStoredRecords brings the SIM records already stored into the form the core reads: the authentication
// record's field names, and the ARP pre-emption fields of the session records (empty ones are unreadable to it).
func UpgradeStoredRecords() {
	if dbadapter.AuthDBClient == nil || dbadapter.CommonDBClient == nil {
		logger.DbLog.Warnln("no database client yet: the stored-record upgrade is skipped")
		return
	}
	UpgradeStoredAuth()
	upgradeStoredSmData()
	upgradeStoredMsisdns()
}

// toCoreSmData names a session record's slice and DNN configurations the way the core's UDR queries them: it
// filters on "singlenssai.sst" / "singlenssai.sd" and "dnnconfigurations.<dnn>" (lowercase, as the
// core's UDR does). Under the JSON names (singleNssai, dnnConfigurations) no query with a slice matched: the UDR answered
// null, the UDM 404, and every PDU session failed SubscriptionError (live 2026-10-29). Inside them nothing changes:
// the UDR decodes the content case-insensitively.
func toCoreSmData(doc map[string]any) map[string]any {
	for from, to := range map[string]string{"singleNssai": "singlenssai", "dnnConfigurations": "dnnconfigurations"} {
		if v, ok := doc[from]; ok {
			doc[to] = v
			delete(doc, from)
		}
	}
	return doc
}

func upgradeStoredSmData() {
	docs, err := dbadapter.CommonDBClient.RestfulAPIGetMany(smDataColl, bson.M{})
	if err != nil {
		logger.DbLog.Errorw("Session records could not be read for the upgrade", "error", err)
		return
	}
	for _, doc := range docs {
		_, camel := doc["dnnConfigurations"]
		_, camelSlice := doc["singleNssai"]
		dnns, _ := asMap(doc["dnnConfigurations"])
		if dnns == nil {
			dnns, _ = asMap(doc["dnnconfigurations"])
		}
		arpFixed := dnns != nil && fixArps(dnns)
		if !camel && !camelSlice && !arpFixed {
			continue
		}
		out := map[string]any{}
		for k, v := range doc {
			if k != "_id" {
				out[k] = v
			}
		}
		out = toCoreSmData(out)
		if dnns != nil {
			out["dnnconfigurations"] = dnns
		}
		filter := bson.M{"ueId": doc["ueId"], "servingPlmnId": doc["servingPlmnId"]}
		if err := dbadapter.CommonDBClient.RestfulAPIDeleteOne(smDataColl, filter); err != nil {
			logger.DbLog.Errorw("Session record not upgraded", "ue_id", doc["ueId"], "error", err)
			continue
		}
		if _, err := dbadapter.CommonDBClient.RestfulAPIPost(smDataColl, filter, out); err != nil {
			logger.DbLog.Errorw("Session record not rewritten after clearing it", "ue_id", doc["ueId"], "error", err)
			continue
		}
		logger.DbLog.Infow("Session record upgraded to the core's form (slice/DNN keys, ARP pre-emption)", "ue_id", doc["ueId"])
	}
}

// fixArps sets each DNN's empty or unknown ARP pre-emption fields to the default session's; true when one changed.
func fixArps(dnns map[string]any) bool {
	changed := false
	for _, v := range dnns {
		dnn, ok := asMap(v)
		if !ok {
			continue
		}
		qos, ok := asMap(dnn["5gQosProfile"])
		if !ok {
			continue
		}
		arp, ok := asMap(qos["arp"])
		if !ok {
			continue
		}
		if c, _ := arp["preemptCap"].(string); c != string(models.PreemptionCapability_NOT_PREEMPT) &&
			c != string(models.PreemptionCapability_MAY_PREEMPT) {
			arp["preemptCap"], changed = string(models.PreemptionCapability_NOT_PREEMPT), true
		}
		if c, _ := arp["preemptVuln"].(string); c != string(models.PreemptionVulnerability_PREEMPTABLE) &&
			c != string(models.PreemptionVulnerability_NOT_PREEMPTABLE) {
			arp["preemptVuln"], changed = string(models.PreemptionVulnerability_PREEMPTABLE), true
		}
	}
	return changed
}

// UpgradeStoredAuth rewrites, once, every record still in the old form into the core's form (the SIMs the
// deploy already wrote): same key, OPc and SQN, only the field names and the SQN's shape change.
func UpgradeStoredAuth() {
	docs, err := dbadapter.AuthDBClient.RestfulAPIGetMany(authSubsDataColl, bson.M{"encPermanentKey": bson.M{"$exists": false}})
	if err != nil {
		logger.DbLog.Errorw("Authentication records could not be read for the upgrade", "error", err)
		return
	}
	for _, doc := range docs {
		imsi, _ := doc["ueId"].(string)
		var a models.AuthenticationSubscription
		if err := jsonInto(fromStoredAuth(doc), &a); err != nil || a.PermanentKey == nil || imsi == "" {
			logger.DbLog.Warnw("Authentication record not upgraded: unreadable", "imsi", imsi)
			continue
		}
		if _, err := dbadapter.AuthDBClient.RestfulAPIPutOne(authSubsDataColl, bson.M{"ueId": imsi}, toCoreAuth(&a, imsi)); err != nil {
			logger.DbLog.Errorw("Authentication record not upgraded", "imsi", imsi, "error", err)
			continue
		}
		logger.DbLog.Infow("Authentication record upgraded to the core's form", "imsi", imsi)
	}
}

func jsonInto(m map[string]any, v any) error {
	return json.Unmarshal(configmodels.MapToByte(m), v)
}
