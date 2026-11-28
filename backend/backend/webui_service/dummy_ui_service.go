// SPDX-License-Identifier: Apache-2.0
// Copyright 2024 Canonical Ltd.

//go:build !ui

package webui_service

import (
	"github.com/gin-gonic/gin"
	"github.com/TOSSI-Foundation/tossi-nms/backend/logger"
)

func AddUiService(engine *gin.Engine) *gin.RouterGroup {
	logger.WebUILog.Infow("Web UI off")
	return nil
}
