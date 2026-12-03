<!-- SPDX-FileCopyrightText: 2026 TOSSI Foundation -->
<!-- SPDX-License-Identifier: Apache-2.0 -->

# Building the TOSSI NMS

The NMS is **one image**: the web UI (Next.js, `frontend/`) built into static files and embedded in the Go backend
(`backend/`, the `webconsole` binary). The `Dockerfile` at the root does all of it.

## Where things are

| Part | Path |
|---|---|
| UI pages | `frontend/app/(nms)/` (one folder per page) |
| RAN pages | `frontend/app/(nms)/ran/`, `frontend/app/(nms)/ran-kpis/`, `frontend/components/tossi/ran/` |
| Calls to the TOSSI RAN backend | `frontend/utils/ran/api.ts`; its address is `TOSSI_RAN_URL` (`frontend/next.config.js`) |
| Backend API and proxies | `backend/backend/webui_service/` (core, agents, deploy, RAN and SMO proxies). The SMO deploy agent's is `smo_proxy.go`: `/api/smo` to `TOSSI_SMO_URL`, with `TOSSI_SMO_TOKEN` added there |
| SMO deploy agent | TOSSI-ANAF `agents/smo/smo-agent/` (Python; see its README): installs and watches the O-RAN SC SMO. The TOSSI SMO pages are `frontend/app/(nms)/smo/` and `frontend/components/tossi/smo/` |
| SMO ops agent | TOSSI-ANAF `agents/smo/smo-ops-agent/` (Python, with an LLM for unknown problems; its README): watches the SMO after it is deployed and fixes it, staying out of the deploy agent's way. The NMS side: `backend/backend/webui_service/smo_ops_proxy.go` (`/api/smo-ops` to `TOSSI_SMO_OPS_URL`, with `TOSSI_SMO_OPS_TOKEN` added there; reads for any signed-in user, changes for admins) and the page `frontend/app/(nms)/smo/ops/` (`components/tossi/smo/SmoOps.tsx`) |
| Near-RT RIC deploy agent | TOSSI-ANAF `agents/ric/ric-agent/` (Python; see its README): installs and watches the O-RAN SC Near-RT RIC (ric-dep, M release) on this server or any server the TOSSI agents reach, and never on a server that runs the RAN. The NMS side: `backend/backend/webui_service/ric_proxy.go` (`/api/ric` to `TOSSI_RIC_URL`, with `TOSSI_RIC_TOKEN` added there; reads for any signed-in user, changes for admins) and the pages: the **Tossi NRT RIC** tab of the Deploy page (next to **Tossi SMO**, which shows the SMO's deploy page), and `frontend/app/(nms)/ric/` (Overview, Deploy, Components; `components/tossi/ric/`, `utils/ric/`). Dev: `npm run dev:mock` answers from a sample agent (`mock/ric.mjs`); `TOSSI_RIC_AGENT_URL` + `TOSSI_RIC_AGENT_TOKEN_FILE` talk to a real one |
| O1 integration agent | TOSSI-ANAF `agents/smo/o1-agent/` (Python; see its README): runs on the SMO server and connects each RAN to the SMO over O1: one pod per RAN (NETCONF server and O1 adapter) on the RAN's own cluster, the RAN mounted in SDNC, and a check of the data path from the gNB to the PM consumer. The NMS side: `backend/backend/webui_service/o1_proxy.go` (`/api/o1` to `TOSSI_O1_URL`, with `TOSSI_O1_TOKEN` added there; reads for any signed-in user, everything that changes a RAN or carries a kubeconfig, the support bundle and the deep verify for admins) and the group **TOSSI O1** in the sidebar: `frontend/app/(nms)/o1/` (Overview, Setup; `components/tossi/o1/`, `utils/o1/`). Dev: `npm run dev:mock` answers from a sample agent (`mock/o1.mjs`); `TOSSI_O1_AGENT_URL` + `TOSSI_O1_AGENT_TOKEN_FILE` talk to a real one |
| Agent control | `agent-control/` (Python, standard library only; its README): starts, stops and restarts the TOSSI agents (systemd units) on the server, over HTTP with a bearer token. The NMS side: `backend/backend/webui_service/services_proxy.go` (`/api/services` to `TOSSI_AGENT_CONTROL_URL`, with `TOSSI_AGENT_CONTROL_TOKEN` added there; reads for any signed-in user, changes for admins). Run it as the `tossi-agent-control` unit (`agent-control/tossi-agent-control.service`) on the server that runs the agents. An NMS in a pod reaches it at `http://<node-ip>:8096`: set `TOSSI_AGENT_CONTROL_ADDR=0.0.0.0:8096` there, and give the pod the URL and the token as a Secret. Dev: `TOSSI_AGENT_CONTROL_URL` + `TOSSI_AGENT_CONTROL_TOKEN_FILE` for `npm run dev:mock` (without them it answers 503) |
| Cluster pass-through | `backend/backend/webui_service/cluster_proxy.go`: `/api/cluster` to the Kubernetes API, read only, an exact list of paths. Dev: `mock/cluster.mjs`. Read rights: `examples/kubernetes/nms-cluster-reader.yaml` |
| Backend config example | `examples/config/webuicfg.yaml` |

## Work on the UI with sample data (no core, no backend)

You need Node 22.

```bash
cd frontend
npm ci              # installs exactly the versions in package-lock.json
npm run dev:mock    # the UI on http://localhost:3005 with recorded sample data; any username/password signs in
```

Pages reload as you save. Run `npm run lint` and `npm test` before you commit.

## Build the image

You need Docker, and internet access for the Node, Go and Alpine base images.

```bash
docker build -t <registry>/nms:<version> .
```

- **What it does:** Node 22 builds the UI, then Go 1.24 builds `webconsole` with the UI embedded (`-tags ui`), then
  Alpine 3.22 holds that one binary.
- **Time:** about 5 to 10 minutes.
- **Tag:** give every build a new tag, e.g. `1.8.5-20261102-r9`. Never reuse a tag: a node that already has the old
  image keeps running it.

## Run it

**On its own:** it listens on port 5000 and needs the MongoDB named in its config.

```bash
docker run -p 5000:5000 -v $PWD/examples/config/webuicfg.yaml:/config/webuicfg.yaml <registry>/nms:<version>
```

**As the web UI of TossiCore:**

1. Set the image in `tossi-deploy/release.yaml`: `webui: <registry>/nms:<version>`. Push the image to that
   registry, or save it into `tossi-deploy/bundle/` with `docker save -o bundle/nms-<version>.tar <image>`.
2. Run `./tossi install`. The deploy agent rolls it out as the core's `webui`.

## Live platform data

The pages read the cluster through `/api/cluster`: pods, services and deployments as tables only, nodes, warning events, the
the five fixed Prometheus usage queries and the component APIs listed in `cluster_proxy.go`. Never secrets, configmaps or pod specs. Whatever credentials it finds,
the NMS itself stays read only (GET, an exact list of paths).

It finds the cluster by itself, first match wins, and looks again every minute:

1. `TOSSI_KUBE_URL` with `TOSSI_KUBE_TOKEN_FILE` and `TOSSI_KUBE_CA_FILE`, to override everything.
2. In the cluster: the pod's own ServiceAccount. Apply `examples/kubernetes/nms-cluster-reader.yaml` for its read
   rights; it makes the ServiceAccount `tossi-nms` in namespace `tossi`, which the installer sets as the NMS pod's
   `serviceAccountName` (or edit the binding's subject to the one in use).
3. A kubeconfig: the first readable of `TOSSI_KUBECONFIG`, `KUBECONFIG`, `~/.kube/config`, `/etc/kubernetes/admin.conf`
   (token or client certificate; exec plugins are not supported). So it also works wherever `kubectl` works for the
   NMS's user, dev included.

Without access the pages still work from the agents, and the Overview's Platform card says the NMS has no access to
the cluster.

## Committing your changes

```bash
git checkout -b ran-pages            # your own branch
git add -A && git commit -m "RAN: <what changed>"
git tag 1.8.5-<date>-rN              # when you build an image from it: tag = image version
```

The deployed version is tag `1.8.5-20261102-r8`. `git diff 1.8.5-20261102-r8` shows everything changed since.
