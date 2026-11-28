// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

package webui_service

// POST /api/assist {domain, question}: a short answer about one domain (core, smo, ric, o1) from that domain's own
// current status, by the model the MDO's AI gateway serves (the same models as the AI models page) — a small chat for the
// core, SMO, Near-RT RIC and O1 pages (operator 2026-11-28: "add a deploy agent chat in core, SMO, RIC too, not big").
// It reads and answers; it never changes anything (changes stay on the pages' own buttons). No model answering: it
// says so in plain words, and the pages keep working.

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
)

const assistSystem = `You help a network operator with one domain of their TOSSI network. Answer from the STATUS given
(it is live), in at most 6 short lines, plain words, no markdown headings. Say what is wrong and why if something is,
and the next step on the TOSSI NMS (which page or button). If the status cannot answer the question, say what is missing.
Never invent values; never claim you changed anything.`

func domainContext(ctx context.Context, domain string) (any, error) {
	switch domain {
	case "core":
		return coreStatus(ctx), nil
	case "smo", "ric", "o1":
		d := domainsStatus(ctx)
		return d[domain], nil
	case "ran":
		d := domainsStatus(ctx)
		return d["ran"], nil
	}
	return nil, fmt.Errorf("unknown domain %q (core, ran, smo, ric, o1)", domain)
}

func askGateway(ctx context.Context, question string, status any) (string, error) {
	base := strings.TrimRight(os.Getenv("TOSSI_AGENTS_URL"), "/")
	if base == "" {
		return "", fmt.Errorf("no AI gateway: TOSSI Agents are not connected to this NMS")
	}
	st, _ := json.Marshal(status)
	if len(st) > 8000 {
		st = st[:8000]
	}
	body, _ := json.Marshal(map[string]any{
		"max_tokens":  700,
		"temperature": 0,
		"messages": []map[string]string{
			{"role": "system", "content": assistSystem},
			{"role": "user", "content": "STATUS:\n" + string(st) + "\n\nQUESTION: " + question},
		},
	})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, base+"/api/v1/agents/llm/v1/chat/completions", bytes.NewReader(body))
	if err != nil {
		return "", err
	}
	req.Header.Set("Content-Type", "application/json")
	if t := os.Getenv("TOSSI_AGENTS_TOKEN"); t != "" {
		req.Header.Set("Authorization", "Bearer "+t)
	}
	resp, err := (&http.Client{Timeout: 100 * time.Second}).Do(req)
	if err != nil {
		return "", fmt.Errorf("the AI gateway (TOSSI Agents) does not answer")
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("no model answered (the AI gateway said %d)", resp.StatusCode)
	}
	var out struct {
		Choices []struct {
			Message struct {
				Content string `json:"content"`
			} `json:"message"`
		} `json:"choices"`
	}
	if json.Unmarshal(raw, &out) != nil || len(out.Choices) == 0 {
		return "", fmt.Errorf("the model's answer could not be read")
	}
	a := out.Choices[0].Message.Content
	if i := strings.Index(a, "</think>"); i >= 0 { // a reasoning model's thinking is not the answer
		a = a[i+len("</think>"):]
	}
	return strings.TrimSpace(a), nil
}

// AddAssist serves POST /api/assist (any signed-in user; it only reads).
func AddAssist(engine *gin.Engine, middlewares ...gin.HandlerFunc) {
	h := append(append([]gin.HandlerFunc{}, middlewares...), func(c *gin.Context) {
		var in struct {
			Domain   string `json:"domain"`
			Question string `json:"question"`
		}
		if err := c.ShouldBindJSON(&in); err != nil || strings.TrimSpace(in.Question) == "" {
			c.JSON(http.StatusBadRequest, gin.H{"error": "domain and question are needed"})
			return
		}
		ctx, cancel := context.WithTimeout(c.Request.Context(), 110*time.Second)
		defer cancel()
		st, err := domainContext(ctx, strings.ToLower(in.Domain))
		if err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
			return
		}
		ans, err := askGateway(ctx, strings.TrimSpace(in.Question), st)
		if err != nil {
			c.JSON(http.StatusOK, gin.H{"ok": false, "error": err.Error()})
			return
		}
		c.JSON(http.StatusOK, gin.H{"ok": true, "answer": ans})
	})
	engine.POST("/api/assist", h...)
}
