"""Log search for the agents: the app log of a deployed gNB/CU/DU pod, filtered by layer, level, UE and text."""

import re
import time

from . import ran

ENTRY = re.compile(r"^(\d{4}-\d\d-\d\dT[\d:.]+) \[([^\]]+)\] \[([A-Z])\] ?(.*)$")
ANSI = re.compile(r"\x1b\[[0-9;]*m")


def sources() -> list[dict]:
    """One source per RAN pod there is now. Only these can be read (no arbitrary pods or paths)."""
    return [{"id": f"{p.id}:app log", "label": f"{p.binary} {p.id} · app log", "proc": p.id}
            for p in ran.procs.items.values() if p.alive()]


def read_file(src: str, layers: set[str] | None, levels: set[str] | None, rnti: int | None, ue_index: int | None,
              q: str, lines: int, window_mb: int) -> dict:
    s = next((x for x in sources() if x["id"] == src), None)
    if s is None:
        raise ValueError("unknown log source")
    try:
        text = ANSI.sub("", ran.procs.items[s["proc"]].log(max(1, window_mb)))
    except RuntimeError as e:
        raise ValueError(str(e)) from e
    size = window = len(text)

    ue_pats = []
    if rnti is not None:
        ue_pats.append(re.compile(rf"rnti=(?:{rnti:#06x}|{rnti:#x}|{rnti})\b", re.I))
    if ue_index is not None:
        ue_pats.append(re.compile(rf"\bue(?:_index|_idx)?={ue_index}\b"))
    ql = q.lower().strip()

    entries, counts, cur = [], {}, None

    def keep(e):
        if layers and e["layer"] not in layers:
            return False
        if levels and e["level"] not in levels:
            return False
        if ue_pats and not any(p.search(e["text"]) for p in ue_pats):
            return False
        return not ql or ql in e["text"].lower()

    for line in text.splitlines():
        mt = ENTRY.match(line)
        if mt:
            if cur and keep(cur):
                entries.append(cur)
            layer = mt.group(2).strip()
            counts[layer] = counts.get(layer, 0) + 1
            cur = {"t": mt.group(1), "layer": layer, "level": mt.group(3), "text": mt.group(4)}
        elif cur is not None:
            cur["text"] += "\n" + line  # continuation of a multi-line entry (e.g. scheduler result tables)
        else:
            cur = {"t": "", "layer": "", "level": "", "text": line}
    if cur and keep(cur):
        entries.append(cur)
    return {"entries": entries[-lines:], "matched": len(entries), "layers": counts, "path": src,
            "size": size, "scanned": window, "read_at": time.time()}
