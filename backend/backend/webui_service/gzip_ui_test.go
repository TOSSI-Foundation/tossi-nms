// SPDX-FileCopyrightText: 2026 coRAN LABS Private Limited
// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

//go:build ui

package webui_service

import (
	"bytes"
	"compress/gzip"
	"io"
	"strings"
	"testing"
	"testing/fstest"
)

func TestTheUiFilesAreSentCompressedOnceAndUnchanged(t *testing.T) {
	js := strings.Repeat("function a(){return 1}\n", 4000)
	files := fstest.MapFS{
		"index.html":          {Data: []byte("<html>" + strings.Repeat("x", 2000) + "</html>")},
		"_next/static/app.js": {Data: []byte(js)},
		"logo.png":            {Data: []byte("png")},
	}
	body, ctype, ok := gzipped(files, "/_next/static/app.js")
	if !ok || !strings.Contains(ctype, "javascript") || len(body) >= len(js)/10 {
		t.Fatalf("ok=%v type=%q %d bytes from %d", ok, ctype, len(body), len(js))
	}
	zr, err := gzip.NewReader(bytes.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	back, _ := io.ReadAll(zr)
	if string(back) != js {
		t.Fatal("the file changed on its way")
	}
	if _, _, ok := gzipped(files, "/"); !ok {
		t.Fatal("the start page (index.html) is not compressed")
	}
	if _, _, ok := gzipped(files, "/logo.png"); ok {
		t.Fatal("an image was compressed again")
	}
	if _, _, ok := gzipped(files, "/missing.js"); ok {
		t.Fatal("a missing file was answered")
	}
}
