# TOSSI NMS

Network Management System for TossiCore. It is the core's configuration service (the NFs pull their configuration from it) and its web console.

## Layout

| Path | What |
|---|---|
| `frontend/` | Web UI (Next.js, static export) |
| `backend/` | Configuration service and API (Go). Serves the UI when built with the `ui` tag |
| `rockcraft.yaml` | Builds the TOSSI NMS rock (frontend + backend in one image) |
| `examples/config/webuicfg.yaml` | Example configuration |

## Build

Binary with the UI embedded:

```shell
make webconsole
```

The binary is written to `artifacts/webconsole`.

Rock image:

```shell
make rock
```

The rock is written to `artifacts/tossi-nms.rock`.

Frontend only, for development (needs a running backend):

```shell
cd frontend
npm install
npm run dev
```

## Run

```shell
./artifacts/webconsole -cfg examples/config/webuicfg.yaml
```

The NMS needs MongoDB running as a replica set. `make deploy` sets up a test VM in LXD with MongoDB and the rock.

## Licence

Apache-2.0. Upstream copyright notices are kept in the source files (see `LICENSE` and `backend/LICENSES`).
