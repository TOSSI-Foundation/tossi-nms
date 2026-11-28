// SPDX-License-Identifier: Apache-2.0
// Copyright 2025 Canonical Ltd.

package configapi

import (
	"encoding/json"
	"fmt"
	tossilog "github.com/TOSSI-Foundation/Tossi-libs/util/logger"
	"math"
	"net/http"
	"os/exec"
	"slices"
	"strconv"
	"strings"

	"github.com/TOSSI-Foundation/tossi-nms/backend/factory"
	"github.com/TOSSI-Foundation/tossi-nms/backend/logger"
	"github.com/TOSSI-Foundation/tossi-nms/configmodels"
	"github.com/TOSSI-Foundation/tossi-nms/dbadapter"
	"github.com/gin-gonic/gin"
	"github.com/TOSSI-Foundation/tossi-nms/models"
	"go.mongodb.org/mongo-driver/bson"
)

var execCommand = exec.Command

func networkSliceDeleteHelper(sliceName string) error {
	if err := handleNetworkSliceDelete(sliceName); err != nil {
		logger.ConfigLog.Errorw("Network slice could not be deleted", "slice", sliceName, "error", err)
		return err
	}
	return nil
}

func networkSlicePostHelper(c *gin.Context, sliceName string) (int, error) {
	logger.ConfigLog.Infow("Network slice received", "slice", sliceName)
	requestSlice, err := parseAndValidateSliceRequest(c, sliceName)
	if err != nil {
		return http.StatusBadRequest, err
	}

	logSliceMetadata(requestSlice)
	normalizeApplicationFilteringRules(&requestSlice)
	requestSlice.SliceName = sliceName
	prevSlice := getSliceByName(sliceName)

	if prevSlice == nil {
		logger.ConfigLog.Infow("Adding a network slice", "slice", sliceName)
		if statusCode, err := createNS(requestSlice); err != nil {
			logger.ConfigLog.Errorw("Network slice could not be created", "slice", sliceName, "error", err)
			return statusCode, err
		}
	} else {
		if statusCode, err := updateNS(requestSlice, *prevSlice); err != nil {
			logger.ConfigLog.Errorw("Network slice could not be updated", "slice", sliceName, "error", err)
			return statusCode, err
		}
	}
	return http.StatusOK, nil
}

func parseAndValidateSliceRequest(c *gin.Context, sliceName string) (configmodels.Slice, error) {
	var request configmodels.Slice

	ct := strings.Split(c.GetHeader("Content-Type"), ";")[0]
	if ct != "application/json" {
		return request, fmt.Errorf("unsupported content-type: %s", ct)
	}

	if err := c.ShouldBindJSON(&request); err != nil {
		return request, fmt.Errorf("JSON bind error: %+v", err)
	}

	for _, gnb := range request.SiteInfo.GNodeBs {
		if !isValidName(gnb.Name) {
			return request, fmt.Errorf("invalid gNB name `%s` in Network Slice %s", gnb.Name, sliceName)
		}
		if !isValidGnbTac(gnb.Tac) {
			return request, fmt.Errorf("invalid TAC %d for gNB %s in Network Slice %s", gnb.Tac, gnb.Name, sliceName)
		}
	}

	slices.Sort(request.SiteDeviceGroup)
	request.SiteDeviceGroup = slices.Compact(request.SiteDeviceGroup)

	return request, nil
}

// logSliceMetadata writes what a network slice holds as one line: its ID, device groups, site, PLMN, gNBs
// (name:TAC) and UPF.
func logSliceMetadata(slice configmodels.Slice) {
	site := slice.SiteInfo
	gnbs := make([]string, 0, len(site.GNodeBs))
	for _, gnb := range site.GNodeBs {
		gnbs = append(gnbs, fmt.Sprintf("%s:%d", gnb.Name, gnb.Tac))
	}
	logger.ConfigLog.Infow("Network slice details", "slice", slice.SliceName, "sst", slice.SliceId.Sst,
		"sd", slice.SliceId.Sd, "device_groups", strings.Join(slice.SiteDeviceGroup, ","), "site", site.SiteName,
		"plmn", site.Plmn.Mcc+"-"+site.Plmn.Mnc, "gnbs", strings.Join(gnbs, ","), "upf", fmt.Sprint(site.Upf))
}

func normalizeApplicationFilteringRules(slice *configmodels.Slice) {
	for i := range slice.ApplicationFilteringRules {
		rule := &slice.ApplicationFilteringRules[i]

		ul := convertToBps(int64(rule.AppMbrUplink), rule.BitrateUnit)
		rule.AppMbrUplink = convertBitrateToInt32(ul)

		dl := convertToBps(int64(rule.AppMbrDownlink), rule.BitrateUnit)
		rule.AppMbrDownlink = convertBitrateToInt32(dl)

		fields := []any{"index", i, "rule", rule.RuleName, "action", rule.Action, "endpoint", rule.Endpoint,
			"mbr_ul_bps", rule.AppMbrUplink, "mbr_dl_bps", rule.AppMbrDownlink}
		if rule.TrafficClass != nil {
			fields = append(fields, "traffic_class", rule.TrafficClass.Name, "qci", rule.TrafficClass.Qci)
		}
		logger.ConfigLog.Infow("Application filtering rule", fields...)
	}
}

func convertBitrateToInt32(bitrate int64) int32 {
	if bitrate < 0 || bitrate > math.MaxInt32 {
		return math.MaxInt32
	}
	return int32(bitrate)
}

func createNS(slice configmodels.Slice) (int, error) {
	if statusCode, err := handleNetworkSlicePost(slice, configmodels.Slice{}); err != nil {
		logger.ConfigLog.Errorw("Network slice could not be created", "slice", slice.SliceName, "error", err)
		return statusCode, err
	}
	return http.StatusOK, nil
}

func updateNS(slice, prevSlice configmodels.Slice) (int, error) {
	if statusCode, err := handleNetworkSlicePost(slice, prevSlice); err != nil {
		logger.ConfigLog.Errorw("Network slice could not be updated", "slice", slice.SliceName, "error", err)
		return statusCode, err
	}
	return http.StatusOK, nil
}

func handleNetworkSlicePost(slice configmodels.Slice, prevSlice configmodels.Slice) (int, error) {
	filter := bson.M{"slice-name": slice.SliceName}
	sliceDataBsonA := configmodels.ToBsonM(slice)
	_, err := dbadapter.CommonDBClient.RestfulAPIPost(sliceDataColl, filter, sliceDataBsonA)
	if err != nil {
		logger.DbLog.Errorw("Network slice could not be stored", "slice", slice.SliceName, "error", err)
		return http.StatusInternalServerError, err
	}
	logger.DbLog.Debugw("Succeeded to post slice data", "slice_name", slice.SliceName)

	statusCode, err := syncSubscribersOnSliceCreateOrUpdate(slice, prevSlice)
	if err != nil {
		return statusCode, err
	}
	if factory.WebUIConfig.Configuration.SendPebbleNotifications {
		err = sendPebbleNotification("tossi.org/nms/networkslice/create")
		if err != nil {
			logger.ConfigLog.Warnw("Configuration change notification (Pebble) not sent: continuing", "error", err.Error())
		}
	}
	return http.StatusOK, nil
}

func sendPebbleNotification(key string) error {
	cmd := execCommand("pebble", "notify", key)
	if err := cmd.Run(); err != nil {
		return fmt.Errorf("couldn't execute a pebble notify: %+v", err)
	}
	logger.ConfigLog.Infow("Configuration change notification (Pebble) sent")
	return nil
}

var syncSubscribersOnSliceDelete = func(slice *configmodels.Slice, prevSlice *configmodels.Slice) error {
	rwLock.Lock()
	defer rwLock.Unlock()
	if slice == nil && prevSlice != nil {
		logger.WebUILog.Debugw("Deleted slice", "slice_name", prevSlice.SliceName)
		return cleanupDeviceGroups(configmodels.Slice{}, *prevSlice)
	}
	return nil
}

var syncSubscribersOnSliceCreateOrUpdate = func(slice configmodels.Slice, prevSlice configmodels.Slice) (int, error) {
	rwLock.Lock()
	defer rwLock.Unlock()
	logger.WebUILog.Debugw("Insert/update Slice", "slice", tossilog.Lazy(slice))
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
	// every DNN a subscriber has in this slice — one per device group that lists it (internet, ims, ...): its records
	// are written once with all of them (written per device group, the last group's DNN replaced the others)
	perImsi := map[string][]dnnQos{}
	var order []string
	for _, dgName := range slice.SiteDeviceGroup {
		logger.ConfigLog.Debugw("DgName", "dg_name", dgName)
		devGroupConfig := getDeviceGroupByName(dgName)
		if devGroupConfig == nil {
			logger.ConfigLog.Warnw("Device group not found", "group", dgName)
			continue
		}

		for _, imsi := range devGroupConfig.Imsis {
			if subscriberAuthenticationDataGet("imsi-"+imsi) == nil {
				continue
			}
			if _, seen := perImsi[imsi]; !seen {
				order = append(order, imsi)
			}
			perImsi[imsi] = append(perImsi[imsi], dnnQos{
				dnn: devGroupConfig.IpDomainExpanded.Dnn, qos: devGroupConfig.IpDomainExpanded.UeDnnQos})
		}
	}
	for _, imsi := range order {
		err := updatePolicyAndProvisionedData(imsi, slice.SiteInfo.Plmn.Mcc, slice.SiteInfo.Plmn.Mnc, snssai, perImsi[imsi])
		if err != nil {
			logger.DbLog.Errorw("Policy and provisioned data not updated", "imsi", imsi, "error", err)
			return http.StatusInternalServerError, err
		}
	}
	if err := cleanupDeviceGroups(slice, prevSlice); err != nil {
		return http.StatusInternalServerError, err
	}
	return http.StatusOK, nil
}

func cleanupDeviceGroups(slice, prevSlice configmodels.Slice) error {
	dgnames := getDeletedDeviceGroupsList(slice, prevSlice)
	for _, dgName := range dgnames {
		devGroupConfig := getDeviceGroupByName(dgName)
		if devGroupConfig == nil {
			logger.ConfigLog.Warnw("Device group not found during cleanup", "group", dgName)
			continue
		}

		for _, imsi := range devGroupConfig.Imsis {
			mcc := prevSlice.SiteInfo.Plmn.Mcc
			mnc := prevSlice.SiteInfo.Plmn.Mnc
			if err := removeSubscriberEntriesRelatedToDeviceGroups(mcc, mnc, imsi); err != nil {
				logger.ConfigLog.Errorw("Subscriber entries not removed", "imsi", imsi, "error", err)
				return err
			}
		}
	}
	return nil
}

// sliceDnns: the DNNs a subscriber has in a slice — one per device group that lists it; `current` is used for its
// own group (the database may still hold that group's previous version)
func sliceDnns(slice configmodels.Slice, imsi string, current *configmodels.DeviceGroups) []dnnQos {
	var out []dnnQos
	for _, name := range slice.SiteDeviceGroup {
		dg := getDeviceGroupByName(name)
		if current != nil && name == current.DeviceGroupName {
			dg = current
		}
		if dg == nil {
			continue
		}
		for _, x := range dg.Imsis {
			if x == imsi {
				out = append(out, dnnQos{dnn: dg.IpDomainExpanded.Dnn, qos: dg.IpDomainExpanded.UeDnnQos})
				break
			}
		}
	}
	return out
}

// one data network of a subscriber in a slice: its DNN and that device group's QoS
type dnnQos struct {
	dnn string
	qos *configmodels.DeviceGroupsIpDomainExpandedUeDnnQos
}

func updatePolicyAndProvisionedData(imsi string, mcc string, mnc string, snssai *models.Snssai, dnns []dnnQos) error {
	if len(dnns) == 0 {
		return fmt.Errorf("no data network for IMSI %s", imsi)
	}
	err := updateAmPolicyData(imsi)
	if err != nil {
		return fmt.Errorf("updateAmPolicyData failed: %w", err)
	}
	err = updateSmPolicyData(snssai, dnns, imsi)
	if err != nil {
		return fmt.Errorf("updateSmPolicyData failed: %w", err)
	}
	err = updateAmProvisionedData(snssai, dnns[0].qos, mcc, mnc, imsi)
	if err != nil {
		return fmt.Errorf("updateAmProvisionedData failed: %w", err)
	}
	err = updateSmProvisionedData(snssai, mcc, mnc, dnns, imsi)
	if err != nil {
		return fmt.Errorf("updateSmProvisionedData failed: %w", err)
	}
	err = updateSmfSelectionProvisionedData(snssai, mcc, mnc, dnns, imsi)
	if err != nil {
		return fmt.Errorf("updateSmfSelectionProvisionedData failed: %w", err)
	}
	return nil
}

func updateAmPolicyData(imsi string) error {
	var amPolicy models.AmPolicyData
	amPolicy.SubscCats = append(amPolicy.SubscCats, "tossi")
	amPolicyDatBsonA := configmodels.ToBsonM(amPolicy)
	amPolicyDatBsonA["ueId"] = "imsi-" + imsi
	filter := bson.M{"ueId": "imsi-" + imsi}
	_, err := dbadapter.CommonDBClient.RestfulAPIPost(amPolicyDataColl, filter, amPolicyDatBsonA)
	if err != nil {
		logger.DbLog.Errorw("AM policy data not updated", "imsi", imsi, "error", err)
		return err
	}
	logger.DbLog.Debugw("Succeeded to update AM Policy Data", "imsi", imsi)
	return nil
}

func updateSmPolicyData(snssai *models.Snssai, dnns []dnnQos, imsi string) error {
	var smPolicyData models.SmPolicyData
	var smPolicySnssaiData models.SmPolicySnssaiData
	dnnData := map[string]models.SmPolicyDnnData{}
	for _, d := range dnns {
		dnnData[d.dnn] = models.SmPolicyDnnData{Dnn: d.dnn}
	}
	// smpolicydata
	smPolicySnssaiData.Snssai = snssai
	smPolicySnssaiData.SmPolicyDnnData = dnnData
	smPolicyData.SmPolicySnssaiData = make(map[string]models.SmPolicySnssaiData)
	smPolicyData.SmPolicySnssaiData[SnssaiModelsToHex(*snssai)] = smPolicySnssaiData
	smPolicyDatBsonA := configmodels.ToBsonM(smPolicyData)
	smPolicyDatBsonA["ueId"] = "imsi-" + imsi
	filter := bson.M{"ueId": "imsi-" + imsi}
	_, err := dbadapter.CommonDBClient.RestfulAPIPost(smPolicyDataColl, filter, smPolicyDatBsonA)
	if err != nil {
		logger.DbLog.Errorw("SM policy data not updated", "imsi", imsi, "error", err)
		return err
	}
	logger.DbLog.Debugw("Succeeded to update SM Policy Data", "imsi", imsi)
	return nil
}

func updateAmProvisionedData(snssai *models.Snssai, qos *configmodels.DeviceGroupsIpDomainExpandedUeDnnQos, mcc, mnc, imsi string) error {
	amData := models.AccessAndMobilitySubscriptionData{
		Gpsis: []string{
			"msisdn-" + msisdnForImsi(imsi, mcc, mnc),
		},
		Nssai: &models.Nssai{
			DefaultSingleNssais: []models.Snssai{*snssai},
			SingleNssais:        []models.Snssai{*snssai},
		},
		SubscribedUeAmbr: &models.AmbrRm{
			Downlink: ConvertToString(uint64(qos.DnnMbrDownlink)),
			Uplink:   ConvertToString(uint64(qos.DnnMbrUplink)),
		},
	}
	amDataBsonA := configmodels.ToBsonM(amData)
	amDataBsonA["ueId"] = "imsi-" + imsi
	amDataBsonA["servingPlmnId"] = mcc + mnc
	filter := bson.M{
		"ueId": "imsi-" + imsi,
		"$or": []bson.M{
			{"servingPlmnId": mcc + mnc},
			{"servingPlmnId": bson.M{"$exists": false}},
		},
	}
	_, err := dbadapter.CommonDBClient.RestfulAPIPost(amDataColl, filter, amDataBsonA)
	if err != nil {
		logger.DbLog.Errorw("AM provisioned data not updated", "imsi", imsi, "error", err)
		return err
	}
	logger.DbLog.Debugw("Succeeded to update AM provisioned Data", "imsi", imsi)
	return nil
}

func updateSmProvisionedData(snssai *models.Snssai, mcc, mnc string, dnns []dnnQos, imsi string) error {
	conf := map[string]models.DnnConfiguration{}
	for _, d := range dnns {
		conf[d.dnn] = models.DnnConfiguration{
			PduSessionTypes: &models.PduSessionTypes{
				DefaultSessionType:  models.PduSessionType_IPV4,
				AllowedSessionTypes: []models.PduSessionType{models.PduSessionType_IPV4},
			},
			SscModes: &models.SscModes{
				DefaultSscMode: models.SscMode__1,
				AllowedSscModes: []models.SscMode{
					"SSC_MODE_2",
					"SSC_MODE_3",
				},
			},
			SessionAmbr: &models.Ambr{
				Downlink: ConvertToString(uint64(d.qos.DnnMbrDownlink)),
				Uplink:   ConvertToString(uint64(d.qos.DnnMbrUplink)),
			},
			Var5gQosProfile: &models.SubscribedDefaultQos{
				Var5qi: 9,
				// both pre-emption fields are required by the core (openapi v2): left empty, the UDM cannot read
				// the record and every PDU session fails with SubscriptionError (live 2026-10-29)
				Arp:           defaultSessionArp(8),
				PriorityLevel: 8,
			},
		}
	}
	smData := models.SessionManagementSubscriptionData{
		SingleNssai:       snssai,
		DnnConfigurations: conf,
	}
	smDataBsonA := toCoreSmData(configmodels.ToBsonM(smData))
	smDataBsonA["ueId"] = "imsi-" + imsi
	smDataBsonA["servingPlmnId"] = mcc + mnc
	filter := bson.M{"ueId": "imsi-" + imsi, "servingPlmnId": mcc + mnc}
	// replaced, not merged: a merge would keep an earlier record's keys beside these
	if err := dbadapter.CommonDBClient.RestfulAPIDeleteOne(smDataColl, filter); err != nil {
		logger.DbLog.Warnw("Previous SM provisioned data not cleared", "imsi", imsi, "error", err)
	}
	_, err := dbadapter.CommonDBClient.RestfulAPIPost(smDataColl, filter, smDataBsonA)
	if err != nil {
		logger.DbLog.Errorw("SM provisioned data not updated", "imsi", imsi, "error", err)
		return err
	}
	logger.DbLog.Debugw("Updated SM provisioned Data", "imsi", imsi)
	return nil
}

func updateSmfSelectionProvisionedData(snssai *models.Snssai, mcc, mnc string, dnns []dnnQos, imsi string) error {
	var infos []models.DnnInfo
	for _, d := range dnns {
		infos = append(infos, models.DnnInfo{Dnn: d.dnn})
	}
	smfSelData := models.SmfSelectionSubscriptionData{
		SubscribedSnssaiInfos: map[string]models.SnssaiInfo{
			SnssaiModelsToHex(*snssai): {
				DnnInfos: infos,
			},
		},
	}
	smfSelecDataBsonA := configmodels.ToBsonM(smfSelData)
	smfSelecDataBsonA["ueId"] = "imsi-" + imsi
	smfSelecDataBsonA["servingPlmnId"] = mcc + mnc
	filter := bson.M{"ueId": "imsi-" + imsi, "servingPlmnId": mcc + mnc}
	_, err := dbadapter.CommonDBClient.RestfulAPIPost(smfSelDataColl, filter, smfSelecDataBsonA)
	if err != nil {
		logger.DbLog.Errorw("SMF selection data not updated", "imsi", imsi, "error", err)
		return err
	}
	logger.DbLog.Debugw("Updated SMF selection provisioned data", "imsi", imsi)
	return nil
}

func SnssaiModelsToHex(snssai models.Snssai) string {
	sst := fmt.Sprintf("%02x", snssai.Sst)
	return sst + snssai.Sd
}

func ConvertToString(val uint64) string {
	var mbVal, gbVal, kbVal uint64
	kbVal = val / 1000
	mbVal = val / 1000000
	gbVal = val / 1000000000
	var retStr string
	if gbVal != 0 {
		retStr = strconv.FormatUint(gbVal, 10) + " Gbps"
	} else if mbVal != 0 {
		retStr = strconv.FormatUint(mbVal, 10) + " Mbps"
	} else if kbVal != 0 {
		retStr = strconv.FormatUint(kbVal, 10) + " Kbps"
	} else {
		retStr = strconv.FormatUint(val, 10) + " bps"
	}

	return retStr
}

func getSlices() []*configmodels.Slice {
	rawSlices, errGetMany := dbadapter.CommonDBClient.RestfulAPIGetMany(sliceDataColl, nil)
	if errGetMany != nil {
		logger.DbLog.Warnw("Network slices could not be read from the database", "error", errGetMany)
	}
	var slices []*configmodels.Slice
	for _, rawSlice := range rawSlices {
		var sliceData configmodels.Slice
		err := json.Unmarshal(configmodels.MapToByte(rawSlice), &sliceData)
		if err != nil {
			logger.DbLog.Errorw("Network slice record could not be decoded", "record", fmt.Sprintf("%+v", rawSlice))
		}
		slices = append(slices, &sliceData)
	}
	return slices
}

func getSliceByName(name string) *configmodels.Slice {
	filter := bson.M{"slice-name": name}
	sliceDataInterface, errGetOne := dbadapter.CommonDBClient.RestfulAPIGetOne(sliceDataColl, filter)
	if errGetOne != nil {
		logger.DbLog.Warnw("Network slice could not be read from the database", "slice", name, "error", errGetOne)
		return nil
	}
	var sliceData configmodels.Slice
	err := json.Unmarshal(configmodels.MapToByte(sliceDataInterface), &sliceData)
	if err != nil {
		logger.DbLog.Errorw("Network slice record could not be decoded", "record", fmt.Sprintf("%+v", sliceDataInterface))
		return nil
	}
	return &sliceData
}

func handleNetworkSliceDelete(sliceName string) error {
	prevSlice := getSliceByName(sliceName)
	filter := bson.M{"slice-name": sliceName}
	err := dbadapter.CommonDBClient.RestfulAPIDeleteOne(sliceDataColl, filter)
	if err != nil {
		logger.DbLog.Errorw("Network slice could not be deleted", "slice", sliceName, "error", err)
		return err
	}
	// slice is nil as it is deleted
	if err = syncSubscribersOnSliceDelete(nil, prevSlice); err != nil {
		logger.WebUILog.Errorw("Subscriber entries of the network slice's device groups not cleaned up", "slice", sliceName, "error", err)
		return err
	}
	logger.DbLog.Debugw("Succeeded to delete slice data", "slice_name", sliceName)
	if factory.WebUIConfig.Configuration.SendPebbleNotifications {
		err = sendPebbleNotification("tossi.org/nms/networkslice/delete")
		if err != nil {
			logger.ConfigLog.Warnw("Configuration change notification (Pebble) not sent: continuing", "error", err.Error())
		}
	}
	return nil
}

func getDeletedDeviceGroupsList(slice, prevSlice configmodels.Slice) []string {
	if len(prevSlice.SiteDeviceGroup) == 0 {
		return nil
	}
	if len(slice.SiteDeviceGroup) == 0 {
		return slices.Clone(prevSlice.SiteDeviceGroup)
	}

	var deleted []string
	for _, pdgName := range prevSlice.SiteDeviceGroup {
		if !slices.Contains(slice.SiteDeviceGroup, pdgName) {
			deleted = append(deleted, pdgName)
		}
	}
	return deleted
}
