// SPDX-FileCopyrightText: 2021 Open Networking Foundation <info@opennetworking.org>
// SPDX-FileCopyrightText: 2019 free5GC.org
// SPDX-FileCopyrightText: 2024 Canonical Ltd
// SPDX-FileCopyrightText: 2026 coRAN LABS Private Limited
// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// Copyright 2019 free5GC.org
//
// SPDX-License-Identifier: Apache-2.0
//

package logger

import (
	tossilog "github.com/TOSSI-Foundation/Tossi-libs/util/logger"
	utilLogger "github.com/TOSSI-Foundation/Tossi-libs/util/logger"
	"go.uber.org/zap"
	"go.uber.org/zap/zapcore"
)

var (
	log         *zap.Logger
	AppLog      *zap.SugaredLogger
	InitLog     *zap.SugaredLogger
	WebUILog    *zap.SugaredLogger
	ContextLog  *zap.SugaredLogger
	GinLog      *zap.SugaredLogger
	ConfigLog   *zap.SugaredLogger
	DbLog       *zap.SugaredLogger
	AuthLog     *zap.SugaredLogger
	NfConfigLog *zap.SugaredLogger
	atomicLevel zap.AtomicLevel
	utilLevel   zap.AtomicLevel
)

func init() {
	atomicLevel = zap.NewAtomicLevelAt(zap.InfoLevel)
	log = tossilog.NewTossiLogger(atomicLevel)

	nms := log.Sugar().With("component", "NMS")
	AppLog = nms.With("category", "App")
	InitLog = nms.With("category", "Init")
	WebUILog = nms.With("category", "WebUI")
	ContextLog = nms.With("category", "Context")
	GinLog = nms.With("category", "API")
	ConfigLog = nms.With("category", "CONFIG")
	DbLog = nms.With("category", "DB")
	AuthLog = nms.With("category", "Auth")
	NfConfigLog = nms.With("category", "NFConfig")

	// The database library (Tossi-libs util) writes TossiCore lines too, at its own level (MongoDBLibrary).
	utilLevel = zap.NewAtomicLevelAt(zap.InfoLevel)
	lib := tossilog.NewTossiLogger(utilLevel).Sugar().With("component", "NMS")
	utilLogger.MongoapiLog = lib.With("category", "Mongoapi")
	utilLogger.DrsmLog = lib.With("category", "DRSM")
	utilLogger.FsmLog = lib.With("category", "FSM")
	utilLogger.UtilLog = lib.With("category", "Util")
	utilLogger.Util3GPPLog = lib.With("category", "Util3GPP")
}

func GetLogger() *zap.Logger {
	return log
}

// SetLogLevel: set the log level (panic|fatal|error|warn|info|debug)
func SetLogLevel(level zapcore.Level) {
	InitLog.Infow("Log level set", "level", level)
	atomicLevel.SetLevel(level)
}

// SetUtilLogLevel sets the level of the database library's lines (the config's Util).
func SetUtilLogLevel(level zapcore.Level) {
	InitLog.Infow("Database library log level set", "level", level)
	utilLevel.SetLevel(level)
}
