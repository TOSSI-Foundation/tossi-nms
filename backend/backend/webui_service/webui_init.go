// SPDX-FileCopyrightText: 2022-present Intel Corporation
// SPDX-FileCopyrightText: 2021 Open Networking Foundation <info@opennetworking.org>
// SPDX-FileCopyrightText: 2019 free5GC.org
// SPDX-FileCopyrightText: 2024 Canonical Ltd
//
// SPDX-License-Identifier: Apache-2.0
//

package webui_service

import (
	"context"
	"net/http"
	_ "net/http/pprof"
	"strconv"
	"time"

	tossilog "github.com/TOSSI-Foundation/Tossi-libs/util/logger"
	"github.com/TOSSI-Foundation/tossi-nms/backend/auth"
	"github.com/TOSSI-Foundation/tossi-nms/backend/factory"
	"github.com/TOSSI-Foundation/tossi-nms/backend/logger"
	"github.com/TOSSI-Foundation/tossi-nms/backend/metrics"
	"github.com/TOSSI-Foundation/tossi-nms/backend/webui_context"
	"github.com/TOSSI-Foundation/tossi-nms/configapi"
	"github.com/gin-contrib/cors"
	"github.com/gin-gonic/gin"
	"github.com/TOSSI-Foundation/Tossi-libs/util/http2_util"
)

type WEBUI struct{}

type WebUIInterface interface {
	Start(ctx context.Context, syncChan chan<- struct{})
}

func setupAuthenticationFeature(subconfig_router *gin.Engine, nfSyncMiddelware gin.HandlerFunc) {
	go ensureServiceAccount() // the deploy agent's account, kept by this NMS
	jwtSecret, err := auth.JWTSecret()
	if err != nil {
		logger.InitLog.Errorw("Login secret could not be read: login is not set up", "error", err)
		return
	}
	configapi.AddUserAccountService(subconfig_router, jwtSecret)
	auth.AddAuthenticationService(subconfig_router, jwtSecret)
	authMiddleware := auth.AdminOrUserAuthMiddleware(jwtSecret)
	coreForward := CoreForward()
	configapi.AddApiService(subconfig_router, authMiddleware, coreForward)
	configapi.AddConfigV1Service(subconfig_router, nfSyncMiddelware, authMiddleware, coreForward)
	adminOnly := func(h func(*gin.Context)) func(*gin.Context) { return auth.AdminOnly(jwtSecret, h) }
	AddAgentsProxy(subconfig_router, adminOnly, authMiddleware)
	AddDeployProxy(subconfig_router, adminOnly, authMiddleware)
	AddServersAPI(subconfig_router, adminOnly, authMiddleware) // the servers: kept by the NMS, not the agents
	AddSmoProxy(subconfig_router, adminOnly, authMiddleware)
	AddRicProxy(subconfig_router, adminOnly, authMiddleware)
	AddXappProxy(subconfig_router, adminOnly, authMiddleware)
	AddAgentControlProxy(subconfig_router, adminOnly, authMiddleware)
	AddO1Proxy(subconfig_router, adminOnly, authMiddleware)
	AddSmoOpsProxy(subconfig_router, adminOnly, authMiddleware)
	AddRanProxy(subconfig_router, adminOnly, authMiddleware)
	AddCoreStatus(subconfig_router, authMiddleware) // the NMS's own core + framework view, without the agents
	AddDomainsStatus(subconfig_router, authMiddleware)
	AddQuickIntent(subconfig_router, authMiddleware)
	AddCopilot(subconfig_router, jwtSecret, authMiddleware)
	AddUnmsProxy(subconfig_router, authMiddleware)
	AddServicesProxy(subconfig_router, adminOnly, authMiddleware)
	AddClusterProxy(subconfig_router, authMiddleware)
	AddNmsHost(subconfig_router, authMiddleware)
}

func (webui *WEBUI) Start(ctx context.Context, syncChan chan<- struct{}) {
	subconfig_router := tossilog.NewGinWithZap(logger.GinLog)
	nFConfigSyncMiddleware := triggerNFConfigSyncMiddleware(syncChan)
	if factory.WebUIConfig.Configuration.EnableAuthentication {
		setupAuthenticationFeature(subconfig_router, nFConfigSyncMiddleware)
	} else {
		coreForward := CoreForward()
		configapi.AddApiService(subconfig_router, coreForward)
		configapi.AddConfigV1Service(subconfig_router, nFConfigSyncMiddleware, coreForward)
		AddAgentsProxy(subconfig_router, nil)
		AddDeployProxy(subconfig_router, nil)
		AddServersAPI(subconfig_router, nil)
		AddSmoProxy(subconfig_router, nil)
		AddRicProxy(subconfig_router, nil)
		AddXappProxy(subconfig_router, nil)
		AddAgentControlProxy(subconfig_router, nil)
		AddO1Proxy(subconfig_router, nil)
		AddSmoOpsProxy(subconfig_router, nil)
		AddRanProxy(subconfig_router, nil)
		AddCoreStatus(subconfig_router)
		AddDomainsStatus(subconfig_router)
		AddQuickIntent(subconfig_router)
		AddCopilot(subconfig_router, nil)
		AddUnmsProxy(subconfig_router)
		AddServicesProxy(subconfig_router, nil)
		AddClusterProxy(subconfig_router)
		AddNmsHost(subconfig_router)
	}
	AddSwaggerUiService(subconfig_router)
	AddUiService(subconfig_router)

	go metrics.InitMetrics()

	subconfig_router.Use(cors.New(cors.Config{
		AllowMethods: []string{"GET", "POST", "OPTIONS", "PUT", "PATCH", "DELETE"},
		AllowHeaders: []string{
			"Origin", "Content-Length", "Content-Type", "User-Agent",
			"Referrer", "Host", "Token", "X-Requested-With",
		},
		ExposeHeaders:    []string{"Content-Length"},
		AllowCredentials: true,
		AllowAllOrigins:  true,
		MaxAge:           86400,
	}))

	go func() {
		httpAddr := ":" + strconv.Itoa(factory.WebUIConfig.Configuration.CfgPort)
		logger.InitLog.Infow("NMS web server address", "addr", httpAddr)
		tlsConfig := factory.WebUIConfig.Configuration.WebuiTLS
		var server *http.Server
		var err error
		if factory.WebUIConfig.Info.HttpVersion == 2 {
			logger.InitLog.Infow("Setting up the HTTP/2 server")
			server, err = http2_util.NewServer(httpAddr, "", subconfig_router)
			if server == nil {
				logger.InitLog.Errorw("HTTP/2 server could not be set up", "error", err)
				return
			}
			if err != nil {
				logger.InitLog.Warnw("HTTP/2 server set up with a warning", "warning", err)
				return
			}
			logger.InitLog.Infow("HTTP/2 server set up")
		} else {
			logger.InitLog.Infow("Setting up the HTTP/1.1 server")
			server = &http.Server{
				Addr:    httpAddr,
				Handler: subconfig_router,
			}
		}

		logger.InitLog.Infow("NMS server starting (HTTP)", "addr", httpAddr)
		if tlsConfig != nil {
			logger.InitLog.Infow("NMS server starting (HTTPS)", "addr", httpAddr)
			err = server.ListenAndServeTLS(tlsConfig.PEM, tlsConfig.Key)
		} else {
			logger.InitLog.Infow("NMS server starting (HTTP)", "addr", httpAddr)
			err = server.ListenAndServe()
		}
		if err != nil {
			logger.InitLog.Fatalw("NMS server could not be set up", "error", err)
		}
	}()

	self := webui_context.WEBUI_Self()
	self.UpdateNfProfiles()

	// fetch one time configuration from the simapp/roc on startup
	// this is to fetch existing config
	if factory.WebUIConfig.Configuration.RocEnd != nil {
		if factory.WebUIConfig.Configuration.RocEnd.Enabled && factory.WebUIConfig.Configuration.RocEnd.SyncUrl != "" {
			go fetchConfigAdapater()
		}
	} else {
		logger.AppLog.Infow("No configuration from SimApp/ROC")
	}

	<-ctx.Done()
	logger.AppLog.Infow("TossiCore NMS stopping")
}

func fetchConfigAdapater() {
	for {
		client := &http.Client{}
		httpend := factory.WebUIConfig.Configuration.RocEnd.SyncUrl
		req, err := http.NewRequest(http.MethodPost, httpend, nil)
		// Handle Error
		if err != nil {
			logger.InitLog.Errorw("Configuration could not be fetched from SimApp/ROC", "error", err)
			time.Sleep(1 * time.Second)
			continue
		}
		// set the request header Content-Type for json
		req.Header.Set("Content-Type", "application/json; charset=utf-8")
		resp, err := client.Do(req)
		if err != nil {
			logger.InitLog.Errorw("Configuration could not be fetched from SimApp/ROC", "error", err)
			time.Sleep(1 * time.Second)
			continue
		}
		err = resp.Body.Close()
		if err != nil {
			logger.InitLog.Errorw("Configuration could not be fetched from SimApp/ROC", "error", err)
		}
		logger.InitLog.Infow("Configuration fetched from SimApp/ROC", "status", resp.StatusCode)
		break
	}
}

func triggerNFConfigSyncMiddleware(syncChan chan<- struct{}) gin.HandlerFunc {
	return func(c *gin.Context) {
		c.Next()
		if isWritingMethod(c.Request.Method) && isStatusSuccess(c.Writer.Status()) {
			syncChan <- struct{}{}
			logger.WebUILog.Infow("NF configuration sync started by a change")
		} else {
			logger.WebUILog.Debugw("This NMS operation needs no NF configuration sync")
		}
	}
}

func isWritingMethod(method string) bool {
	return method == http.MethodPost || method == http.MethodPut ||
		method == http.MethodDelete || method == http.MethodPatch
}

func isStatusSuccess(status int) bool {
	return status/100 == 2
}
