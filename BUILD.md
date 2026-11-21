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
| SMO deploy agent | `smo-agent/` (Python; see its README): installs and watches the O-RAN SC SMO. The TOSSI SMO pages are `frontend/app/(nms)/smo/` and `frontend/components/tossi/smo/` |
| SMO ops agent | `smo-ops-agent/` (Python, with an LLM for unknown problems; its README): watches the SMO after it is deployed and fixes it, staying out of the deploy agent's way. The NMS side: `backend/backend/webui_service/smo_ops_proxy.go` (`/api/smo-ops` to `TOSSI_SMO_OPS_URL`, with `TOSSI_SMO_OPS_TOKEN` added there; reads for any signed-in user, changes for admins) and the page `frontend/app/(nms)/smo/ops/` (`components/tossi/smo/SmoOps.tsx`) |
| Near-RT RIC deploy agent | `ric-agent/` (Python; see its README): installs and watches the O-RAN SC Near-RT RIC (ric-dep, M release) on this server or any server the TOSSI agents reach, and never on a server that runs the RAN. The NMS side: `backend/backend/webui_service/ric_proxy.go` (`/api/ric` to `TOSSI_RIC_URL`, with `TOSSI_RIC_TOKEN` added there; reads for any signed-in user, changes for admins) and the pages: the **Tossi NRT RIC** tab of the Deploy page (next to **Tossi SMO**, which shows the SMO's deploy page), and `frontend/app/(nms)/ric/` (Overview, Deploy, Components; `components/tossi/ric/`, `utils/ric/`). Dev: `npm run dev:mock` answers from a sample agent (`mock/ric.mjs`); `TOSSI_RIC_AGENT_URL` + `TOSSI_RIC_AGENT_TOKEN_FILE` talk to a real one |
| O1 integration agent | `o1-agent/` (Python; see its README): runs on the SMO server and connects each RAN to the SMO over O1: one pod per RAN (NETCONF server and O1 adapter) on the RAN's own cluster, the RAN mounted in SDNC, and a check of the data path from the gNB to the PM consumer. The NMS side: `backend/backend/webui_service/o1_proxy.go` (`/api/o1` to `TOSSI_O1_URL`, with `TOSSI_O1_TOKEN` added there; reads for any signed-in user, everything that changes a RAN or carries a kubeconfig, the support bundle and the deep verify for admins) and the group **TOSSI O1** in the sidebar: `frontend/app/(nms)/o1/` (Overview, Setup; `components/tossi/o1/`, `utils/o1/`). Dev: `npm run dev:mock` answers from a sample agent (`mock/o1.mjs`); `TOSSI_O1_AGENT_URL` + `TOSSI_O1_AGENT_TOKEN_FILE` talk to a real one |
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

## Committing your changes

```bash
git checkout -b ran-pages            # your own branch
git add -A && git commit -m "RAN: <what changed>"
git tag 1.8.5-<date>-rN              # when you build an image from it: tag = image version
```

The deployed version is tag `1.8.5-20261102-r8`. `git diff 1.8.5-20261102-r8` shows everything changed since.
