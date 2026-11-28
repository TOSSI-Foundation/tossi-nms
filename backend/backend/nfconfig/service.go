// SPDX-FileCopyrightText: 2025 Canonical Ltd
//
// SPDX-License-Identifier: Apache-2.0
//

package nfconfig

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"sync"
	"time"

	"github.com/TOSSI-Foundation/tossi-nms/backend/factory"
	"github.com/TOSSI-Foundation/tossi-nms/backend/logger"
	"github.com/TOSSI-Foundation/tossi-nms/configmodels"
	"github.com/TOSSI-Foundation/tossi-nms/dbadapter"
	"github.com/gin-gonic/gin"
	"go.mongodb.org/mongo-driver/bson"
	"go.uber.org/zap"
)

type NFConfigServer struct {
	config         *factory.Configuration
	Router         *gin.Engine
	inMemoryConfig inMemoryConfig
	syncMutex      sync.Mutex
}

const (
	devGroupDataColl = "webconsoleData.snapshots.devGroupData"
	sliceDataColl    = "webconsoleData.snapshots.sliceData"
)

type Route struct {
	Pattern     string
	HandlerFunc gin.HandlerFunc
}

type NFConfigInterface interface {
	Start(ctx context.Context, syncChan <-chan struct{}) error
}

func (n *NFConfigServer) router() *gin.Engine {
	return n.Router
}

func NewNFConfigServer(config *factory.Config) (NFConfigInterface, error) {
	if config == nil {
		return nil, fmt.Errorf("configuration cannot be nil")
	}
	gin.SetMode(gin.ReleaseMode)
	router := gin.New()
	if logger.GetLogger().Level() == zap.DebugLevel {
		router.Use(gin.Logger())
	}
	router.Use(gin.Recovery())
	router.Use(enforceAcceptJSON())

	nfconfigServer := &NFConfigServer{
		config: config.Configuration,
		Router: router,
	}

	if err := nfconfigServer.syncInMemoryConfig(); err != nil {
		return nil, fmt.Errorf("failed to sync NF configuration data: %w", err)
	}

	logger.InitLog.Infow("Setting up the NF configuration API")
	nfconfigServer.setupRoutes()
	return nfconfigServer, nil
}

func (n *NFConfigServer) Start(ctx context.Context, syncChan <-chan struct{}) error {
	n.startSyncWorker(ctx, syncChan)
	addr := ":5001"
	srv := &http.Server{
		Addr:    addr,
		Handler: n.Router,
	}
	serverErrChan := make(chan error, 1)
	go func() {
		if n.config.NfConfigTLS != nil && n.config.NfConfigTLS.Key != "" && n.config.NfConfigTLS.PEM != "" {
			logger.NfConfigLog.Infow("NF configuration API starting (HTTPS)", "addr", addr)
			serverErrChan <- srv.ListenAndServeTLS(n.config.NfConfigTLS.PEM, n.config.NfConfigTLS.Key)
		} else {
			logger.NfConfigLog.Infow("NF configuration API starting (HTTP)", "addr", addr)
			serverErrChan <- srv.ListenAndServe()
		}
	}()
	select {
	case <-ctx.Done():
		logger.NfConfigLog.Infow("NF configuration API stopping")
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		return srv.Shutdown(shutdownCtx)

	case err := <-serverErrChan:
		return err
	}
}

func (n *NFConfigServer) startSyncWorker(ctx context.Context, syncChan <-chan struct{}) {
	go func() {
		var currentCancel context.CancelFunc

		for {
			select {
			case <-ctx.Done():
				if currentCancel != nil {
					currentCancel()
				}
				return

			case <-syncChan:
				// Cancel current sync if running
				if currentCancel != nil {
					logger.NfConfigLog.Infow("Configuration sync restarted: a newer change arrived")
					currentCancel()
				}

				var syncCtx context.Context
				syncCtx, currentCancel = context.WithCancel(context.Background())
				go n.syncWithRetry(syncCtx)
			}
		}
	}()
}

func (n *NFConfigServer) syncWithRetry(ctx context.Context) {
	n.syncMutex.Lock()
	defer n.syncMutex.Unlock()
	logger.NfConfigLog.Debugw("Starting in-memory NF configuration synchronization with new context")
	interval := 0 * time.Second
	for {
		select {
		case <-ctx.Done():
			logger.NfConfigLog.Infow("Configuration sync cancelled")
			return
		case <-time.After(interval):
			err := syncInMemoryConfigFunc(n)
			if err == nil {
				return
			}
			logger.NfConfigLog.Warnw("Configuration sync failed, retrying", "error", err)
			interval = 3 * time.Second
		}
	}
}

var syncInMemoryConfigFunc = func(n *NFConfigServer) error {
	return n.syncInMemoryConfig()
}

func (n *NFConfigServer) syncInMemoryConfig() error {
	rawSlices, err := dbadapter.CommonDBClient.RestfulAPIGetMany(sliceDataColl, bson.M{})
	if err != nil {
		return err
	}

	slices := []configmodels.Slice{}
	for _, rawSlice := range rawSlices {
		var s configmodels.Slice
		if err = json.Unmarshal(configmodels.MapToByte(rawSlice), &s); err != nil {
			logger.NfConfigLog.Warnw("Network slice record could not be decoded: ignored", "error", err)
			continue
		}
		slices = append(slices, s)
	}
	logger.NfConfigLog.Debugw("Retrieved network slices", "slices_count", len(slices))

	rawDeviceGroups, err := dbadapter.CommonDBClient.RestfulAPIGetMany(devGroupDataColl, bson.M{})
	if err != nil {
		return fmt.Errorf("failed to fetch device groups: %w", err)
	}

	deviceGroups := make(map[string]configmodels.DeviceGroups)
	for _, rawDG := range rawDeviceGroups {
		var dg configmodels.DeviceGroups
		if err = json.Unmarshal(configmodels.MapToByte(rawDG), &dg); err != nil {
			logger.NfConfigLog.Warnw("Device group record could not be decoded: ignored", "record", fmt.Sprintf("%+v", rawDG), "error", err)
			continue
		}
		if dg.DeviceGroupName == "" {
			logger.NfConfigLog.Warnw("Device group with no name skipped")
			continue
		}
		deviceGroups[dg.DeviceGroupName] = dg
	}
	logger.NfConfigLog.Debugw("Parsed device groups", "device_groups_count", len(deviceGroups))

	n.inMemoryConfig.syncPlmn(slices)
	n.inMemoryConfig.syncPlmnSnssai(slices)
	n.inMemoryConfig.syncAccessAndMobility(slices)
	n.inMemoryConfig.syncSessionManagement(slices, deviceGroups)
	n.inMemoryConfig.syncPolicyControl(slices, deviceGroups)
	n.inMemoryConfig.syncImsiQos(deviceGroups)
	logger.NfConfigLog.Infow("NF configuration updated")
	return nil
}

func (n *NFConfigServer) setupRoutes() {
	api := n.Router.Group("/nfconfig")
	for _, route := range n.getRoutes() {
		api.GET(route.Pattern, route.HandlerFunc)
	}
}

func (n *NFConfigServer) getRoutes() []Route {
	return []Route{
		{
			Pattern:     "/access-mobility",
			HandlerFunc: n.GetAccessMobilityConfig,
		},
		{
			Pattern:     "/plmn",
			HandlerFunc: n.GetPlmnConfig,
		},
		{
			Pattern:     "/plmn-snssai",
			HandlerFunc: n.GetPlmnSnssaiConfig,
		},
		{
			Pattern:     "/policy-control",
			HandlerFunc: n.GetPolicyControlConfig,
		},
		{
			Pattern:     "/session-management",
			HandlerFunc: n.GetSessionManagementConfig,
		},
		{
			Pattern:     "/qos/:dnn/:imsi",
			HandlerFunc: n.GetImsiQosConfig,
		},
	}
}

func enforceAcceptJSON() gin.HandlerFunc {
	return func(c *gin.Context) {
		acceptHeader := c.GetHeader("Accept")
		if acceptHeader != "application/json" {
			logger.NfConfigLog.Warnw("Accept header not supported: only application/json", "accept", acceptHeader)
			c.AbortWithStatusJSON(http.StatusBadRequest, gin.H{
				"error": "Accept header must be 'application/json'",
			})
			return
		}
		c.Next()
	}
}
