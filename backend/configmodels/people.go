// SPDX-FileCopyrightText: 2026 coRAN LABS Private Limited
// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

package configmodels

import (
	"os"

	"go.mongodb.org/mongo-driver/bson"
)

// ServiceUser is the account the deploy agent signs in with (TOSSI_NMS_USER, from the install's secrets); the NMS keeps
// it itself. It is not one of the people who use the NMS: it never counts as "the first account" and is not listed.
func ServiceUser() string { return os.Getenv("TOSSI_NMS_USER") }

// PeopleFilter selects the accounts of people: every account but the service user's.
func PeopleFilter() bson.M {
	if u := ServiceUser(); u != "" {
		return bson.M{"username": bson.M{"$ne": u}}
	}
	return bson.M{}
}
