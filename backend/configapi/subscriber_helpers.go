// SPDX-License-Identifier: Apache-2.0
// Copyright 2025 Canonical Ltd.

package configapi

import (
	"context"
	"encoding/json"
	"fmt"
	tossilog "github.com/TOSSI-Foundation/Tossi-libs/util/logger"
	"net/http"

	"github.com/TOSSI-Foundation/tossi-nms/backend/logger"
	"github.com/TOSSI-Foundation/tossi-nms/configmodels"
	"github.com/TOSSI-Foundation/tossi-nms/dbadapter"
	"github.com/TOSSI-Foundation/tossi-nms/models"
	"go.mongodb.org/mongo-driver/bson"
	"go.mongodb.org/mongo-driver/mongo"
)

func subscriberAuthenticationDataGet(imsi string) (authSubData *models.AuthenticationSubscription) {
	filter := bson.M{"ueId": imsi}
	authSubDataInterface, err := dbadapter.AuthDBClient.RestfulAPIGetOne(authSubsDataColl, filter)
	if err != nil {
		logger.DbLog.Errorw("Authentication record could not be read", "imsi", imsi, "error", err)
		return
	}
	err = json.Unmarshal(configmodels.MapToByte(fromStoredAuth(authSubDataInterface)), &authSubData)
	if err != nil {
		logger.DbLog.Errorw("Authentication record could not be decoded", "imsi", imsi)
		return
	}
	return authSubData
}

func subscriberAuthenticationDataCreate(imsi string, authSubData *models.AuthenticationSubscription) error {
	rwLock.Lock()
	defer rwLock.Unlock()
	filter := bson.M{"ueId": imsi}
	authDataBsonA := toCoreAuth(authSubData, imsi)
	// write to AuthDB
	if _, err := dbadapter.AuthDBClient.RestfulAPIPost(authSubsDataColl, filter, authDataBsonA); err != nil {
		logger.DbLog.Errorw("Authentication data not updated", "error", err)
		return err
	}
	logger.WebUILog.Infow("Authentication data updated", "imsi", imsi)
	// write to CommonDB
	basicAmData := map[string]any{"ueId": imsi}
	basicDataBson := configmodels.ToBsonM(basicAmData)
	if _, err := dbadapter.CommonDBClient.RestfulAPIPost(amDataColl, filter, basicDataBson); err != nil {
		logger.DbLog.Errorw("AM data not updated", "error", err)
		// rollback AuthDB operation
		if cleanupErr := dbadapter.AuthDBClient.RestfulAPIDeleteOne(authSubsDataColl, filter); cleanupErr != nil {
			logger.DbLog.Errorw("Rollback after an authentication data change failed", "error", cleanupErr)
			return fmt.Errorf("authData update failed: %w, rollback failed: %+v", err, cleanupErr)
		}
		return fmt.Errorf("authData update failed, rolled back AuthDB change: %w", err)
	}
	logger.WebUILog.Infow("AM data updated", "imsi", imsi)
	return nil
}

func subscriberAuthenticationDataUpdate(imsi string, authSubData *models.AuthenticationSubscription) error {
	rwLock.Lock()
	defer rwLock.Unlock()
	filter := bson.M{"ueId": imsi}
	authDataBsonA := toCoreAuth(authSubData, imsi)
	// get backup
	backup, err := dbadapter.AuthDBClient.RestfulAPIGetOne(authSubsDataColl, filter)
	if err != nil {
		logger.DbLog.Errorw("Authentication data backup could not be read", "error", err)
	}
	// write to AuthDB
	if _, err = dbadapter.AuthDBClient.RestfulAPIPutOne(authSubsDataColl, filter, authDataBsonA); err != nil {
		logger.DbLog.Errorw("Authentication data not updated", "error", err)
		return err
	}
	logger.WebUILog.Debugw("Authentication data updated", "imsi", imsi)
	// write to CommonDB
	basicAmData := map[string]any{"ueId": imsi}
	basicDataBson := configmodels.ToBsonM(basicAmData)
	if _, err = dbadapter.CommonDBClient.RestfulAPIPutOne(amDataColl, filter, basicDataBson); err != nil {
		logger.DbLog.Errorw("AM data not updated", "error", err)
		// restore old auth data if any
		if backup != nil {
			_, err = dbadapter.AuthDBClient.RestfulAPIPutOne(authSubsDataColl, filter, backup)
			if err != nil {
				logger.DbLog.Errorw("Authentication data backup could not be restored", "error", err)
			}
		}
		return fmt.Errorf("authData update failed, rolled back AuthDB change: %w", err)
	}
	logger.WebUILog.Debugw("AM data updated", "imsi", imsi)
	return nil
}

func subscriberAuthenticationDataDelete(imsi string) error {
	rwLock.Lock()
	defer rwLock.Unlock()
	logger.WebUILog.Debugw("Delete authentication subscription from authenticationSubscription collection", "imsi", imsi)
	filter := bson.M{"ueId": imsi}

	origAuthData, getErr := dbadapter.AuthDBClient.RestfulAPIGetOne(authSubsDataColl, filter)
	if getErr != nil {
		logger.DbLog.Errorw("Authentication record could not be read before its delete", "error", getErr)
		return getErr
	}

	// delete in AuthDB
	err := dbadapter.AuthDBClient.RestfulAPIDeleteOne(authSubsDataColl, filter)
	if err != nil {
		logger.DbLog.Errorw("Authentication record could not be deleted", "error", err)
		return err
	}
	logger.WebUILog.Debugw("Successfully deleted authentication subscription from authenticationSubscription collection", "imsi", tossilog.Lazy(imsi))

	err = dbadapter.CommonDBClient.RestfulAPIDeleteOne(amDataColl, filter)
	if err != nil {
		logger.DbLog.Errorw("AM data could not be deleted: rolling back the authentication record", "error", err)
		// rollback AuthDB operation
		if origAuthData != nil {
			_, restoreErr := dbadapter.AuthDBClient.RestfulAPIPost(authSubsDataColl, filter, origAuthData)
			if restoreErr != nil {
				logger.DbLog.Errorw("Rollback after an AM data delete failed", "error", restoreErr)
				return fmt.Errorf("amData delete failed: %w, rollback failed: %w", err, restoreErr)
			}
			return fmt.Errorf("amData delete failed, rolled back AuthDB change: %w", err)
		}
		return fmt.Errorf("amData delete failed, unable to rollback AuthDB change: %w", err)
	}
	logger.WebUILog.Debugw("Successfully deleted authentication subscription from amData collection", "imsi", imsi)
	return nil
}

func getDeletedImsisList(group, prevGroup *configmodels.DeviceGroups) (dimsis []string) {
	if prevGroup == nil {
		return
	}

	if group == nil {
		return prevGroup.Imsis
	}

	for _, pimsi := range prevGroup.Imsis {
		var found bool
		for _, imsi := range group.Imsis {
			if pimsi == imsi {
				found = true
			}
		}
		if !found {
			dimsis = append(dimsis, pimsi)
		}
	}
	return
}

func removeSubscriberEntriesRelatedToDeviceGroups(mcc, mnc, imsi string) error {
	filterImsiOnly := bson.M{"ueId": "imsi-" + imsi}
	filter := bson.M{"ueId": "imsi-" + imsi, "servingPlmnId": mcc + mnc}
	sessionRunner := dbadapter.GetSessionRunner(dbadapter.CommonDBClient)

	err := sessionRunner(context.TODO(), func(sc mongo.SessionContext) error {
		// AM policy
		err := dbadapter.CommonDBClient.RestfulAPIDeleteOneWithContext(sc, amPolicyDataColl, filterImsiOnly)
		if err != nil {
			logger.DbLog.Errorw("AM policy data not deleted", "imsi", imsi, "error", err)
			return err
		}
		// SM policy
		err = dbadapter.CommonDBClient.RestfulAPIDeleteOneWithContext(sc, smPolicyDataColl, filterImsiOnly)
		if err != nil {
			logger.DbLog.Errorw("SM policy data not deleted", "imsi", imsi, "error", err)
			return err
		}
		// AM data
		err = dbadapter.CommonDBClient.RestfulAPIDeleteOneWithContext(sc, amDataColl, filter)
		if err != nil {
			logger.DbLog.Errorw("AM data not deleted", "imsi", imsi, "error", err)
			return err
		}
		// SM data
		err = dbadapter.CommonDBClient.RestfulAPIDeleteOneWithContext(sc, smDataColl, filter)
		if err != nil {
			logger.DbLog.Errorw("SM data not deleted", "imsi", imsi, "error", err)
			return err
		}
		// SMF selection
		err = dbadapter.CommonDBClient.RestfulAPIDeleteOneWithContext(sc, smfSelDataColl, filter)
		if err != nil {
			logger.DbLog.Errorw("SMF selection data not deleted", "imsi", imsi, "error", err)
			return err
		}
		return nil
	})
	if err != nil {
		logger.DbLog.Errorw("Subscriber entries of the device groups not deleted", "imsi", imsi, "error", err)
		return err
	}
	logger.DbLog.Debugw("Succeeded to delete subscriber entries related to device groups", "imsi", imsi)
	return nil
}

func updateSubscriberInDeviceGroups(imsi string) (int, error) {
	filterByImsi := bson.M{
		"imsis": imsi,
	}
	rawDeviceGroups, err := dbadapter.CommonDBClient.RestfulAPIGetMany(devGroupDataColl, filterByImsi)
	if err != nil {
		logger.DbLog.Errorw("Device groups could not be read from the database", "error", err)
		return http.StatusInternalServerError, err
	}
	for _, rawDeviceGroup := range rawDeviceGroups {
		var deviceGroup configmodels.DeviceGroups
		if err = json.Unmarshal(configmodels.MapToByte(rawDeviceGroup), &deviceGroup); err != nil {
			logger.DbLog.Errorw("Device group record could not be decoded", "error", err)
			return http.StatusInternalServerError, err
		}
		filteredImsis := []string{}
		for _, currImsi := range deviceGroup.Imsis {
			if currImsi != imsi {
				filteredImsis = append(filteredImsis, currImsi)
			}
		}
		deviceGroup.Imsis = filteredImsis
		prevDevGroup := getDeviceGroupByName(deviceGroup.DeviceGroupName)
		if statusCode, err := handleDeviceGroupPost(&deviceGroup, prevDevGroup); err != nil {
			logger.ConfigLog.Errorw("Device group could not be stored", "group", deviceGroup.DeviceGroupName, "error", err)
			return statusCode, err
		}
	}

	return http.StatusOK, nil
}
