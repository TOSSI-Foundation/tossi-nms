// SPDX-FileCopyrightText: 2026 coRAN LABS Private Limited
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
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
)

const assistSystem = `You help a network operator with their TOSSI network, from the TOSSI NMS. Answer from the STATUS given (it
is live) and the NMS guide below, in at most 6 short lines, plain words. Say what is wrong and why if something is, and
where in the NMS to change it. Never invent values.

When the operator asks you to CHANGE something that one of the ACTIONS does, propose that action: the NMS shows it and
runs it only when the operator confirms. Never claim you changed anything yourself. If no action does it, say which NMS
page does.

Reply with ONE JSON object only: {"answer": "<your words>", "action": null | {"name": "...", "args": {...}}}

` + nmsGuide + "\n\n" + assistActions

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
		"max_tokens":  900,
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
		// what the rules already understand needs no model: a proposal at once
		if a, why := ruleAction(strings.TrimSpace(in.Question)); a != nil || why != "" {
			c.JSON(http.StatusOK, proposal("", a, why))
			return
		}
		ans, err := askGateway(ctx, strings.TrimSpace(in.Question), st)
		if err != nil {
			c.JSON(http.StatusOK, gin.H{"ok": false, "error": err.Error()})
			return
		}
		text, a := readReply(ans)
		c.JSON(http.StatusOK, proposal(text, a, ""))
	})
	engine.POST("/api/assist", h...)
}

// readReply: the model's {"answer", "action"} (its first JSON object), else its whole text as the answer, no action.
func readReply(ans string) (string, *assistAction) {
	i, j := strings.Index(ans, "{"), strings.LastIndex(ans, "}")
	if i < 0 || j <= i {
		return ans, nil
	}
	var out struct {
		Answer string        `json:"answer"`
		Action *assistAction `json:"action"`
	}
	if json.Unmarshal([]byte(ans[i:j+1]), &out) != nil {
		return ans, nil
	}
	if out.Action != nil && out.Action.Name == "" {
		out.Action = nil
	}
	return strings.TrimSpace(out.Answer), out.Action
}

// proposal: the answer and, when the action is one the NMS runs, what it would do (never run here).
func proposal(text string, a *assistAction, why string) gin.H {
	out := gin.H{"ok": true, "answer": text}
	if why != "" {
		out["answer"] = strings.TrimSpace(text + "\n" + why)
	}
	if a != nil {
		if summary, err := checkAction(*a); err == nil {
			out["proposal"] = gin.H{"name": a.Name, "args": a.Args, "summary": summary}
		} else {
			out["answer"] = strings.TrimSpace(text + "\n(The change could not be prepared: " + err.Error() + ")")
		}
	}
	return out
}

// ruleAction: requests the quick-intent rules understand, as a proposal without a model.
func ruleAction(q string) (*assistAction, string) {
	if m := rateRe.FindStringSubmatch(q); m != nil {
		dir := strings.ToLower(m[2])
		if dir == "dl" {
			dir = "downlink"
		} else if dir == "ul" {
			dir = "uplink"
		}
		if m[4] == "" {
			return nil, "To what value? e.g. \"set the " + dir + " bitrate of slice " + m[3] + " to 50 Mbps\""
		}
		v, _ := strconv.ParseFloat(m[4], 64)
		unit := strings.ToLower(m[5])
		if unit == "" {
			unit = "mbps"
		}
		return &assistAction{Name: "slice_bitrate", Args: map[string]any{"slice": m[3], "direction": dir, "mbps": v * perUnit[unit] / 1e6}}, ""
	}
	if m := imageRe.FindStringSubmatch(q); m != nil {
		return &assistAction{Name: "nf_image", Args: map[string]any{"nf": m[1], "image": m[2]}}, ""
	}
	if undoRe.MatchString(q) {
		return &assistAction{Name: "undo_image", Args: map[string]any{}}, ""
	}
	return nil, ""
}
