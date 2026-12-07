<!-- SPDX-FileCopyrightText: 2026 TOSSI Foundation -->
<!-- SPDX-License-Identifier: Apache-2.0 -->

<p align="center">
  <img src="docs/images/tossi_logo.webp" width="96" alt="TOSSI logo">
</p>

<h1 align="center">TOSSI NMS</h1>

<p align="center">
  The network management system of TOSSI: the configuration store of TOSSI Core and the operator's web console.
</p>

<p align="center">
  <a href="https://tossi.org/docs/"><b>Documentation</b></a>
  &nbsp;·&nbsp;
  <a href="#getting-started">Getting started</a>
  &nbsp;·&nbsp;
  <a href="#build-from-source">Build from source</a>
</p>

## Overview

TOSSI NMS has two roles:

- **Configuration store of TOSSI Core.** The core network functions read their configuration (PLMN, slices, access
  and mobility, session management, policy, QoS) from the NMS over its nfconfig API. Subscribers (IMSI, K, OPc, SQN),
  slices, device groups and the gNB and UPF inventory are kept in MongoDB.
- **Operator console.** A web UI for the core, the RAN, the SMO and Near-RT RIC, the Tossi ANAF agents and ISAC
  sensing. For most of these pages the NMS backend forwards the request to the agent or service that owns the data.

It is one image: the web UI (Next.js, `frontend/`) is built into static files and embedded in the Go backend
(`backend/`, the `webconsole` binary).

TOSSI NMS is based on the Canonical SD-Core NMS (UI) and the Aether SD-Core webconsole (Open Networking Foundation,
backend), which is derived from free5GC.

## Features

| Area | Description |
|---|---|
| Core configuration | Network slices (PLMN, SST/SD, TAC, gNBs, UPF), device groups (UE IP pool, DNN, QoS, IMSIs), gNB and UPF inventory |
| Subscribers | Add, edit and remove SIMs (IMSI, K, OPc, SQN), with IMSI, OPc and SQN generation in the UI |
| Users | Sign-in with JWT; user accounts with user and admin roles. Changing actions need the admin role |
| Deploy | Deploy and remove TOSSI Core (with NEF, SenF, MCX, IMS) through the core's Deployment Agent |
| MCX | Start MCX, manage MCX users, show the site setup code as a QR code and as text |
| RAN, SMO, RIC, O1 | Pages for the RAN, the O-RAN SC SMO, the Near-RT RIC and xApps, and O1 integration, each through its TOSSI-ANAF agent |
| Agents | Overview of the agents, incidents, intents, changes and learned fixes, through the master agent (MDO) |
| Platform | Read-only view of the Kubernetes cluster: pods, services, deployments, nodes and warning events |
| ISAC | ISAC sensing pages backed by the ISAC simulation service in `isac-sim/` |

## How it works

Every call in the NMS is REST (HTTP and JSON). A page calls a relative URL with the sign-in token. The backend (Go,
Gin) checks the token, then either answers from its own configuration API and MongoDB, or forwards the request to
the right service and adds that service's token. The browser never sees service tokens. Each proxy lets through
only the paths listed in its Go file (`backend/backend/webui_service/<area>_proxy.go`).

| Port | Use |
|---|---|
| 5000 | Web UI and API |
| 5001 | nfconfig API, read by the core network functions |

| Browser calls | Goes to | Address set by |
|---|---|---|
| `/login`, `/status`, `/config/v1/*`, `/api/subscriber/*` | NMS backend and MongoDB | |
| `/api/agents/*` | master agent (MDO) | `TOSSI_AGENTS_URL` |
| `/api/deploy/*` | core Deployment Agent | `TOSSI_DEPLOY_URL` |
| `/api/ran/*` | RAN deploy agent, RAN layer agents, ISAC service, RAN live backend | `TOSSI_RAN_*_URL`, `TOSSI_ISAC_SIM_URL` |
| `/api/smo/*`, `/api/smo-ops/*` | SMO deploy and ops agents | `TOSSI_SMO_URL`, `TOSSI_SMO_OPS_URL` |
| `/api/ric/*` | Near-RT RIC agent | `TOSSI_RIC_URL` |
| `/api/o1/*` | O1 agent | `TOSSI_O1_URL` |
| `/api/services/*` | agent control (`agent-control/`) | `TOSSI_AGENT_CONTROL_URL` |
| `/api/cluster/*` | Kubernetes API, read only | found automatically, or `TOSSI_KUBE_URL` |

Each address has a matching `..._TOKEN` variable. When an address is not set, the NMS answers 503 with a message that
names what is missing. The full list of calls is in [docs/nms-architecture.md](docs/nms-architecture.md).

## Getting started

### Work on the UI with sample data

No core or backend is needed. You need Node 22.

```bash
cd frontend
npm ci
npm run dev:mock    # the UI on http://localhost:3005 with sample data; any username and password signs in
```

Run `npm run lint` and `npm test` before you commit.

### Run the NMS

The NMS needs MongoDB running as a replica set. An example configuration is in
[examples/config/webuicfg.yaml](examples/config/webuicfg.yaml).

```bash
docker run -p 5000:5000 -v $PWD/examples/config/webuicfg.yaml:/config/webuicfg.yaml <registry>/nms:<version>
```

In a TOSSI Core deployment the NMS runs as the core's `webui`; set its image in the TOSSI-DEPLOY `release.yaml`.
To give the Platform pages read access to the cluster, apply
[examples/kubernetes/nms-cluster-reader.yaml](examples/kubernetes/nms-cluster-reader.yaml).

### Agent control

`agent-control/` is a small Python service (standard library only) that starts, stops and restarts the TOSSI agents'
systemd units for the NMS. It listens on `127.0.0.1:8096` by default and needs a bearer token. See
[agent-control/README.md](agent-control/README.md).

### ISAC simulation service

`isac-sim/` is the ISAC simulation service (FastAPI) that the ISAC pages call. It runs on a GPU host with a Sionna
environment: `isac-sim/run.sh` serves it on port 8110 by default. `isac-sim/sionna-map/` is a 3D map module that
turns an area into a Sionna RT scene manifest.

## Build from source

### Image

You need Docker, and internet access for the Node, Go and Alpine base images.

```bash
docker build -t <registry>/nms:<version> .
```

Node 22 builds the UI, Go builds `webconsole` with the UI embedded (`-tags ui`), and an Alpine image holds that one
binary. The backend depends on tossi-libs (`replace => ../tossi-libs` in `backend/go.mod`), so copy tossi-libs into
`tossi-libs/` at the root before the build. Give every build a new tag.

### Binary and rock

```bash
make webconsole     # artifacts/webconsole, with the UI embedded
make rock           # artifacts/tossi-nms.rock
./artifacts/webconsole -cfg examples/config/webuicfg.yaml
```

`make deploy` sets up a test VM in LXD with MongoDB and the rock. More detail is in [BUILD.md](BUILD.md).

## Project layout

```text
frontend/        web UI (Next.js, React); app/(nms)/ has one folder per page
backend/         configuration service and API (Go, Gin): webconsole
agent-control/   service that starts and stops the TOSSI agents for the NMS
isac-sim/        ISAC simulation service and the sionna-map module
examples/        example configuration and Kubernetes read rights
docs/            architecture and API calls
tools/           helper scripts
Dockerfile       the NMS image
rockcraft.yaml   the NMS rock
```

## License

Licensed under the Apache License, Version 2.0 (see [LICENSE](LICENSE)). This repository contains code and data from
the projects listed in References; their copyright notices are kept in the source files, in [REUSE.toml](REUSE.toml)
and in [NOTICE](NOTICE). The Nunito font is under the SIL Open Font License 1.1 and the Munich test scene under the
Open Database License 1.0 (see [LICENSES/](LICENSES/)). The built web UI includes vanilla-framework (LGPL-3.0); its
licence text and source location must ship with any image that contains the UI.

TOSSI Core is not affiliated with or endorsed by the Linux Foundation, the Open Networking Foundation, the Aether
project, Intel, Canonical, free5GC or Edgecom.

## References

| Project | Use in this repository | Licence |
|---|---|---|
| [Canonical SD-Core NMS](https://github.com/canonical/sdcore-nms) | Upstream of the web UI, `Makefile` and `rockcraft.yaml` | Apache-2.0 |
| [Aether SD-Core webconsole](https://github.com/omec-project/webconsole) | Upstream of the backend | Apache-2.0 |
| [free5GC](https://www.free5gc.org/) | Initial developer of the webconsole | Apache-2.0 |
| [tossi-libs](https://github.com/TOSSI-Foundation/tossi-libs) | Shared Go library (OpenAPI models, logging) | Apache-2.0 |
| [TOSSI-ANAF](https://github.com/TOSSI-Foundation/TOSSI-ANAF) | Agents behind the Agents, Deploy, SMO, RIC and O1 pages | Apache-2.0 |
| ISAC_node_nrUE (coRAN LABS) | `isac-sim/isac-tools/`: link budget and range-Doppler tools | Apache-2.0 |
| [Nunito](https://github.com/googlefonts/nunito) | Web font in `frontend/public/fonts/` | OFL-1.1 |
| Overture Maps, OpenStreetMap | Building data in the Munich test scene | ODbL-1.0 |
| [vanilla-framework](https://github.com/canonical/vanilla-framework) | CSS framework in the built UI | LGPL-3.0 |
| [Gin](https://github.com/gin-gonic/gin) | HTTP server of the backend | MIT |
| [MongoDB Go driver](https://go.mongodb.org/mongo-driver) | Database client | Apache-2.0 |
| [golang-jwt](https://github.com/golang-jwt/jwt) | Sign-in tokens | MIT |
| [Prometheus Go client](https://github.com/prometheus/client_golang) | Metrics | Apache-2.0 |
| [swag](https://github.com/swaggo/swag) | API documentation | MIT |
| [zap](https://go.uber.org/zap) | Logging | MIT |
| Next.js, React | Web UI framework | MIT |
| MUI, TanStack Query | UI components, data fetching | MIT |
| three.js | 3D views | MIT |
| 3GPP TSG RAN WG1 R1-2506616, R1-2509126 | Source of the ISAC calibration results in `isac-sim/sionna-map/scene_builder/calibration/` | Specification |
| 3GPP TR 38.901 | Study on channel model for frequencies from 0.5 to 100 GHz (ISAC calibration) | Specification |
| 3GPP TS 35.206 | Milenage algorithm set (OPc generation) | Specification |
