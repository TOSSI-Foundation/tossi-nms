// SPDX-FileCopyrightText: 2025 Canonical Ltd
//
// SPDX-License-Identifier: Apache-2.0
//

package nfconfig

import (
	tossilog "github.com/TOSSI-Foundation/Tossi-libs/util/logger"
	"net/http"
	"slices"
	"strings"

	"github.com/TOSSI-Foundation/tossi-nms/backend/logger"
	"github.com/gin-gonic/gin"
	"github.com/TOSSI-Foundation/tossi-nms/nfConfigApi"
)

func (n *NFConfigServer) GetAccessMobilityConfig(c *gin.Context) {
	logger.NfConfigLog.Debugw("Handling GET request for access-mobility config", "access_and_mobility", tossilog.Lazy(n.inMemoryConfig.accessAndMobility))
	c.JSON(http.StatusOK, n.inMemoryConfig.accessAndMobility)
}

func (n *NFConfigServer) GetPlmnConfig(c *gin.Context) {
	logger.NfConfigLog.Debugw("Handling GET request for plmn config", "plmn", tossilog.Lazy(n.inMemoryConfig.plmn))
	c.JSON(http.StatusOK, n.inMemoryConfig.plmn)
}

func (n *NFConfigServer) GetPlmnSnssaiConfig(c *gin.Context) {
	logger.NfConfigLog.Debugw("Handling GET request for plmn-snssai config", "plmn_snssai", tossilog.Lazy(n.inMemoryConfig.plmnSnssai))
	c.JSON(http.StatusOK, n.inMemoryConfig.plmnSnssai)
}

func (n *NFConfigServer) GetPolicyControlConfig(c *gin.Context) {
	logger.NfConfigLog.Debugw("Handling GET request for policy-control config", "policy_control", tossilog.Lazy(n.inMemoryConfig.policyControl))
	c.JSON(http.StatusOK, n.inMemoryConfig.policyControl)
}

func (n *NFConfigServer) GetSessionManagementConfig(c *gin.Context) {
	logger.NfConfigLog.Debugw("Handling GET request for session-management config", "session_management", tossilog.Lazy(n.inMemoryConfig.sessionManagement))
	c.JSON(http.StatusOK, n.inMemoryConfig.sessionManagement)
}

func (n *NFConfigServer) GetImsiQosConfig(c *gin.Context) {
	dnn := c.Param("dnn")
	imsi := strings.TrimPrefix(c.Param("imsi"), "imsi-")
	logger.NfConfigLog.Debugw("Handling GET request for QoS config", "imsi", imsi)
	imsiQos := []nfConfigApi.ImsiQos{}
	for _, imsiQosConfig := range n.inMemoryConfig.imsiQos {
		if imsiQosConfig.dnn == dnn && slices.Contains(imsiQosConfig.imsis, imsi) {
			imsiQos = imsiQosConfig.qos
			break
		}
	}
	if len(imsiQos) > 0 {
		c.JSON(http.StatusOK, imsiQos)
		return
	}
	c.JSON(http.StatusNotFound, imsiQos)
}
