// SPDX-FileCopyrightText: 2021 Open Networking Foundation <info@opennetworking.org>
// SPDX-FileCopyrightText: 2024 Canonical Ltd
// SPDX-License-Identifier: Apache-2.0

package configapi

import (
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"sync"

	"github.com/TOSSI-Foundation/tossi-nms/backend/logger"
	"github.com/TOSSI-Foundation/tossi-nms/configmodels"
	"github.com/TOSSI-Foundation/tossi-nms/dbadapter"
	"github.com/TOSSI-Foundation/tossi-nms/models"
	"go.mongodb.org/mongo-driver/bson"
)

var rwLock sync.RWMutex

const (
	KBPS = 1000
	MBPS = 1000000
	GBPS = 1000000000
)

func deviceGroupDeleteHelper(groupName string) error {
	logger.ConfigLog.Infow("Device group delete request received", "group", groupName)
	if err := updateDeviceGroupInNetworkSlices(groupName); err != nil {
		return fmt.Errorf("error updating device group: %s in network slices: %+v", groupName, err)
	}
	if err := handleDeviceGroupDelete(groupName); err != nil {
		return fmt.Errorf("error deleting device group %s: %+v", groupName, err)
	}
	return nil
}

func updateDeviceGroupInNetworkSlices(groupName string) error {
	filterByDeviceGroup := bson.M{"site-device-group": groupName}
	rawNetworkSlices, err := dbadapter.CommonDBClient.RestfulAPIGetMany(sliceDataColl, filterByDeviceGroup)
	if err != nil {
		logger.DbLog.Errorw("Network slices could not be read from the database", "error", err)
		return err
	}
	var errorOccurred bool
	for _, rawNetworkSlice := range rawNetworkSlices {
		var networkSlice configmodels.Slice
		if err = json.Unmarshal(configmodels.MapToByte(rawNetworkSlice), &networkSlice); err != nil {
			logger.DbLog.Errorw("Network slice record could not be decoded", "record", fmt.Sprint(rawNetworkSlice))
			errorOccurred = true
			continue
		}
		prevSlice := getSliceByName(networkSlice.SliceName)
		networkSlice.SiteDeviceGroup = slices.DeleteFunc(networkSlice.SiteDeviceGroup, func(existingDG string) bool {
			return groupName == existingDG
		})
		if statusCode, err := updateNS(networkSlice, *prevSlice); err != nil {
			logger.ConfigLog.Errorw("Network slice could not be updated", "slice", networkSlice.SliceName, "status", statusCode, "error", err)
			errorOccurred = true
			continue
		}
	}
	if errorOccurred {
		return fmt.Errorf("one or more network slice updates failed (see logs)")
	}
	return nil
}

func deviceGroupPostHelper(requestDeviceGroup configmodels.DeviceGroups, groupName string) (int, error) {
	ipdomain := &requestDeviceGroup.IpDomainExpanded
	logger.ConfigLog.Infow("Device group received", "group", groupName, "imsis", len(requestDeviceGroup.Imsis),
		"imsi_list", strings.Join(requestDeviceGroup.Imsis, ","), "ip_domain", requestDeviceGroup.IpDomainName,
		"dnn", ipdomain.Dnn, "ue_pool", ipdomain.UeIpPool, "dns_primary", ipdomain.DnsPrimary,
		"dns_secondary", ipdomain.DnsSecondary, "mtu", ipdomain.Mtu)

	if ipdomain.UeDnnQos != nil {
		ipdomain.UeDnnQos.DnnMbrDownlink = convertToBps(ipdomain.UeDnnQos.DnnMbrDownlink, ipdomain.UeDnnQos.BitrateUnit)
		if ipdomain.UeDnnQos.DnnMbrDownlink < 0 {
			ipdomain.UeDnnQos.DnnMbrDownlink = math.MaxInt64
		}
		ipdomain.UeDnnQos.DnnMbrUplink = convertToBps(ipdomain.UeDnnQos.DnnMbrUplink, ipdomain.UeDnnQos.BitrateUnit)
		if ipdomain.UeDnnQos.DnnMbrUplink < 0 {
			ipdomain.UeDnnQos.DnnMbrUplink = math.MaxInt64
		}
		logger.ConfigLog.Infow("Device group bit rates", "group", groupName,
			"mbr_dl_bps", ipdomain.UeDnnQos.DnnMbrDownlink, "mbr_ul_bps", ipdomain.UeDnnQos.DnnMbrUplink)
	}

	prevDevGroup := getDeviceGroupByName(groupName)
	requestDeviceGroup.DeviceGroupName = groupName
	if prevDevGroup == nil {
		logger.ConfigLog.Infow("Creating a device group", "group", groupName)
		statusCode, err := createDG(&requestDeviceGroup)
		if err != nil {
			return statusCode, err
		}
	} else {
		statusCode, err := updateDG(&requestDeviceGroup, prevDevGroup)
		if err != nil {
			return statusCode, err
		}
	}

	return http.StatusOK, nil
}

func createDG(devGroup *configmodels.DeviceGroups) (int, error) {
	if statusCode, err := handleDeviceGroupPost(devGroup, nil); err != nil {
		logger.ConfigLog.Errorw("Device group could not be created", "group", devGroup.DeviceGroupName, "error", err)
		return statusCode, err
	}
	return http.StatusOK, nil
}

func updateDG(devGroup *configmodels.DeviceGroups, prevDevGroup *configmodels.DeviceGroups) (int, error) {
	if statusCode, err := handleDeviceGroupPost(devGroup, prevDevGroup); err != nil {
		logger.ConfigLog.Errorw("Device group could not be updated", "group", devGroup.DeviceGroupName, "error", err)
		return statusCode, err
	}
	return http.StatusOK, nil
}

func convertToBps(val int64, unit string) int64 {
	switch strings.ToLower(unit) {
	case "bps":
		return val
	case "kbps":
		return val * KBPS
	case "mbps":
		return val * MBPS
	case "gbps":
		return val * GBPS
	default:
		logger.ConfigLog.Warnw("Bit rate unit not known: using bps", "unit", unit)
		return val
	}
}

func handleDeviceGroupPost(devGroup *configmodels.DeviceGroups, prevDevGroup *configmodels.DeviceGroups) (int, error) {
	filter := bson.M{"group-name": devGroup.DeviceGroupName}
	devGroupDataBsonA := configmodels.ToBsonM(devGroup)
	result, err := dbadapter.CommonDBClient.RestfulAPIPost(devGroupDataColl, filter, devGroupDataBsonA)
	if err != nil {
		logger.DbLog.Errorw("Device group could not be stored", "group", devGroup.DeviceGroupName, "error", err)
		return http.StatusInternalServerError, err
	}
	logger.DbLog.Infow("Device group stored", "group", devGroup.DeviceGroupName, "result", result)

	statusCode, err := syncDeviceGroupSubscriber(devGroup, prevDevGroup)
	if err != nil {
		logger.WebUILog.Errorw("Device group subscribers not synced", "group", devGroup.DeviceGroupName, "error", err)
		return statusCode, err
	}
	logger.DbLog.Debugw("Succeeded to post device group data", "device_group_name", devGroup.DeviceGroupName)
	return http.StatusOK, nil
}

func syncDeviceGroupSubscriber(devGroup *configmodels.DeviceGroups, prevDevGroup *configmodels.DeviceGroups) (int, error) {
	rwLock.Lock()
	defer rwLock.Unlock()
	slice := findSliceByDeviceGroup(devGroup.DeviceGroupName)
	if slice == nil {
		logger.WebUILog.Infow("Device group is in no network slice: nothing to sync", "group", devGroup.DeviceGroupName)
		return http.StatusOK, nil
	}
	logger.WebUILog.Infow("Device group is part of a network slice", "group", devGroup.DeviceGroupName, "slice", slice.SliceName)
	if slice.SliceId.Sst == "" {
		err := fmt.Errorf("missing SST in slice %s", slice.SliceName)
		logger.DbLog.Errorw("Network slice has no SST", "slice", slice.SliceName)
		return http.StatusBadRequest, err
	}
	sVal, err := strconv.ParseUint(slice.SliceId.Sst, 10, 32)
	if err != nil {
		logger.DbLog.Errorw("Network slice SST not valid", "sst", slice.SliceId.Sst)
		return http.StatusBadRequest, err
	}
	snssai := &models.Snssai{
		Sd:  slice.SliceId.Sd,
		Sst: int32(sVal),
	}
	var errorOccured bool
	for _, imsi := range devGroup.Imsis {
		/* update all current IMSIs */
		if subscriberAuthenticationDataGet("imsi-"+imsi) != nil {
			// all of the subscriber's DNNs in this slice, this group's as it is now: written with one, the others'
			// DNNs for this IMSI were replaced
			err = updatePolicyAndProvisionedData(imsi, slice.SiteInfo.Plmn.Mcc, slice.SiteInfo.Plmn.Mnc, snssai,
				sliceDnns(*slice, imsi, devGroup))
			if err != nil {
				logger.DbLog.Errorw("Policy and provisioned data not updated", "imsi", imsi, "error", err)
				errorOccured = true
			}
		}
	}
	// delete IMSI's that are removed
	dimsis := getDeletedImsisList(devGroup, prevDevGroup)
	for _, imsi := range dimsis {
		err = removeSubscriberEntriesRelatedToDeviceGroups(slice.SiteInfo.Plmn.Mcc, slice.SiteInfo.Plmn.Mnc, imsi)
		if err != nil {
			logger.ConfigLog.Errorw("Subscriber entries of a removed IMSI not deleted", "imsi", imsi, "error", err)
			errorOccured = true
		}
	}

	if errorOccured {
		return http.StatusInternalServerError, fmt.Errorf("syncDeviceGroupSubscriber failed, please check logs")
	} else {
		return http.StatusOK, nil
	}
}

func handleDeviceGroupDelete(groupName string) error {
	rwLock.Lock()
	defer rwLock.Unlock()
	filter := bson.M{"group-name": groupName}
	err := dbadapter.CommonDBClient.RestfulAPIDeleteOne(devGroupDataColl, filter)
	if err != nil {
		logger.DbLog.Errorw("Device group could not be deleted", "group", groupName, "error", err)
		return err
	}
	logger.DbLog.Debugw("Succeeded to device group data", "group_name", groupName)
	return nil
}

func getDeviceGroupByName(name string) *configmodels.DeviceGroups {
	filter := bson.M{"group-name": name}
	devGroupDataInterface, err := dbadapter.CommonDBClient.RestfulAPIGetOne(devGroupDataColl, filter)
	if err != nil {
		logger.DbLog.Warnw("Device group could not be read from the database", "group", name, "error", err)
		return nil
	}
	var devGroupData configmodels.DeviceGroups
	err = json.Unmarshal(configmodels.MapToByte(devGroupDataInterface), &devGroupData)
	if err != nil {
		logger.DbLog.Errorw("Device group record could not be decoded", "record", fmt.Sprint(devGroupDataInterface))
		return nil
	}
	return &devGroupData
}

func findSliceByDeviceGroup(DevGroupName string) *configmodels.Slice {
	for _, slice := range getSlices() {
		for _, dgName := range slice.SiteDeviceGroup {
			if dgName == DevGroupName {
				logger.WebUILog.Infow("Device group is part of a network slice", "group", dgName, "slice", slice.SliceName)
				return slice
			}
		}
	}
	return nil
}
