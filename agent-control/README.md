<!-- SPDX-FileCopyrightText: 2026 TOSSI Foundation -->
<!-- SPDX-License-Identifier: Apache-2.0 -->

# TOSSI agent control

A small HTTP service that starts, stops and restarts the TOSSI agents (systemd units) on the server, so the NMS can do it from its UI. It runs as root (it calls `systemctl`) and only touches the units on its list. Python 3.10, standard library only.

## API

Every call needs `Authorization: Bearer <token>`; otherwise `401 {"error":"not signed"}`.

- `GET /api/services` returns `{"services":[{"name","active","enabled","since"}]}` (`since` is epoch seconds or null).
- `POST /api/services/<name>/<start|stop|restart>` returns `{"ok":true,"service":{...}}`, or `500 {"ok":false,"error":"..."}`.

Any other path is `404`, any other method `405`.

## Environment

| Variable | Default |
|---|---|
| `TOSSI_AGENT_CONTROL_ADDR` | `127.0.0.1:8096` |
| `TOSSI_AGENT_CONTROL_TOKEN` | required, it refuses to start without it |
| `TOSSI_AGENT_CONTROL_UNITS` | `tossi-smo-deploy,tossi-ric-deploy,tossi-o1-agent,tossi-smo-ops` |

## Install

1. Copy `tossi-agent-control.service` to `/etc/systemd/system/` (fix `WorkingDirectory` to this folder).
2. Create `/etc/tossi/agent-control.env`, mode 600, with a random token: `TOSSI_AGENT_CONTROL_TOKEN=$(openssl rand -hex 32)`.
3. `systemctl enable --now tossi-agent-control`.

## NMS in a pod

Set `TOSSI_AGENT_CONTROL_ADDR=0.0.0.0:8096` (or the node IP) in the env file, and give the NMS `TOSSI_AGENT_CONTROL_URL=http://<node-ip>:8096` and `TOSSI_AGENT_CONTROL_TOKEN` (as a Secret). Keep port 8096 reachable from the cluster only.

## Test

`python3 -m unittest discover -s tests`
