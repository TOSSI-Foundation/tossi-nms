<!-- SPDX-FileCopyrightText: 2026 TOSSI Foundation -->
<!-- SPDX-License-Identifier: Apache-2.0 -->

# TOSSI NMS — architecture and API calls

## 1. The parts and the protocol they speak

Every call in the NMS is **REST: HTTP + JSON**. A page sends an HTTP request (GET to read, POST/PUT/PATCH/DELETE
to change), the answer is a JSON document. There is no GraphQL, gRPC or WebSocket between the browser and the NMS.

| Part | Language | Web framework | Speaks | Port |
|---|---|---|---|---|
| **NMS frontend** (the pages) | TypeScript | Next.js 15 + React 18, React Query for data | calls the NMS backend over REST | runs in the browser |
| **NMS backend** (`webconsole`) | **Go** | **Gin** | REST server for the pages; REST client of every service below | **5000** (UI + API), **5001** (nfconfig) |
| **NMS database** | — | MongoDB | the backend's store (users, slices, device groups, SIMs) | 27017 |
| Master agent (MDO) — TOSSI Agents | Python | stdlib `http.server` (ThreadingHTTPServer) | REST (JSON) | 8090 |
| Core deploy agent | Python | stdlib `http.server` | REST | 8095 |
| RAN deploy agent | Python | stdlib `http.server` | REST | 8096 |
| SMO deploy agent / SMO ops agent | Python | stdlib `http.server` | REST | 8097 / 8101 |
| Near-RT RIC agent | Python | stdlib `http.server` | REST | 8102 (host) |
| O1 agent | Python | stdlib `http.server` | REST | 8098 |
| RAN layer agents (`ran-agents`) | Python | **FastAPI** | REST | 8100 |
| RAN live backend (`ran-live`) | JavaScript (Node.js) | Node `http` | REST | 8102 (in cluster) |
| ISAC Sionna service | Python | its own HTTP API | REST | (GPU host) |
| TossiCore NFs (AMF, SMF, …) | Go | — | read `/nfconfig/*` from the NMS (REST GET) | — |

Between the agents themselves (not the NMS) the protocol is **A2A-T** (JSON-RPC messages over HTTP).

---

## 2. How one call travels

```mermaid
sequenceDiagram
  participant P as Page (React)
  participant B as NMS backend (Go, Gin)
  participant U as Upstream service
  P->>B: GET /api/<area>/<path>  (Authorization: Bearer JWT)
  B->>B: check the JWT (user or admin); admin-only for actions
  alt the NMS's own data
    B->>B: config API reads/writes MongoDB
  else another service
    B->>U: same method + path (its own token added)
    U-->>B: JSON
  end
  B-->>P: JSON (or 503 "… is not connected", 502/504 "not answering")
  P->>P: React Query caches it, the page renders, polls again
```

1. **The page** calls a relative URL such as `/api/agents/...` with the login token (`Authorization: Bearer <JWT>`).
2. **Gin middleware** checks the JWT (signed by the NMS at login). Changing calls (deploy, stop, approve…) need the
   **admin** role.
3. Either the backend answers itself (config API, MongoDB), or a **reverse proxy** forwards the request unchanged to
   the right service, **adding that service's token** (the browser never sees service tokens).
4. The JSON answer comes back; **React Query** keeps it and re-asks every few seconds (`refetchInterval`), so pages
   stay live.

### The routing table (NMS path → service)
| Browser calls | Goes to | Env var for the address |
|---|---|---|
| `/login`, `/status` | NMS backend (auth) | — |
| `/config/v1/*`, `/api/subscriber/*`, `/api/registered-ue-context/*` | NMS backend (config API + MongoDB) | — |
| `/nfconfig/*` (port 5001) | NMS backend (nfconfig) — called by the core NFs, not pages | — |
| `/api/agents/*` | master agent (MDO) | `TOSSI_AGENTS_URL` |
| `/api/deploy/*` | core deploy agent | `TOSSI_DEPLOY_URL` |
| `/api/ran/deploy/*` | RAN deploy agent | `TOSSI_RAN_DEPLOY_URL` |
| `/api/ran/agents*` | RAN layer agents | `TOSSI_RAN_AGENTS_URL` |
| `/api/ran/isac-sim/*` | ISAC Sionna service | `TOSSI_ISAC_SIM_URL` |
| `/api/ran/*` (everything else) | RAN live backend | `TOSSI_RAN_URL` |
| `/api/smo/*`, `/api/smo-ops/*` | SMO deploy agent, SMO ops agent | `TOSSI_SMO_URL`, `TOSSI_SMO_OPS_URL` |
| `/api/ric/*` | Near-RT RIC agent | `TOSSI_RIC_URL` |
| `/api/o1/*` | O1 agent | `TOSSI_O1_URL` |

Each has a matching `…_TOKEN` env var. An address that is not set → the NMS answers **503** with a sentence naming
what is missing, so a page can say it plainly.

### What each proxy lets through (an allowlist, not "everything")
| Proxy | GET | POST / other methods |
|---|---|---|
| `/api/agents/*` | **any path** | POST only for the paths in `adminWrites` (+ change decisions), **admin**; other methods → 405 |
| `/api/ran/*` (all four RAN upstreams) | **any path** | any path, **admin** |
| `/api/deploy/*` | only listed paths (`/questions`, `/status`, `/targets`, `/workloads`, `/links`, `/links/prepare`, `/kb`) | only listed actions, admin |
| `/api/smo/*`, `/api/smo-ops/*`, `/api/ric/*`, `/api/o1/*` | only listed paths (e.g. RIC: `/flavours`, `/targets`, `/servers`, `/status`, `/registration`, `/e2/nodes`, `/xapps`, `/jobs`) | only listed actions, admin (a `/check` may be open) |
| anything not listed | → **404** "no such … endpoint" | → 404 |

The lists live in each proxy's Go file (`backend/webui_service/<area>_proxy.go`), in its `switch` on path and
method (agents: the `adminWrites` map).

---

## 3. The calls, by area

### 3.1 Core — the NMS's own API (Go, MongoDB)
| Method + path | Does |
|---|---|
| `POST /login` | sign in → JWT |
| `GET /status` | is my session valid |
| `GET/POST/PUT/DELETE /config/v1/account[/:username]`, `POST …/:username/change_password` | user accounts (admin) |
| `GET/POST/PUT/DELETE /config/v1/network-slice[/:slice-name]` | slices: PLMN, SST/SD, TAC, gNBs, UPF |
| `GET/POST/PUT/DELETE /config/v1/device-group[/:group-name]` | device groups: UE IP pool, DNN, QoS, IMSIs |
| `GET/POST/DELETE /config/v1/inventory/gnb[/:gnb-name]` | gNB inventory |
| `GET/POST/DELETE /config/v1/inventory/upf[/:upf-hostname]` | UPF inventory |
| `GET/POST/PUT/DELETE /api/subscriber[/:ueId]` | SIMs: IMSI, K, OPc, SQN |
| `GET /api/registered-ue-context[/:supi]` | UE contexts |

**nfconfig (port 5001) — how the core gets its configuration** (GET only, read by the NFs):
`/nfconfig/plmn`, `/nfconfig/plmn-snssai`, `/nfconfig/access-mobility`, `/nfconfig/session-management`,
`/nfconfig/policy-control`, `/nfconfig/qos/:dnn/:imsi`.
A write to a slice or device group signals the nfconfig server (an in-process channel), which rebuilds its answers
from MongoDB; the NFs fetch them again.

### 3.2 Core — deploy agent (`/api/deploy/*`)
| Path | Does |
|---|---|
| `GET /api/deploy/targets` | servers it can deploy to |
| `GET /api/deploy/questions`, `POST /api/deploy/check` | the deploy form; a plan/check before deploying |
| `POST /api/deploy/apply`, `POST /api/deploy/destroy` | deploy / remove TossiCore (+ NEF, SenF, MCX) |
| `GET /api/deploy/status` | the run in progress and its log |
| `POST /api/deploy/kubernetes` | install Kubernetes on a server |
| `GET /api/deploy/workloads` | what runs on a server |
| `GET /api/deploy/links`, `POST /api/deploy/links/prepare`, `POST /api/deploy/links/connect` | core ↔ RAN links (AMF route, N3 route, SIMs) |
| `GET /api/deploy/kb`, `POST /api/deploy/kb/run` | the knowledge base install |

### 3.3 RAN
**RAN deploy agent (`/api/ran/deploy/*`, the page code calls them as `/api/deploy/...` through `ranApi`)**
| Path | Does |
|---|---|
| `GET /stacks`, `GET /stacks/<name>/report` | the stack catalog; a stack's readiness check |
| `POST /stacks/<name>/check` / `build` / `deploy` / `stop` | run a job on a stack |
| `GET /stacks/<name>/status` | its pods/processes (+ an NTN stack's satellite pass) |
| `GET /stacks/<name>/logs/<pod>[/<container>]` | a component's log |
| `GET /jobs`, `GET /jobs/<id>`, `POST /jobs/<id>/cancel` | job list, one job's log, cancel |
| `GET /running`, `GET /targets`, `GET /env` | what runs; target servers; the environment |
| `/dapps/catalog`, `/dapps/packages[/…]`, `/dapps/containers[/…]` | dApp catalog and packages |
| `/e2` | E2 to a Near-RT RIC |
| `/isac/…`, `/isac/config`, `/isac-service` | ISAC |
| `/ml/models`, `/ml/benchmarks`, `/ml/train` | AI-RAN models |
| `/ues`, `/ues/config`, `/ues/diagnose`, `/ues/fix`, `/ues/gnb-log`, `/ues/settings` | simulated UEs |
| `/agent`, `/agent/message`, `/agent/decide`, … | the RAN chat agent |

**RAN live backend (`/api/ran/*`)**: `/api/ran/state`, `/api/ran/cells`, `/api/ran/kpis/cells`, `/api/ran/alarms`, …
(gNB, cells, UEs, KPIs from the DU's remote control and the gNB logs).

**RAN layer agents (`/api/ran/agents*`, FastAPI)**: `/api/agents`, `/api/state`, `/api/health`, the pending ledger.

### 3.4 TOSSI Agents (`/api/agents/api/v1/agents/*`, master agent)
`status`, `kpis`, `problems`, `facts`, `fleet`, `servers`, `incidents`, `findings`, `diagnosis`, `cases`, `changes`,
`change-records[/<id>[/answer|/execute]]`, `intent`, `intents`, `intent-reading[/<id>[/step]]`, `inventory`, `judge`,
`kb`, `knowledge/search`, `known-good`, `learned`, `activity`, `handoffs`, `datapath`, `gnb`, `domain-agents`,
`execute`, `mdo`, `shared` …
Used by Overview, Agents, Incidents, Alarms, Servers, Changes, Journal, Intent, Knowledge, Core/RAN KPIs.

### 3.5 SMO, RIC, O1
`/api/smo/*` (SMO deploy agent), `/api/smo-ops/*` (SMO ops agent), `/api/ric/*` (RIC agent: deploy, E2 nodes, A1,
xApps), `/api/o1/*` (O1 agent).

---

## 4. How to add a call

Pick the case that matches where the data lives.

### Case A — the service already has the endpoint; only a page needs it (frontend only)
Example: show `/stacks/<name>/report` somewhere new. (Only if the NMS proxy already lets that path through —
section 2's allowlist table; otherwise also do Case C step 3.)
1. In the page/component, read it through the existing helper of that area:
   ```ts
   // RAN deploy agent: useRanPoll adds /api/ran in front and polls every 5 s
   const q = useRanPoll<{ problems: string[] }>(`/api/deploy/stacks/${name}/report`, 5000);
   ```
   Agents: `agentsGet("<path>")` or `get("<path>")` in `utils/agents/live.ts`; core deploy agent: helpers in
   `utils/deploy.ts`; config API: `utils/*Operations.ts`.
2. Render `q.data`; handle `q.isPending` and `q.isError`.
No backend change when the path is already allowed by the proxy.

### Case B — a new endpoint in the NMS backend itself (Go), e.g. a core call answered from MongoDB
1. Write the handler (Gin): `func GetSomething(c *gin.Context) { … c.JSON(http.StatusOK, data) }` in `configapi/`.
2. Register it in the routes table (`configapi/routers.go`):
   ```go
   {
       "GetSomething",          // name
       http.MethodGet,          // method
       "/something",            // pattern (under /config/v1)
       GetSomething,            // handler
   },
   ```
   The group already carries the JWT middleware (and the nfconfig sync for writes).
3. Database access goes through `dbadapter` (MongoDB).
4. Add a test next to it (`*_test.go`, `go test ./...`).
5. Frontend: a small function in `utils/` that calls `/config/v1/something` with the token, then Case A.

### Case C — a new endpoint in a service behind a proxy (core deploy, RAN, SMO, RIC, O1, agents)
1. Add it **in that service**. Most are Python stdlib servers: one more branch in the request handler, e.g. in the
   master agent's `do_GET`:
   ```python
   if p == "/api/v1/agents/my-view":
       return self._send(200, {"items": my_view()})
   ```
   (`ran-agents` is FastAPI: `@app.get("/api/my-view")`.)
2. Test it in that service's tests.
3. **Let it through the NMS proxy** (section 2, "What each proxy lets through"):
   - **agents**: a GET needs nothing; a POST: add its path to `adminWrites` in `agents_proxy.go`;
   - **RAN**: nothing to add (GET open, other methods admin);
   - **core deploy, SMO, SMO-ops, RIC, O1**: add the path to the proxy's `switch` — to the GET list (any signed-in
     user) or to the action list (admin), e.g. in `ric_proxy.go`:
     ```go
     case method == http.MethodGet && (path == "/status" || … || path == "/my-view"):
         forward(c)
     ```
   then rebuild the NMS. Without this the page gets **404 "no such … endpoint"**.
4. Then Case A for the page.

### Case D — a whole new service the NMS must reach (a new area)
1. Backend: copy an existing proxy file (`backend/webui_service/smo_proxy.go` is the smallest) to `my_proxy.go`:
   it reads `TOSSI_MY_URL` / `TOSSI_MY_TOKEN`, mounts `/api/my/*path`, answers 503 when the URL is unset, adds the
   token, forwards the call.
2. Register it in `webui_init.go` in both places (with and without authentication):
   `AddMyProxy(subconfig_router, adminOnly, authMiddleware)`.
3. Install: add `TOSSI_MY_URL` and `TOSSI_MY_TOKEN` to the NMS Secret in the install manifest.
4. Frontend: a helper `utils/my/api.ts` calling `/api/my/...`, then Case A.
5. Dev server: add a rewrite for `/api/my/:path*` in `next.config.js` (only for `next dev`).

---

## 5. Login and roles
1. `POST /login` → the password is checked against its **bcrypt** hash in MongoDB.
2. The NMS returns a **JWT** (HS256, signed with the NMS's own secret) holding the username and role
   (`user` or `admin`).
3. The browser keeps it (cookie `user_token`) and sends `Authorization: Bearer <JWT>` on every call.
4. Every API checks it; actions (deploy, stop, approve, user changes) need `admin`.
5. The deploy agent has its own NMS account (a service account, admin) to write the core's settings and SIMs.

---

## 6. Data the NMS keeps (MongoDB)
| Database | Holds |
|---|---|
| `tossi` | each SIM's subscription (`subscriptionData.provisionedData.amData`, `smData`, `smfSelectionSubscriptionData`) and policy (`policyData.ues.amData`, `smData`) |
| `authentication` | each SIM's keys (`subscriptionData.authenticationData.authenticationSubscription`) |
| `tossi_nms` | user accounts; device groups and slices (`webconsoleData.snapshots.*`) |

---

## 7. What each page depends on (today)
| Page | Data from | Works without TOSSI Agents |
|---|---|---|
| Subscribers, Inventory, network config, Users | NMS backend + MongoDB | yes |
| Deploy (core), TOSSI RAN, dApps, ISAC, SMO, RIC, O1 | the deploy agents | yes |
| RAN live, RAN logs | RAN live backend | yes |
| Overview | mostly TOSSI Agents | mostly no |
| Core KPIs, RAN KPIs | TOSSI Agents' KPI reports | no |
| Alarms | TOSSI Agents + RAN alarms | partly |
| Servers | TOSSI Agents (server list) | no |
| Agents, Incidents, Changes, Journal, Intent, Knowledge | TOSSI Agents | no (by nature) |

The NMS backend does not observe the network on its own (no Kubernetes, NRF or Prometheus reads served to pages),
and cannot start or stop agents; those come from the agents and the install today.
