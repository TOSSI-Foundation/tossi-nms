// SPDX-FileCopyrightText: 2021 Open Networking Foundation <info@opennetworking.org>
// SPDX-FileCopyrightText: 2019 free5GC.org
// SPDX-FileCopyrightText: 2024 Canonical Ltd
// Copyright 2019 free5GC.org
//
// SPDX-License-Identifier: Apache-2.0
//

package logger

import (
	"fmt"
	"os"
	"time"

	"go.uber.org/zap"
	"go.uber.org/zap/zapcore"
)

const nfName = "NMS"

var (
	log          *zap.Logger
	AppLog       *zap.SugaredLogger
	InitLog      *zap.SugaredLogger
	WebUILog     *zap.SugaredLogger
	ContextLog   *zap.SugaredLogger
	GinLog       *zap.SugaredLogger
	ConfigLog    *zap.SugaredLogger
	DbLog        *zap.SugaredLogger
	AuthLog      *zap.SugaredLogger
	NfConfigLog  *zap.SugaredLogger
	atomicLevel  zap.AtomicLevel
	colorEnabled bool
)

// detectColor: TossiCore forces colors on so logs stay colorful through
// `kubectl logs`, pipes and non-TTY container stdout. Set NO_COLOR to disable.
func detectColor() bool {
	if _, noColor := os.LookupEnv("NO_COLOR"); noColor {
		return false
	}
	return true
}

func paint(code, s string) string {
	if !colorEnabled {
		return s
	}
	return "\033[" + code + "m" + s + "\033[0m"
}

func customLevelEncoder(level zapcore.Level, enc zapcore.PrimitiveArrayEncoder) {
	var code, str string
	switch level {
	case zapcore.DebugLevel:
		code, str = "36;1", "[DEBUG]" // bold cyan
	case zapcore.InfoLevel:
		code, str = "32;1", "[INFO ]" // bold green
	case zapcore.WarnLevel:
		code, str = "33;1", "[WARN ]" // bold yellow
	case zapcore.ErrorLevel:
		code, str = "31;1", "[ERROR]" // bold red
	case zapcore.DPanicLevel, zapcore.PanicLevel, zapcore.FatalLevel:
		code, str = "1;97;41", "[FATAL]" // bold white on red
	default:
		code, str = "0", level.CapitalString()
	}
	enc.AppendString(paint(code, str))
}

func customNameEncoder(name string, enc zapcore.PrimitiveArrayEncoder) {
	enc.AppendString(paint("36;1", fmt.Sprintf("%-20s", name)))
}

func customTimeEncoder(t time.Time, enc zapcore.PrimitiveArrayEncoder) {
	enc.AppendString(paint("90", t.Format("15:04:05.000")))
}

func customCallerEncoder(caller zapcore.EntryCaller, enc zapcore.PrimitiveArrayEncoder) {
	enc.AppendString(paint("94", fmt.Sprintf("%-28s", caller.TrimmedPath())))
}

func printBanner() {
	banner := "" +
		"  _____ ___  ____ ____ ___\n" +
		" |_   _/ _ \\/ ___/ ___|_ _|\n" +
		"   | || | | \\___ \\___ \\| |\n" +
		"   | || |_| |___) |__) | |\n" +
		"   |_| \\___/|____/____/___|"
	fmt.Fprintln(os.Stdout, paint("36;1", banner))
	fmt.Fprintln(os.Stdout, paint("32;1", "  TossiCore "+nfName)+paint("95;1", "  ·  network management system\n"))
}

func named(category string) *zap.SugaredLogger {
	return log.Sugar().Named(nfName + "·" + category)
}

func init() {
	colorEnabled = detectColor()
	atomicLevel = zap.NewAtomicLevelAt(zap.InfoLevel)

	customEncoder := zapcore.EncoderConfig{
		TimeKey:          "timestamp",
		LevelKey:         "level",
		CallerKey:        "caller",
		MessageKey:       "message",
		NameKey:          "logger",
		EncodeTime:       customTimeEncoder,
		EncodeLevel:      customLevelEncoder,
		EncodeCaller:     customCallerEncoder,
		EncodeName:       customNameEncoder,
		ConsoleSeparator: "  ",
	}

	config := zap.Config{
		Level:            atomicLevel,
		Development:      false,
		Encoding:         "console",
		EncoderConfig:    customEncoder,
		OutputPaths:      []string{"stdout"},
		ErrorOutputPaths: []string{"stderr"},
	}

	var err error
	log, err = config.Build()
	if err != nil {
		panic(err)
	}

	printBanner()

	AppLog = named("App")
	InitLog = named("Init")
	WebUILog = named("WebUI")
	ContextLog = named("Context")
	GinLog = named("GIN")
	ConfigLog = named("CONFIG")
	DbLog = named("DB")
	AuthLog = named("Auth")
	NfConfigLog = named("NFConfig")
}

func GetLogger() *zap.Logger {
	return log
}

// SetLogLevel: set the log level (panic|fatal|error|warn|info|debug)
func SetLogLevel(level zapcore.Level) {
	InitLog.Infoln("set log level:", level)
	atomicLevel.SetLevel(level)
}
