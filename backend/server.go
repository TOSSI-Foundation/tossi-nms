// SPDX-FileCopyrightText: 2021 Open Networking Foundation <info@opennetworking.org>
// Copyright 2019 free5GC.org
//
// SPDX-License-Identifier: Apache-2.0
//

package main

import (
	"context"
	"fmt"
	"os"
	"path/filepath"

	tossilog "github.com/TOSSI-Foundation/Tossi-libs/util/logger"
	"github.com/TOSSI-Foundation/tossi-nms/backend/factory"
	"github.com/TOSSI-Foundation/tossi-nms/backend/logger"
	"github.com/TOSSI-Foundation/tossi-nms/backend/nfconfig"
	"github.com/TOSSI-Foundation/tossi-nms/backend/webui_service"
	"github.com/TOSSI-Foundation/tossi-nms/configapi"
	"github.com/TOSSI-Foundation/tossi-nms/dbadapter"
	"github.com/urfave/cli/v3"
)

var (
	initMongoDB       = dbadapter.InitMongoDB
	newNFConfigServer = nfconfig.NewNFConfigServer
	runServer         = runWebUIAndNFConfig
)

func main() {
	app := &cli.Command{}
	app.Name = "webui"
	tossilog.LogStart(logger.AppLog, "NMS")
	app.Usage = "Web UI"
	app.UsageText = "webconsole -cfg <webui_config_file.yaml>"
	app.Flags = factory.GetCliFlags()
	app.Action = action

	if err := app.Run(context.Background(), os.Args); err != nil {
		logger.AppLog.Fatalw("Command line not understood", "error", err)
	}
}

func action(ctx context.Context, c *cli.Command) error {
	cfgPath := c.String("cfg")
	if cfgPath == "" {
		return fmt.Errorf("required flag cfg not set")
	}

	absPath, err := filepath.Abs(cfgPath)
	if err != nil {
		return fmt.Errorf("failed to resolve config path: %w", err)
	}

	if err := factory.InitConfigFactory(absPath); err != nil {
		return fmt.Errorf("failed to init config: %w", err)
	}

	config := factory.WebUIConfig
	if config == nil {
		return fmt.Errorf("configuration not properly initialized")
	}
	factory.SetLogLevelsFromConfig(config)

	return startApplication(config)
}

func startApplication(config *factory.Config) error {
	if config == nil || config.Configuration == nil {
		return fmt.Errorf("configuration section is nil")
	}
	if err := initMongoDB(); err != nil {
		logger.InitLog.Errorw("MongoDB could not be set up", "error", err)
		return err
	}
	configapi.UpgradeStoredRecords() // SIMs stored in the old form: rewritten in the form the core reads
	webui := &webui_service.WEBUI{}
	nfConfigServer, err := newNFConfigServer(config)
	if err != nil {
		return fmt.Errorf("failed to initialize NFConfig: %w", err)
	}

	return runServer(webui, nfConfigServer)
}

func runWebUIAndNFConfig(webui webui_service.WebUIInterface, nfConf nfconfig.NFConfigInterface) error {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	syncChan := make(chan struct{}, 1)
	go webui.Start(ctx, syncChan)
	logger.InitLog.Infow("NMS web server started")
	tossilog.LogReady(logger.AppLog, "NMS")
	tossilog.StartStatus(logger.AppLog, "NMS", nil)

	err := nfConf.Start(ctx, syncChan)
	if err != nil {
		cancel()
		return fmt.Errorf("NFConfig failed: %w", err)
	}

	return nil
}
