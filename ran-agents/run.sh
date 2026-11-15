#!/usr/bin/env bash
# TOSSI RAN layer agents: ./run.sh [test]
#   TOSSI_AGENTS_STATE  state (ledger, grants, LLM connections, token, venv)   default ~/.local/state/tossi-ran-agents
#   TOSSI_AGENTS_PORT   port on 127.0.0.1 (the NMS gate reaches it there)       default 8100
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
export TOSSI_AGENTS_STATE=${TOSSI_AGENTS_STATE:-$HOME/.local/state/tossi-ran-agents}
mkdir -p "$TOSSI_AGENTS_STATE" && chmod 700 "$TOSSI_AGENTS_STATE"
venv=$TOSSI_AGENTS_STATE/venv
if [[ ! -x $venv/bin/python ]] || ! cmp -s "$here/requirements.txt" "$venv/requirements.txt"; then
  python3 -m venv "$venv" && "$venv/bin/pip" install -q -r "$here/requirements.txt" && cp "$here/requirements.txt" "$venv/"
fi
cd "$here"
if [[ ${1:-} == test ]]; then exec "$venv/bin/python" -m unittest discover -s tests -t .; fi
tok=$TOSSI_AGENTS_STATE/token
[[ -s $tok ]] || (umask 077 && "$venv/bin/python" -c 'import secrets; print(secrets.token_urlsafe(32))' > "$tok")
export TOSSI_AGENTS_TOKEN=$(cat "$tok")
exec "$venv/bin/python" -m uvicorn app.main:app --host 127.0.0.1 --port "${TOSSI_AGENTS_PORT:-8100}"
