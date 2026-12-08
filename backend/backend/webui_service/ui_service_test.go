// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

//go:build ui

package webui_service

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/gin-gonic/gin"
)

// A page answers with and without a trailing slash; a folder of pages is never listed (live 2026-12-08: /agents/
// listed changes.html, incidents.html ...)
func TestAPageAnswersWithATrailingSlashAndNoFolderIsListed(t *testing.T) {
	files := fstest.MapFS{
		"index.html":          {Data: []byte("home")},
		"agents.html":         {Data: []byte("agents page")},
		"agents/changes.html": {Data: []byte("changes page")},
	}
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.Use(uiFiles(files))
	get := func(p string) (int, string) {
		w := httptest.NewRecorder()
		r.ServeHTTP(w, httptest.NewRequest(http.MethodGet, p, nil))
		b, _ := io.ReadAll(w.Result().Body)
		return w.Code, string(b)
	}
	for p, want := range map[string]string{"/agents": "agents page", "/agents/": "agents page", "/agents/changes/": "changes page", "/": "home"} {
		if code, body := get(p); code != http.StatusOK || body != want {
			t.Fatalf("%s: %d %q, want %q", p, code, body, want)
		}
	}
	files["tools/a.txt"] = &fstest.MapFile{Data: []byte("x")}
	if code, body := get("/tools/"); code != http.StatusNotFound || strings.Contains(body, "a.txt") {
		t.Fatalf("a folder without a page must not be listed: %d %q", code, body)
	}
}
