// SPDX-FileCopyrightText: 2026 coRAN LABS Private Limited
// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

package webui_service

// What the "Ask about ..." box knows of the NMS and what it may change (operator 2026-11-28: "it cannot edit anything and
// does not know our NMS: make it do things too"). The model may PROPOSE one of these actions; the NMS checks it against
// this list, shows what will change, and runs it only when the operator confirms (POST /api/assist/apply), through the
// NMS's own APIs with the operator's own login — so an admin's rights are needed exactly where the pages need them.

import (
	"context"
	"fmt"
	"net/http"
	"regexp"
	"strconv"
	"strings"

	"github.com/gin-gonic/gin"
)

// nmsGuide: where things live in the TOSSI NMS and how they change (no server names, addresses or secrets).
const nmsGuide = `THE TOSSI NMS (pages, and where each thing is changed):
- Deploy > TossiCore: deploy or redeploy the core; PLMN, slice, DNNs, UE pool, subscribers; the USER PLANE (UPF type
  BESS or eUPF, mode af_packet / af_xdp / dpdk / cndp, its NIC). The UPF's SR-IOV VFs and their MAC addresses are made
  and set by the core deploy agent (fixed per port); they are not edited by hand: change the mode or NIC on Deploy.
- TOSSI Core > Subscribers: SIMs (IMSI, keys) and their device group. > gNB inventory: gNBs connected to the AMF and the
  slice's TAC (editable there). > Components: every core component and its pods. > Core KPIs. > Sensing (SenF): area,
  authorized AFs, a sensing test. > MCX: start/stop TossiCore MCX, its addresses and users.
- Intent: plain-language changes (slice bitrate, NF image, undo).
- TOSSI RAN: stacks (deploy/stop), each stack's Configs, the UE simulator, dApps, ISAC, AI studio.
- Intelligent RAN Apps: xApps (on the Near-RT RIC Deploy page: install, settings, A1 policies), rApps (UNMS), dApps.
- TOSSI SMO: Overview, Deploy, Components, Ops agent, O1. TOSSI NRT RIC: Overview, Deploy (xApps, A1 policies), Components.
- TOSSI Agents: Agents (Control: start/stop/restart any agent), Incidents, Changes. System: Servers, Users, AI model, KB.
- Every agent and TOSSI service can be started or stopped from Agents > Control or the switch on its page.`

// assistActions: what the box may propose. args: the fields each needs.
const assistActions = `ACTIONS you may propose (only these, only with every field):
- {"name":"slice_bitrate","args":{"slice":"<slice name>","direction":"downlink|uplink","mbps":<number>}}
- {"name":"slice_tac","args":{"slice":"<slice name>","tac":<1..16777215>}}
- {"name":"nf_image","args":{"nf":"<amf|smf|upf|...>","image":"<registry/name:tag>"}}
- {"name":"undo_image","args":{}}
- {"name":"mcx","args":{"on":true|false}}
- {"name":"agent","args":{"name":"<agent or service, e.g. master-agent, tossi-smo-deploy.service>","action":"start|stop|restart"}}
- {"name":"sensing_test","args":{"minutes":<1..30>}}`

type assistAction struct {
	Name string         `json:"name"`
	Args map[string]any `json:"args"`
}

var (
	sliceName = regexp.MustCompile(`^[A-Za-z0-9._-]{1,64}$`)
	agentName = regexp.MustCompile(`^[a-z0-9][a-z0-9.-]{0,80}$`)
	nfName    = regexp.MustCompile(`^[a-z0-9_-]{2,20}$`)
	imageRef  = regexp.MustCompile(`^[A-Za-z0-9./_:@-]{3,200}$`)
)

func argStr(a map[string]any, k string) string { s, _ := a[k].(string); return strings.TrimSpace(s) }

func argNum(a map[string]any, k string) (float64, bool) {
	switch v := a[k].(type) {
	case float64:
		return v, true
	case string:
		f, err := strconv.ParseFloat(strings.TrimSpace(v), 64)
		return f, err == nil
	}
	return 0, false
}

// checkAction: the action as the NMS will run it, in words, or why it is refused (unknown name, missing or bad field).
func checkAction(a assistAction) (string, error) {
	g := a.Args
	if g == nil {
		g = map[string]any{}
	}
	switch a.Name {
	case "slice_bitrate":
		s, d := argStr(g, "slice"), strings.ToLower(argStr(g, "direction"))
		n, ok := argNum(g, "mbps")
		if !sliceName.MatchString(s) || (d != "downlink" && d != "uplink") || !ok || n <= 0 || n > 100000 {
			return "", fmt.Errorf("slice_bitrate needs a slice, downlink or uplink, and mbps (0-100000)")
		}
		return fmt.Sprintf("Set the %s bitrate of slice %s to %g Mbps (every device group of the slice)", d, s, n), nil
	case "slice_tac":
		s := argStr(g, "slice")
		n, ok := argNum(g, "tac")
		if !sliceName.MatchString(s) || !ok || n < 1 || n > 16777215 || n != float64(int(n)) {
			return "", fmt.Errorf("slice_tac needs a slice and a whole TAC from 1 to 16777215")
		}
		return fmt.Sprintf("Set the TAC of slice %s to %d (a gNB must use the same TAC to connect)", s, int(n)), nil
	case "nf_image":
		nf, img := strings.ToLower(argStr(g, "nf")), argStr(g, "image")
		if !nfName.MatchString(nf) || !imageRef.MatchString(img) {
			return "", fmt.Errorf("nf_image needs an NF name and an image reference")
		}
		return fmt.Sprintf("Set the image of %s to %s (pinned for the next core deploy)", strings.ToUpper(nf), img), nil
	case "undo_image":
		return "Undo the last image change", nil
	case "mcx":
		on, ok := g["on"].(bool)
		if !ok {
			return "", fmt.Errorf("mcx needs on: true or false")
		}
		if on {
			return "Start TossiCore MCX", nil
		}
		return "Stop TossiCore MCX (its users and data stay)", nil
	case "agent":
		n, act := argStr(g, "name"), argStr(g, "action")
		if !agentName.MatchString(n) || (act != "start" && act != "stop" && act != "restart") {
			return "", fmt.Errorf("agent needs a name and start, stop or restart")
		}
		return fmt.Sprintf("%s %s", strings.Title(act), n), nil //nolint:staticcheck // one ASCII word
	case "sensing_test":
		n, ok := argNum(g, "minutes")
		if !ok {
			n = 3
		}
		if n < 1 || n > 30 {
			return "", fmt.Errorf("a sensing test runs 1 to 30 minutes")
		}
		return fmt.Sprintf("Run a %g-minute sensing test (a test AF asks the SenF to track objects)", n), nil
	}
	return "", fmt.Errorf("unknown action %q", a.Name)
}

// runAction: the action through the NMS's own APIs, with the operator's own login (auth).
func runAction(ctx context.Context, auth string, a assistAction) gin.H {
	if _, err := checkAction(a); err != nil {
		return gin.H{"ok": false, "error": err.Error()}
	}
	g := a.Args
	post := func(path string, body any) gin.H {
		v, _, err := self(ctx, auth, http.MethodPost, path, body)
		m := asMap(v)
		if why, _ := m["why"].(string); why != "" && m["ok"] == false {
			return gin.H{"ok": false, "error": why}
		}
		if err != nil {
			return gin.H{"ok": false, "error": err.Error()}
		}
		note, _ := m["note"].(string)
		return gin.H{"ok": true, "done": note}
	}
	switch a.Name {
	case "slice_bitrate":
		n, _ := argNum(g, "mbps")
		r := bitrateIntent(ctx, auth, []string{"", "set", strings.ToLower(argStr(g, "direction")), argStr(g, "slice"),
			strconv.FormatFloat(n, 'f', -1, 64), "mbps"}, true)
		if e, _ := r["error"].(string); e != "" {
			return gin.H{"ok": false, "error": e}
		}
		done, _ := r["done"].(string)
		return gin.H{"ok": true, "done": done}
	case "slice_tac":
		s := argStr(g, "slice")
		n, _ := argNum(g, "tac")
		v, _, err := self(ctx, auth, http.MethodGet, "/config/v1/network-slice/"+s, nil)
		if err != nil {
			return gin.H{"ok": false, "error": err.Error()}
		}
		slice := asMap(v)
		site := asMap(slice["site-info"])
		if site == nil {
			return gin.H{"ok": false, "error": "slice " + s + " has no site information"}
		}
		gnbs := asList(site["gNodeBs"])
		out := []any{}
		for _, x := range gnbs {
			m := asMap(x)
			c := map[string]any{}
			for k, v := range m {
				c[k] = v
			}
			c["tac"] = int(n)
			out = append(out, c)
		}
		if len(out) == 0 {
			out = append(out, map[string]any{"name": "gnb1", "tac": int(n)})
		}
		site["gNodeBs"] = out
		slice["site-info"] = site
		if _, _, err := self(ctx, auth, http.MethodPost, "/config/v1/network-slice/"+s, slice); err != nil {
			return gin.H{"ok": false, "error": err.Error()}
		}
		return gin.H{"ok": true, "done": fmt.Sprintf("slice %s now serves TAC %d", s, int(n))}
	case "nf_image":
		r := imageIntent(ctx, auth, gin.H{"kind": "set-image", "nf": strings.ToLower(argStr(g, "nf")), "image": argStr(g, "image"), "apply": true}, "")
		if e, _ := r["error"].(string); e != "" {
			return gin.H{"ok": false, "error": e}
		}
		done, _ := r["done"].(string)
		return gin.H{"ok": true, "done": done}
	case "undo_image":
		r := imageIntent(ctx, auth, gin.H{"kind": "undo"}, "")
		if e, _ := r["error"].(string); e != "" {
			return gin.H{"ok": false, "error": e}
		}
		done, _ := r["done"].(string)
		return gin.H{"ok": true, "done": done}
	case "mcx":
		return post("/api/deploy/mcx", gin.H{"enabled": g["on"]})
	case "agent":
		return post("/api/deploy/agents/"+argStr(g, "name")+"/"+argStr(g, "action"), gin.H{})
	case "sensing_test":
		n, ok := argNum(g, "minutes")
		if !ok {
			n = 3
		}
		return post("/api/deploy/senf/test", gin.H{"minutes": n})
	}
	return gin.H{"ok": false, "error": "unknown action"}
}

// AddAssistApply serves POST /api/assist/apply {name, args}: one confirmed action, run with the caller's own login.
func AddAssistApply(engine *gin.Engine, middlewares ...gin.HandlerFunc) {
	h := append(append([]gin.HandlerFunc{}, middlewares...), func(c *gin.Context) {
		var a assistAction
		if err := c.ShouldBindJSON(&a); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"ok": false, "error": "name and args are needed"})
			return
		}
		ctx, cancel := context.WithTimeout(c.Request.Context(), 60e9)
		defer cancel()
		c.JSON(http.StatusOK, runAction(ctx, c.GetHeader("Authorization"), a))
	})
	engine.POST("/api/assist/apply", h...)
}
