// SPDX-FileCopyrightText: 2022-present Intel Corporation
// SPDX-FileCopyrightText: 2021 Open Networking Foundation <info@opennetworking.org>
// SPDX-FileCopyrightText: 2019 free5GC.org
// SPDX-FileCopyrightText: 2024 Canonical Ltd
//
// SPDX-License-Identifier: Apache-2.0
//

/*
 * WebUI Configuration Factory
 */

package factory

import (
	"fmt"
	"os"

	"github.com/TOSSI-Foundation/tossi-nms/backend/logger"
	"github.com/urfave/cli/v3"
	"go.uber.org/zap"
	"go.uber.org/zap/zapcore"
	"gopkg.in/yaml.v2"
)

var WebUIConfig *Config

func init() {
	WebUIConfig = &Config{Configuration: &Configuration{CfgPort: 5000}}
}

func GetConfig() *Config {
	return WebUIConfig
}

// TODO: Support configuration update from REST api
func InitConfigFactory(f string) error {
	content, err := os.ReadFile(f)
	if err != nil {
		return fmt.Errorf("[Configuration] %+v", err)
	}
	if err = yaml.Unmarshal(content, WebUIConfig); err != nil {
		return fmt.Errorf("[Configuration] %+v", err)
	}
	if WebUIConfig.Configuration.WebuiTLS != nil {
		if WebUIConfig.Configuration.WebuiTLS.Key == "" ||
			WebUIConfig.Configuration.WebuiTLS.PEM == "" {
			return fmt.Errorf("[NMS configuration] TLS key and PEM must be set")
		}
	}
	if WebUIConfig.Configuration.NfConfigTLS != nil {
		if WebUIConfig.Configuration.NfConfigTLS.Key == "" ||
			WebUIConfig.Configuration.NfConfigTLS.PEM == "" {
			return fmt.Errorf("[NFConfig Configuration] TLS Key and PEM must be set")
		}
	}
	if WebUIConfig.Configuration.Mongodb.AuthUrl == "" {
		authUrl := WebUIConfig.Configuration.Mongodb.Url
		WebUIConfig.Configuration.Mongodb.AuthUrl = authUrl
	}
	if WebUIConfig.Configuration.Mongodb.AuthKeysDbName == "" {
		WebUIConfig.Configuration.Mongodb.AuthKeysDbName = "authentication"
	}

	if WebUIConfig.Configuration.EnableAuthentication {
		if WebUIConfig.Configuration.Mongodb.WebuiDBName == "" ||
			WebUIConfig.Configuration.Mongodb.WebuiDBUrl == "" {
			return fmt.Errorf("[Configuration] with EnableAuthentication set, the NMS database (WebuiDB) must be set")
		}
	}

	if WebUIConfig.Configuration.RocEnd != nil {
		if WebUIConfig.Configuration.RocEnd.Enabled && WebUIConfig.Configuration.RocEnd.SyncUrl == "" {
			return fmt.Errorf("[Configuration] if RocEnd enabled, SyncUrl must be set")
		}
	}

	return nil
}

func SetLogLevelsFromConfig(cfg *Config) {
	if cfg.Logger == nil {
		logger.InitLog.Warnw("The NMS configuration has no log level setting")
		return
	}
	if cfg.Logger.WEBUI != nil {
		if cfg.Logger.WEBUI.DebugLevel != "" {
			if level, err := zapcore.ParseLevel(cfg.Logger.WEBUI.DebugLevel); err != nil {
				logger.InitLog.Warnw("Invalid NMS log level in the configuration: using info", "level", cfg.Logger.WEBUI.DebugLevel)
				logger.SetLogLevel(zap.InfoLevel)
			} else {
				logger.InitLog.Infow("NMS log level set from the configuration", "level", level)
				logger.SetLogLevel(level)
			}
		} else {
			logger.InitLog.Warnw("No NMS log level in the configuration: using info")
			logger.SetLogLevel(zap.InfoLevel)
		}
	}

	if cfg.Logger.MongoDBLibrary != nil {
		if cfg.Logger.MongoDBLibrary.DebugLevel != "" {
			if level, err := zapcore.ParseLevel(cfg.Logger.MongoDBLibrary.DebugLevel); err != nil {
				logger.InitLog.Warnw("Invalid database library log level in the configuration: using info", "level", cfg.Logger.MongoDBLibrary.DebugLevel)
				logger.SetUtilLogLevel(zap.InfoLevel)
			} else {
				logger.SetUtilLogLevel(level)
			}
		} else {
			logger.InitLog.Warnw("No database library log level in the configuration: using info")
			logger.SetUtilLogLevel(zap.InfoLevel)
		}
	}
}

func GetCliFlags() []cli.Flag {
	return []cli.Flag{
		&cli.StringFlag{
			Name:  "cfg",
			Usage: "Path to configuration file",
		},
	}
}
