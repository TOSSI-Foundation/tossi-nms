#!/usr/bin/env bash
# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0
# TOSSI ISAC simulation service (skyline's backend, ported): run it on a GPU host that has the Sionna env.
#   ./run.sh            serve on ${HOST:-0.0.0.0}:${PORT:-8110}
# State, venv and token: ${TOSSI_ISAC_SIM_STATE:-~/.local/state/tossi-isac-sim}; the NMS needs the same token
# (TOSSI_ISAC_SIM_TOKEN) and the address (TOSSI_ISAC_SIM_URL). The Sionna, PHY and realsite Pythons default to
# ~/sionna-rt-env, ~/isac_research/phyenv and ~/realsite/env (SKYLINE_SIONNA_PYTHON, SKYLINE_PHY_PYTHON,
# SKYLINE_REALSITE_PYTHON); O-DU configs come from SKYLINE_DU_CONFIG_DIRS (an OCUDU-RAN configs/ directory).
set -euo pipefail
cd "$(dirname "$0")"
STATE=${TOSSI_ISAC_SIM_STATE:-$HOME/.local/state/tossi-isac-sim}
mkdir -p "$STATE" && chmod 700 "$STATE"
[ -s "$STATE/token" ] || (umask 077 && openssl rand -hex 32 > "$STATE/token")
export TOSSI_ISAC_SIM_TOKEN=${TOSSI_ISAC_SIM_TOKEN:-$(cat "$STATE/token")}
# settings kept beside it (mode 600): e.g. ran-deploy.env, the RAN deploy agent for Live Simulation
# (TOSSI_RAN_DEPLOY_URL, TOSSI_RAN_DEPLOY_TOKEN), TOSSI_ISAC_SIM_HOST (the address the pods reach this host at)
for f in "$STATE"/*.env; do [ -f "$f" ] && { set -a; . "$f"; set +a; }; done
export SKYLINE_WORK_DIR=${SKYLINE_WORK_DIR:-$STATE/work}
[ -x "$STATE/venv/bin/uvicorn" ] || { python3 -m venv "$STATE/venv" && "$STATE/venv/bin/pip" install -q -r requirements.txt; }
# one worker: jobs and the GPU queue live in this process
exec "$STATE/venv/bin/uvicorn" app.main:app --host "${HOST:-0.0.0.0}" --port "${PORT:-8110}" --workers 1
