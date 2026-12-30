// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

package webui_service

// The NMS copilot ("Ask TOSSI", the pill on every page; operator 2026-12-06). The thinking and the fixing run in TOSSI
// Agents (the master's copilot, master_agent/copilot.py): it reads the deploy agents and its own incidents, retries a
// deploy that failed by itself for an admin, and proposes everything else. This NMS adds who asks (from their sign-in,
// never from the page), the NMS's own actions and guide, and relays the turn:
//
//	POST /api/copilot               {message, history, page: {path, title, text}, session, auto}
//	                                -> {ok, turn, session}: follow it at GET /api/copilot/turn/<id>
//	                                -> {ok, view}: a request the rules understand, answered here with no model
//	GET  /api/copilot/turn/:id      the turn so far: steps, then the answer and the proposals
//	POST /api/copilot/turn/:id/stop the turn ends after the step in progress
//	POST /api/copilot/apply         {session, proposal, runner, tool, args}: one proposal an ADMIN confirmed. The NMS's
//	                                own actions (runner "nms") run here with the admin's own sign-in; the others in
//	                                TOSSI Agents.

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/TOSSI-Foundation/tossi-nms/backend/auth"
	"github.com/gin-gonic/gin"
)

var copilotTurnID = regexp.MustCompile(`^[a-f0-9]{8,64}$`)

// agentsCall: one call to the TOSSI Agents master with the operator token (never the caller's NMS sign-in).
func agentsCall(ctx context.Context, method, path string, body any) (int, map[string]any, error) {
	base := strings.TrimRight(os.Getenv("TOSSI_AGENTS_URL"), "/")
	if base == "" {
		return 0, nil, fmt.Errorf("TOSSI Agents are not connected to this NMS (TOSSI_AGENTS_URL)")
	}
	var rd io.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		rd = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, base+path, rd)
	if err != nil {
		return 0, nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	if t := os.Getenv("TOSSI_AGENTS_TOKEN"); t != "" {
		req.Header.Set("Authorization", "Bearer "+t)
	}
	resp, err := (&http.Client{Timeout: 30 * time.Second}).Do(req)
	if err != nil {
		return 0, nil, fmt.Errorf("TOSSI Agents do not answer")
	}
	defer resp.Body.Close()
	var out map[string]any
	_ = json.NewDecoder(io.LimitReader(resp.Body, 4<<20)).Decode(&out)
	return resp.StatusCode, out, nil
}

// copilotError: why the copilot cannot answer, as the panel says it (code: what the panel offers next).
func copilotError(code int, err error) gin.H {
	switch {
	case err != nil:
		return gin.H{"ok": false, "code": "agents-down", "error": err.Error()}
	case code == http.StatusNotFound:
		return gin.H{"ok": false, "code": "no-copilot",
			"error": "TOSSI Agents on this site do not have the copilot yet: update TOSSI Agents to a release with it"}
	default:
		return gin.H{"ok": false, "code": "agents-error", "error": fmt.Sprintf("TOSSI Agents answered %d", code)}
	}
}

// nmsProposals: the NMS's own proposals in a turn, each said in words (what will change) or marked as one that cannot
// run (a missing or wrong value): the model's words are never shown as the change itself.
func nmsProposals(v map[string]any) {
	ps, _ := v["proposals"].([]any)
	for _, x := range ps {
		p, _ := x.(map[string]any)
		if p == nil || p["runner"] != "nms" {
			continue
		}
		args, _ := p["args"].(map[string]any)
		name := strings.TrimPrefix(fmt.Sprint(p["tool"]), "nms.")
		if summary, err := checkAction(assistAction{Name: name, Args: args}); err == nil {
			p["label"] = summary
		} else {
			p["invalid"] = err.Error()
		}
	}
}

// AddCopilot serves the copilot. secret: the NMS sign-in key (nil when sign-in is off: everyone is an admin there, as
// on every other page).
func AddCopilot(engine *gin.Engine, secret []byte, middlewares ...gin.HandlerFunc) {
	caller := func(c *gin.Context) (string, bool) {
		if secret == nil {
			return "operator", true
		}
		name, admin, ok := auth.Caller(c.GetHeader("Authorization"), secret)
		if !ok {
			return "", false
		}
		return name, admin
	}
	with := func(h gin.HandlerFunc) []gin.HandlerFunc {
		return append(append([]gin.HandlerFunc{}, middlewares...), h)
	}
	hist := newChatHistory()
	addCopilotHistory(engine, hist, caller, with)
	go hist.recoverRunning()

	engine.POST("/api/copilot", with(func(c *gin.Context) {
		var in struct {
			Message string         `json:"message"`
			History []any          `json:"history"`
			Page    map[string]any `json:"page"`
			Session string         `json:"session"`
			Auto    *bool          `json:"auto"`
		}
		if err := c.ShouldBindJSON(&in); err != nil || strings.TrimSpace(in.Message) == "" {
			c.JSON(http.StatusBadRequest, gin.H{"ok": false, "error": "a message is needed"})
			return
		}
		name, admin := caller(c)
		// the conversation, kept (copilot_history.go): its earlier turns come from what was kept, not from the browser
		if !chatID.MatchString(in.Session) {
			in.Session = newChatID()
		}
		pageTitle, _ := in.Page["title"].(string)
		pagePath, _ := in.Page["path"].(string)
		if pageTitle == "" {
			pageTitle = pagePath
		}
		st := chatStoreNow()
		var question *chatMsg
		if st != nil {
			_, earlier, q, mine, err := hist.begin(st, in.Session, name, in.Message, pageTitle, pagePath)
			switch {
			case !mine:
				c.JSON(http.StatusForbidden, gin.H{"ok": false, "code": "not-yours", "error": "This conversation is someone else's: start a new one"})
				return
			case err != nil:
				st = nil // the database did not answer: the copilot still answers, the conversation is only not kept
			default:
				question = q
				in.History = turnHistory(earlier)
			}
		}
		// the answer as it starts: kept, then followed to its end here (or finished at once)
		ans := chatMsg{ID: newChatID(), Conv: in.Session, Owner: name, Seq: nextSeq(), Role: "assistant", At: nowMs()}
		reply := func(out gin.H) {
			out["session"], out["kept"] = in.Session, st != nil
			if st != nil {
				out["messages"] = gin.H{"question": question.ID, "answer": ans.ID}
			}
			c.JSON(http.StatusOK, out)
		}
		failed := func(out gin.H) {
			if st != nil {
				ans.State, ans.Failed = "failed", map[string]any{"code": out["code"], "error": out["error"]}
				hist.answer(st, &ans)
			}
			reply(out)
		}
		// what the rules already understand needs no model: a proposal at once, even with TOSSI Agents down
		if a, why := ruleAction(strings.TrimSpace(in.Message)); a != nil || why != "" {
			view := gin.H{"state": "done", "steps": []any{}, "answer": why, "proposals": []any{}}
			if a != nil {
				summary, err := checkAction(*a)
				if err != nil {
					view["answer"] = "That change could not be prepared: " + err.Error()
				} else {
					view["answer"] = "I can do that from here. Confirm it below."
					view["proposals"] = []any{gin.H{"id": "rule", "tool": "nms." + a.Name, "runner": "nms", "args": a.Args,
						"label": summary}}
				}
			}
			if st != nil {
				ans.State, ans.Text, ans.View = "done", fmt.Sprint(view["answer"]), map[string]any(view)
				hist.answer(st, &ans)
			}
			reply(gin.H{"ok": true, "view": view})
			return
		}
		auto := in.Auto == nil || *in.Auto
		acts := make([]gin.H, 0, len(nmsActions))
		for _, a := range nmsActions {
			acts = append(acts, gin.H{"name": a.Name, "about": a.About})
		}
		ctx, cancel := context.WithTimeout(c.Request.Context(), 30*time.Second)
		defer cancel()
		code, out, err := agentsCall(ctx, http.MethodPost, "/api/v1/agents/copilot", gin.H{
			"message": in.Message, "history": in.History, "page": in.Page, "session": in.Session, "auto": auto && admin,
			"user": gin.H{"name": name, "admin": admin}, "nms_actions": acts, "nms_guide": nmsGuide,
		})
		if err != nil || code != http.StatusOK {
			failed(copilotError(code, err))
			return
		}
		turn, _ := out["turn"].(string)
		if st != nil && copilotTurnID.MatchString(turn) {
			ans.State, ans.Turn = "running", turn
			hist.answer(st, &ans)
			go hist.follow(st, ans)
		}
		delete(out, "session")
		reply(gin.H(out))
	})...)

	engine.GET("/api/copilot/turn/:id", with(func(c *gin.Context) {
		id := c.Param("id")
		if !copilotTurnID.MatchString(id) {
			c.JSON(http.StatusBadRequest, gin.H{"ok": false, "error": "not a turn id"})
			return
		}
		code, out, err := agentsCall(c.Request.Context(), http.MethodGet, "/api/v1/agents/copilot/turn/"+id, nil)
		if err != nil || code != http.StatusOK {
			if code == http.StatusNotFound && out != nil && out["error"] != nil {
				c.JSON(http.StatusOK, gin.H{"ok": false, "code": "gone", "error": "TOSSI Agents no longer have this turn (they restarted): ask again"})
				return
			}
			c.JSON(http.StatusOK, copilotError(code, err))
			return
		}
		if out["state"] != "running" {
			hist.saved(id)
		}
		nmsProposals(out)
		c.JSON(http.StatusOK, out)
	})...)

	engine.POST("/api/copilot/turn/:id/stop", with(func(c *gin.Context) {
		id := c.Param("id")
		if !copilotTurnID.MatchString(id) {
			c.JSON(http.StatusBadRequest, gin.H{"ok": false, "error": "not a turn id"})
			return
		}
		code, out, err := agentsCall(c.Request.Context(), http.MethodPost, "/api/v1/agents/copilot/turn/"+id+"/stop", gin.H{})
		if err != nil || code != http.StatusOK {
			c.JSON(http.StatusOK, copilotError(code, err))
			return
		}
		c.JSON(http.StatusOK, out)
	})...)

	engine.POST("/api/copilot/apply", with(func(c *gin.Context) {
		var in struct {
			Session  string         `json:"session"`
			Proposal string         `json:"proposal"`
			Runner   string         `json:"runner"`
			Tool     string         `json:"tool"`
			Args     map[string]any `json:"args"`
			Message  string         `json:"message"` // the answer it was proposed in: what became of it is kept there
		}
		if err := c.ShouldBindJSON(&in); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"ok": false, "error": "session, proposal, runner and tool are needed"})
			return
		}
		name, admin := caller(c)
		if !admin {
			c.JSON(http.StatusForbidden, gin.H{"ok": false, "error": "only an admin confirms a change"})
			return
		}
		ctx, cancel := context.WithTimeout(c.Request.Context(), 90*time.Second)
		defer cancel()
		// what became of it, on its answer: who confirmed it, when, and the result
		keep := func(out map[string]any) {
			ok, _ := out["ok"].(bool)
			text, _ := out["done"].(string)
			if !ok {
				text, _ = out["error"].(string)
			}
			hist.decide(chatStoreNow(), in.Session, in.Message, in.Proposal,
				map[string]any{"ok": ok, "text": clipText(text, 400), "by": name, "at": nowMs(), "tool": in.Tool, "args": in.Args}, ok)
		}
		if in.Runner == "nms" {
			out := runAction(ctx, c.GetHeader("Authorization"), assistAction{Name: strings.TrimPrefix(in.Tool, "nms."), Args: in.Args})
			keep(out)
			c.JSON(http.StatusOK, out)
			return
		}
		code, out, err := agentsCall(ctx, http.MethodPost, "/api/v1/agents/copilot/apply",
			gin.H{"session": in.Session, "proposal": in.Proposal, "by_user": name})
		if err != nil || (code != http.StatusOK && code != http.StatusConflict) {
			e := copilotError(code, err)
			keep(e)
			c.JSON(http.StatusOK, e)
			return
		}
		keep(out)
		c.JSON(http.StatusOK, out)
	})...)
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
