// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2024 Canonical Ltd

//go:build ui

package webui_service

import (
	"bytes"
	"compress/gzip"
	"io"
	"io/fs"
	"mime"
	"net/http"
	"path"
	"strings"
	"sync"

	"github.com/TOSSI-Foundation/tossi-nms/backend/logger"
	"github.com/TOSSI-Foundation/tossi-nms/ui"
	"github.com/gin-gonic/gin"
)

func AddUiService(engine *gin.Engine) {
	logger.WebUILog.Infow("Web UI on")
	staticFilesSystem, err := fs.Sub(ui.FrontendFS, "frontend_files")
	if err != nil {
		logger.WebUILog.Fatalw("Web UI files could not be loaded", "error", err)
	}
	engine.Use(uiFiles(staticFilesSystem))
}

// noListing hides a folder that has no index.html: http.FileServer would list its files (live 2026-12-08: /agents/
// listed changes.html, incidents.html ...). Such a folder answers 404, as a missing page does.
type noListing struct{ fs.FS }

func (n noListing) Open(name string) (fs.File, error) {
	f, err := n.FS.Open(name)
	if err != nil {
		return nil, err
	}
	if st, err := f.Stat(); err == nil && st.IsDir() {
		if _, err := fs.Stat(n.FS, path.Join(name, "index.html")); err != nil {
			f.Close()
			return nil, fs.ErrNotExist
		}
	}
	return f, nil
}

// uiFiles serves the exported UI: a page by its path with or without a trailing slash (/agents and /agents/ are
// agents.html), its build assets cached for good, pages re-checked, text gzipped
func uiFiles(files fs.FS) gin.HandlerFunc {
	fileServer := http.FileServer(http.FS(noListing{files}))
	return func(c *gin.Context) {
		if isApiUrlPath(c.Request.URL.Path, c.Request.Method) {
			return
		}
		page := strings.TrimSuffix(strings.TrimPrefix(c.Request.URL.Path, "/"), "/")
		if page != "" {
			if _, err := fs.Stat(files, page+".html"); err == nil {
				c.Request.URL.Path = page + ".html"
			}
		}
		// Build assets have content hashes in their names and never change;
		// pages must be re-checked so a new UI shows up without a hard refresh.
		if strings.HasPrefix(c.Request.URL.Path, "/_next/static/") {
			c.Header("Cache-Control", "public, max-age=31536000, immutable")
		} else {
			c.Header("Cache-Control", "no-cache")
		}
		if strings.Contains(c.GetHeader("Accept-Encoding"), "gzip") {
			if body, ctype, ok := gzipped(files, c.Request.URL.Path); ok {
				c.Header("Content-Encoding", "gzip")
				c.Header("Vary", "Accept-Encoding")
				c.Data(http.StatusOK, ctype, body)
				c.Abort()
				return
			}
		}
		fileServer.ServeHTTP(c.Writer, c.Request)
		c.Abort()
	}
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

// the UI's text files (scripts, styles, pages) compressed once and kept: the files are built into the NMS and never
// change, so a browser behind a slow link (a VPN, another site) gets 1.45 MB as ~0.3 MB on its first visit
var gzCache sync.Map // file path -> gzEntry

type gzEntry struct {
	body  []byte
	ctype string
}

func gzipped(files fs.FS, urlPath string) ([]byte, string, bool) {
	name := strings.TrimPrefix(urlPath, "/")
	if name == "" || strings.HasSuffix(name, "/") {
		name += "index.html"
	}
	ext := path.Ext(name)
	switch ext {
	case ".js", ".css", ".html", ".json", ".svg", ".txt", ".map":
	default:
		return nil, "", false // images and fonts are compressed already
	}
	if e, ok := gzCache.Load(name); ok {
		return e.(gzEntry).body, e.(gzEntry).ctype, true
	}
	f, err := files.Open(name)
	if err != nil {
		return nil, "", false
	}
	defer f.Close()
	raw, err := io.ReadAll(f)
	if err != nil {
		return nil, "", false
	}
	var buf bytes.Buffer
	zw, _ := gzip.NewWriterLevel(&buf, gzip.BestCompression)
	if _, err := zw.Write(raw); err != nil || zw.Close() != nil {
		return nil, "", false
	}
	ctype := mime.TypeByExtension(ext)
	if ctype == "" {
		ctype = "application/octet-stream"
	}
	gzCache.Store(name, gzEntry{buf.Bytes(), ctype})
	return buf.Bytes(), ctype, true
}
