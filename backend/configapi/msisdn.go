// SPDX-FileCopyrightText: 2026 coRAN LABS Private Limited
// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

package configapi

import (
	"fmt"
	"strings"

	"github.com/TOSSI-Foundation/tossi-nms/backend/logger"
	"github.com/TOSSI-Foundation/tossi-nms/dbadapter"
	"go.mongodb.org/mongo-driver/bson"
)

// placeholderMsisdn is the phone number every SIM was given before numbers were made from the IMSI.
const placeholderMsisdn = "msisdn-0900000000"

// msisdnForImsi returns the phone number (MSISDN) a SIM gets, built from its IMSI.
//
// An IMSI is the network's code (MCC + MNC) followed by the SIM's own digits (the MSIN).
// The MSIN is different for every SIM on the network, so it makes a unique phone number.
// The IMS calls a phone by this number, so two SIMs must never share one.
//
// Example: IMSI "001010100007488", MCC "001", MNC "01" -> "0100007488".
func msisdnForImsi(imsi, mcc, mnc string) string {
	prefix := mcc + mnc // the network's code, for example "00101"

	return strings.TrimPrefix(imsi, prefix)
}

// upgradeStoredMsisdns runs when the NMS starts. It gives every stored SIM record that still carries the old shared
// number its own number, so records written before msisdnForImsi existed are repaired without editing the database.
func upgradeStoredMsisdns() {
	docs, err := dbadapter.CommonDBClient.RestfulAPIGetMany(amDataColl, bson.M{})
	if err != nil {
		logger.DbLog.Errorw("SIM records could not be read to give them their own numbers", "error", err)
		return
	}
	for _, doc := range docs {
		gpsis := stringList(doc["gpsis"]) // the record's phone numbers, e.g. ["msisdn-0900000000"]

		// only the records that still carry the one old shared number: a SIM with no number, with its own number, or
		// with several numbers was given them on purpose and keeps them
		if len(gpsis) != 1 || gpsis[0] != placeholderMsisdn {
			continue
		}

		ueID, _ := doc["ueId"].(string)           // "imsi-001010100007488"
		plmn, _ := doc["servingPlmnId"].(string) // "00101" = MCC "001" + MNC "01"
		if len(plmn) < 5 {
			logger.DbLog.Warnw("SIM record has no network code: its number is left as it is", "ue_id", ueID)
			continue
		}
		out := map[string]any{}
		for k, v := range doc {
			if k != "_id" {
				out[k] = v
			}
		}
		out["gpsis"] = []string{"msisdn-" + msisdnForImsi(strings.TrimPrefix(ueID, "imsi-"), plmn[:3], plmn[3:])}
		filter := bson.M{"ueId": ueID, "servingPlmnId": plmn}
		if _, err := dbadapter.CommonDBClient.RestfulAPIPost(amDataColl, filter, out); err != nil {
			logger.DbLog.Errorw("SIM record keeps its old number", "ue_id", ueID, "error", err)
			continue
		}
		logger.DbLog.Infow("SIM record now has its own number", "ue_id", ueID, "gpsis", fmt.Sprint(out["gpsis"]))
	}
}

// stringList reads a list of strings from a database record. The database gives lists back as bson.A.
func stringList(v any) []string {
	var items []any
	switch list := v.(type) {
	case bson.A:
		items = list
	case []any:
		items = list
	}
	var out []string
	for _, item := range items {
		if s, ok := item.(string); ok {
			out = append(out, s)
		}
	}
	return out
}
