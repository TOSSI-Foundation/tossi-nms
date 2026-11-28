// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2024 Canonical Ltd

//go:build ui

package webui_service

import (
	"io/fs"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/TOSSI-Foundation/tossi-nms/backend/logger"
	"github.com/TOSSI-Foundation/tossi-nms/ui"
)

func AddUiService(engine *gin.Engine) {
	logger.WebUILog.Infow("Web UI on")
	staticFilesSystem, err := fs.Sub(ui.FrontendFS, "frontend_files")
	if err != nil {
		logger.WebUILog.Fatalw("Web UI files could not be loaded", "error", err)
	}

	engine.Use(func(c *gin.Context) {
		if !isApiUrlPath(c.Request.URL.Path, c.Request.Method) {
			htmlPath := strings.TrimPrefix(c.Request.URL.Path, "/") + ".html"
			if _, err := staticFilesSystem.Open(htmlPath); err == nil {
				c.Request.URL.Path = htmlPath
			}
			// Build assets have content hashes in their names and never change;
			// pages must be re-checked so a new UI shows up without a hard refresh.
			if strings.HasPrefix(c.Request.URL.Path, "/_next/static/") {
				c.Header("Cache-Control", "public, max-age=31536000, immutable")
			} else {
				c.Header("Cache-Control", "no-cache")
			}
			fileServer := http.FileServer(http.FS(staticFilesSystem))
			fileServer.ServeHTTP(c.Writer, c.Request)
			c.Abort()
		}
	})
}

func isApiUrlPath(path string, method string) bool {
	if path == "/login" && method == http.MethodPost {
		return true
	}
	if path == "/status" && method == http.MethodGet {
		return true
	}
	return strings.HasPrefix(path, "/config/v1/") || strings.HasPrefix(path, "/api/")
}
