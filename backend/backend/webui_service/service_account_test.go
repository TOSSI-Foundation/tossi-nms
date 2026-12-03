// SPDX-FileCopyrightText: 2026 coRAN LABS Private Limited
// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

package webui_service

import (
	"fmt"
	"testing"

	"github.com/TOSSI-Foundation/tossi-nms/configmodels"
	"github.com/TOSSI-Foundation/tossi-nms/dbadapter"
	"go.mongodb.org/mongo-driver/bson"
)

type accountsDB struct {
	dbadapter.DBInterface
	filter bson.M
	doc    map[string]interface{}
}

func (a *accountsDB) RestfulAPIPutOne(_ string, filter bson.M, doc map[string]interface{}) (bool, error) {
	a.filter, a.doc = filter, doc
	return true, nil
}

func TestTheNmsKeepsTheDeployAgentsAccountAsAnAdmin(t *testing.T) {
	db := &accountsDB{}
	old := dbadapter.WebuiDBClient
	dbadapter.WebuiDBClient = db
	t.Cleanup(func() { dbadapter.WebuiDBClient = old })
	t.Setenv("TOSSI_NMS_USER", "tossi-admin")
	t.Setenv("TOSSI_NMS_PASSWORD", "Tossi-0123456789abcdef")
	ensureServiceAccount()
	if db.filter["username"] != "tossi-admin" || db.doc["username"] != "tossi-admin" {
		t.Fatalf("the account was not written under its name: %v %v", db.filter, db.doc)
	}
	if fmt.Sprint(db.doc["role"]) != fmt.Sprint(configmodels.AdminRole) {
		t.Fatalf("the deploy agent's account must be an admin, got role %v", db.doc["role"])
	}
	if db.doc["password"] == "Tossi-0123456789abcdef" {
		t.Fatal("the password must be stored hashed")
	}
	// it is not a person: never "the first account", never listed
	if f := configmodels.PeopleFilter(); fmt.Sprint(f["username"]) != fmt.Sprint(bson.M{"$ne": "tossi-admin"}) {
		t.Fatalf("people filter: %v", f)
	}
}

func TestWithNoServiceAccountNothingIsWrittenAndEveryAccountIsAPerson(t *testing.T) {
	db := &accountsDB{}
	old := dbadapter.WebuiDBClient
	dbadapter.WebuiDBClient = db
	t.Cleanup(func() { dbadapter.WebuiDBClient = old })
	t.Setenv("TOSSI_NMS_USER", "")
	t.Setenv("TOSSI_NMS_PASSWORD", "")
	ensureServiceAccount()
	if db.doc != nil || len(configmodels.PeopleFilter()) != 0 {
		t.Fatal("no service account: nothing written, no account left out")
	}
}
