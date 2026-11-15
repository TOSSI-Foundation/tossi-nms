# TOSSI RAN layer agents

The agentic layer of TOSSI RAN:
- the per-layer agents (PHY, MAC, RLC, PDCP, RRC, slice, RU), the healer and the supervisor;
- the access-check gateway and its hash-chained ledger;
- the assurance check, which rolls back a change that makes things worse;
- an MCP server at `/mcp`.

It watches the gNB/CU/DU pods that the TOSSI RAN charts deploy. It finds them with the label
`app.kubernetes.io/name in (gnb,tossi-ran,du,tossi-ran-du)`, reads each pod's ConfigMap and subscribes to its
remote-control metrics. Nothing runs on the host. A restart deletes the pod. A config change patches the pod's ConfigMap
and then restarts the pod. A `helm upgrade` of that release puts the chart's config back.

It is part of the TOSSI NMS. `npm run dev:live` (frontend/live/dev.mjs) starts it together with the dashboard and
forwards `/api/agents...` to it, with this service's token. The NMS shows it on Agents › RAN agents.

    ./run.sh          # by hand: 127.0.0.1:8100; state, token and venv in ~/.local/state/tossi-ran-agents
    ./run.sh test
 LLM connections are added on that page; there is no built-in provider.

The code came from the earlier in-tree NMS (`OCUDU-RAN/nms`, removed 2026-11-02); the design notes are in
`~/tossi-ran-nms-handoff.md` §4.
