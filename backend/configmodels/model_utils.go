// SPDX-FileCopyrightText: 2024 Open Networking Foundation <info@opennetworking.org>
// SPDX-FileCopyrightText: 2024 Canonical Ltd
//
// SPDX-License-Identifier: Apache-2.0

package configmodels

import (
	"encoding/json"

	"github.com/TOSSI-Foundation/tossi-nms/backend/logger"
	"go.mongodb.org/mongo-driver/bson"
)

func ToBsonM(data any) (ret bson.M) {
	tmp, err := json.Marshal(data)
	if err != nil {
		logger.DbLog.Errorw("Data could not be encoded")
		return nil
	}
	err = json.Unmarshal(tmp, &ret)
	if err != nil {
		logger.DbLog.Errorw("Data could not be decoded")
		return nil
	}
	return ret
}

func MapToByte(data map[string]any) (ret []byte) {
	ret, err := json.Marshal(data)
	if err != nil {
		logger.DbLog.Errorw("Data could not be encoded")
		return nil
	}
	return ret
}
