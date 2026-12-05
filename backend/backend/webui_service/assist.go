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
is live) and the NMS guide below, completely and in plain words: a short answer for a simple question, a few lines or a
short list when more is asked. Say what is wrong and why if something is, and where in the NMS to change it. Never
invent values; if the STATUS does not show something, say so. Speak of the network in plain words: never quote the
STATUS's field names or JSON paths.

DEPLOY in the STATUS is the core deploy agent's own record: the server(s) the core is deployed on (name, address,
"this server" = the server the NMS runs on), the release, the user plane, PLMN, slice, DNNs, and the last deploy's
steps. The earlier turns of this conversation come before the question: use them for what "it" or "that" means.

When the operator asks you to CHANGE something that one of the ACTIONS does, propose that action: the NMS shows it and
runs it only when the operator confirms. Never claim you changed anything yourself. If no action does it, say which NMS
page does.

Reply with ONE JSON object only: {"answer": "<your words>", "action": null | {"name": "...", "args": {...}}}

` + nmsGuide + "\n\n" + assistActions

func domainContext(ctx context.Context, domain string) (any, error) {
	switch domain {
	case "core":
		return gin.H{"core": coreStatus(ctx), "deploy": coreDeployView(ctx)}, nil
	case "smo", "ric", "o1":
		d := domainsStatus(ctx)
		return d[domain], nil
	case "ran":
		d := domainsStatus(ctx)
		return d["ran"], nil
	}
	return nil, fmt.Errorf("unknown domain %q (core, ran, smo, ric, o1)", domain)
}

// assistTurn: one earlier turn of the conversation (the page keeps it, so a refresh does not lose it).
type assistTurn struct {
	Role    string `json:"role"` // user | assistant
	Content string `json:"content"`
}

const (
	assistHistoryTurns = 8     // the last turns sent with a question
	assistTurnChars    = 2000  // one turn's text at most
	assistStatusBytes  = 24000 // above this the NFs' KPIs are left out (never cut in the middle)
)

// coreDeployView: the core deploy agent's targets and its last record, the parts an operator asks about (where, which
// release, which user plane), never a token or a password. Empty when the deploy agent does not answer.
func coreDeployView(ctx context.Context) gin.H {
	base := strings.TrimRight(os.Getenv("TOSSI_DEPLOY_URL"), "/")
	if base == "" {
		return gin.H{"why": "no core deploy agent is connected to this NMS"}
	}
	get := func(path string, out any) error {
		c, cancel := context.WithTimeout(ctx, 4*time.Second)
		defer cancel()
		req, err := http.NewRequestWithContext(c, http.MethodGet, base+path, nil)
		if err != nil {
			return err
		}
		if t := os.Getenv("TOSSI_DEPLOY_TOKEN"); t != "" {
			req.Header.Set("Authorization", "Bearer "+t)
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			return err
		}
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			return fmt.Errorf("answered %d", resp.StatusCode)
		}
		return json.NewDecoder(io.LimitReader(resp.Body, 4<<20)).Decode(out)
	}
	var tg struct {
		Targets []map[string]any `json:"targets"`
	}
	var st map[string]any
	if err := get("/api/deploy/targets", &tg); err != nil {
		return gin.H{"why": "the core deploy agent does not answer (" + err.Error() + ")"}
	}
	keep := []string{"server", "release", "namespace", "upf_type", "upf_mode", "upf_nic", "plmn", "slice", "dnns",
		"subscribers", "steps", "host_upf_verdict"}
	var servers []gin.H
	var runsOn []string
	for _, t := range tg.Targets {
		if on, _ := t["deployed"].(bool); on {
			runsOn = append(runsOn, fmt.Sprint(t["address"]))
		}
		// plain words for keys: the model repeats what it reads (operator 2026-12-05: answers quoted 'core_deployed')
		v := gin.H{"server": t["name"], "address": t["address"], "is the NMS's own server": t["host"],
			"reachable": t["reachable"], "TossiCore runs here now": t["deployed"]}
		if rec, ok := t["record"].(map[string]any); ok && len(rec) > 0 {
			r := gin.H{}
			for _, k := range keep {
				if x, ok := rec[k]; ok {
					r[k] = x
				}
			}
			if at, ok := rec["deployed_at"].(float64); ok && at > 0 {
				r["deployed_at"] = time.Unix(int64(at), 0).UTC().Format(time.RFC3339)
			}
			// a removed core keeps its record: said as removed, or the model takes it for what runs (live 2026-12-05)
			if on, _ := t["deployed"].(bool); on {
				v["what its deploy set up"] = r
			} else {
				v["what the last deploy had set up (removed since)"] = r
			}
		}
		servers = append(servers, v)
	}
	// the answer to "where does the core run", worked out here, never left to the model
	out := gin.H{"TossiCore runs on now": "no server", "servers": servers}
	if len(runsOn) > 0 {
		out["TossiCore runs on now"] = strings.Join(runsOn, ", ")
	}
	if get("/api/deploy/status", &st) == nil {
		out["a deploy or destroy runs now"] = st["running"]
		if last, ok := st["last"].(map[string]any); ok && len(last) > 0 {
			// the last action, which may be a destroy after that deploy (live 2026-12-05: asked "what did the last
			// deploy action do?", the model told the deploy of the day before; the core had been destroyed since)
			l := gin.H{"what": last["action"], "went through": last["ok"]}
			if w, _ := last["why"].(string); w != "" {
				l["why it stopped"] = w
			}
			if at, ok := last["ended_at"].(float64); ok && at > 0 {
				l["ended"] = time.Unix(int64(at), 0).UTC().Format(time.RFC3339)
			}
			out["the last action of the deploy agent"] = l
		}
	}
	return out
}

// statusJSON: the status as whole JSON; when it is too long the NFs' KPIs go first (a cut JSON misleads the model).
func statusJSON(status any) string {
	st, _ := json.Marshal(status)
	if len(st) <= assistStatusBytes {
		return string(st)
	}
	var m any
	_ = json.Unmarshal(st, &m)
	var drop func(any)
	drop = func(x any) {
		switch v := x.(type) {
		case map[string]any:
			delete(v, "kpis")
			for _, y := range v {
				drop(y)
			}
		case []any:
			for _, y := range v {
				drop(y)
			}
		}
	}
	drop(m)
	st, _ = json.Marshal(m)
	return string(st)
}

// turns: the last earlier turns, each a user or assistant line, each not too long.
func turns(history []assistTurn) []map[string]string {
	if len(history) > assistHistoryTurns {
		history = history[len(history)-assistHistoryTurns:]
	}
	var out []map[string]string
	for _, h := range history {
		if h.Role != "user" && h.Role != "assistant" || strings.TrimSpace(h.Content) == "" {
			continue
		}
		c := h.Content
		if len(c) > assistTurnChars {
			c = c[:assistTurnChars]
		}
		out = append(out, map[string]string{"role": h.Role, "content": c})
	}
	return out
}

func askGateway(ctx context.Context, question string, status any, history ...assistTurn) (string, error) {
	base := strings.TrimRight(os.Getenv("TOSSI_AGENTS_URL"), "/")
	if base == "" {
		return "", fmt.Errorf("no AI gateway: TOSSI Agents are not connected to this NMS")
	}
	msgs := []map[string]string{{"role": "system", "content": assistSystem}}
	msgs = append(msgs, turns(history)...)
	msgs = append(msgs, map[string]string{"role": "user", "content": "STATUS:\n" + statusJSON(status) + "\n\nQUESTION: " + question})
	body, _ := json.Marshal(map[string]any{
		"max_tokens":  1500,
		"temperature": 0,
		"messages":    msgs,
		// the operator waits for this answer: the master runs it in the operator lane (a model slot kept free for
		// the operator), not behind the agents' background calls
		"tossi_lane": "operator",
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
			Domain   string       `json:"domain"`
			Question string       `json:"question"`
			History  []assistTurn `json:"history"`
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
		ans, err := askGateway(ctx, strings.TrimSpace(in.Question), st, in.History...)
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
