// SPDX-FileCopyrightText: 2026 coRAN LABS Private Limited
// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

package webui_service

import (
	"os"
	"time"

	"github.com/TOSSI-Foundation/tossi-nms/backend/logger"
	"github.com/TOSSI-Foundation/tossi-nms/configmodels"
	"github.com/TOSSI-Foundation/tossi-nms/dbadapter"
	"go.mongodb.org/mongo-driver/bson"
)

// serviceAccountRetry is how long to wait before trying the database again.
var serviceAccountRetry = 5 * time.Second

// ensureServiceAccount keeps the deploy agent's account (TOSSI_NMS_USER / TOSSI_NMS_PASSWORD, from the install's
// secrets) in this NMS as an admin, with the install's password: the deploy agent writes each core's network settings
// and subscribers through it. It is not a person's account (configmodels.PeopleFilter). Retried until the database
// answers; nothing to do when the install gave no such account.
func ensureServiceAccount() {
	user, pass := os.Getenv("TOSSI_NMS_USER"), os.Getenv("TOSSI_NMS_PASSWORD")
	if user == "" || pass == "" {
		return
	}
	for try := 0; ; try++ {
		var err error
		if dbadapter.WebuiDBClient != nil {
			var dbUser *configmodels.DBUserAccount
			if dbUser, err = configmodels.CreateNewDBUserAccount(user, pass, configmodels.AdminRole); err == nil {
				_, err = dbadapter.WebuiDBClient.RestfulAPIPutOne(configmodels.UserAccountDataColl,
					bson.M{"username": user}, configmodels.ToBsonM(dbUser))
			}
			if err == nil {
				logger.InitLog.Infow("Deploy agent account ready")
				return
			}
		}
		if try == 0 {
			logger.InitLog.Warnw("Deploy agent account not ready yet, retrying", "error", err)
		}
		time.Sleep(serviceAccountRetry)
	}
}
