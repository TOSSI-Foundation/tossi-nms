"""O-RU M-plane: NETCONF 1.0 over SSH to the radio, the exchange ~/mplane-pm.sh does by hand."""

import os
import re
import select
import subprocess
import time
import xml.etree.ElementTree as ET

RU = os.environ.get("TOSSI_RU_MPLANE", "root@192.168.1.91")
CARRIER = os.environ.get("TOSSI_RU_CARRIER", "itri")
NC = "urn:ietf:params:xml:ns:netconf:base:1.0"
UP = "urn:o-ran:uplane-conf:1.0"
EOM = "]]>]]>"
HELLO = f'<hello xmlns="{NC}"><capabilities><capability>urn:ietf:params:netconf:base:1.0</capability></capabilities></hello>'
PM_WINDOW_S = 75  # the radio reports every ~30 s and the counters are cumulative: two reports give a rate
CACHE_S = 60


class MplaneError(Exception):
    pass


def tag(e) -> str:
    return e.tag.split("}")[-1]


def _session(rpcs: list[str], want: int, timeout: float) -> list[str]:
    """Send hello + rpcs; return the messages after the server's hello, stopping at `want` of them or the timeout."""
    p = subprocess.Popen(["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=6", "-o", "StrictHostKeyChecking=no",
                          "-o", "UserKnownHostsFile=/dev/null", "-p", "830", RU, "-s", "netconf"],
                         stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    try:
        p.stdin.write("".join(m + EOM for m in [HELLO, *rpcs]).encode())
        p.stdin.flush()
        buf, end = "", time.time() + timeout
        while buf.count(EOM) < want + 1 and time.time() < end:
            if select.select([p.stdout], [], [], max(0, end - time.time()))[0]:
                data = os.read(p.stdout.fileno(), 65536)
                if not data:
                    break
                buf += data.decode(errors="replace")
    except OSError as e:
        raise MplaneError(f"cannot reach the RU at {RU}: {e}")
    finally:
        p.kill()
        p.wait()
    if EOM not in buf:
        raise MplaneError(f"no NETCONF session with the RU at {RU}")
    return [m[m.index("<"):] for m in buf.split(EOM)[1:] if "<" in m]


def _rpc(body: str, msg_id: int = 1) -> str:
    return f'<rpc message-id="{msg_id}" xmlns="{NC}">{body}</rpc>'


def _check(reply: str) -> ET.Element:
    try:
        root = ET.fromstring(reply)
    except ET.ParseError as e:
        raise MplaneError(f"unreadable reply from the RU: {e}")
    for e in root.iter():
        if tag(e) == "rpc-error":
            msg = next((x.text for x in e.iter() if tag(x) == "error-message"), None)
            raise MplaneError(f"the RU refused: {msg or ' '.join(''.join(e.itertext()).split())[:200]}")
    return root


def parse_carriers(reply: str) -> dict:
    out = {}
    for e in _check(reply).iter():
        if tag(e) in ("tx-array-carriers", "rx-array-carriers"):
            leaf = {tag(k): k.text for k in e if not len(k)}
            key, field = ("tx", "gain") if tag(e) == "tx-array-carriers" else ("rx", "gain-correction")
            out[key] = {"carrier": leaf.get("name"), "gain_db": float(leaf[field]) if leaf.get(field) else None, "state": leaf.get("state")}
    return out


def carriers() -> dict:
    get = f'<get><filter type="subtree"><user-plane-configuration xmlns="{UP}"/></filter></get>'
    return parse_carriers(_session([_rpc(get)], 1, 12)[0])


def set_gain(direction: str, gain_db: float) -> dict:
    """Write the carrier's TX gain or RX gain-correction to the running datastore, then read it back."""
    block, field = ("tx-array-carriers", "gain") if direction == "tx" else ("rx-array-carriers", "gain-correction")
    edit = (f'<edit-config><target><running/></target><test-option>test-then-set</test-option><config>'
            f'<user-plane-configuration xmlns="{UP}"><{block}><name>{CARRIER}</name><{field}>{gain_db:.1f}</{field}></{block}>'
            f'</user-plane-configuration></config></edit-config>')
    _check(_session([_rpc(edit)], 1, 20)[0])
    return carriers()


def window_counts(notification: str) -> dict[str, int]:
    """measurement-object -> count, from one PM notification."""
    out: dict[str, int] = {}
    for e in _check(notification).iter():
        if tag(e) == "rx-window-stats":
            obj = next((k.text for k in e if tag(k) == "measurement-object"), None)
            n = [int(k.text) for k in e.iter() if tag(k) == "count" and k.text]
            if obj and n:
                out[obj] = sum(n)
    return out


def window_rates(a: dict[str, int], b: dict[str, int]) -> dict:
    """Early / late share of each plane between two reports."""
    d = {k: b[k] - a[k] for k in b if k in a}
    out = {}
    for plane, suffix in (("user_plane", ""), ("control_plane", "_C")):
        on, early, late = (d.get(f"RX_{k}{suffix}", 0) for k in ("ON_TIME", "EARLY", "LATE"))
        n = on + early + late
        out[plane] = {"on_time": on, "early": early, "late": late,
                      "early_pct": round(100 * early / n, 1) if n else None, "late_pct": round(100 * late / n, 1) if n else None}
    return out


_state: dict = {"at": 0.0, "value": None}


def state() -> dict:
    """Carrier gains and fronthaul receive-window shares; takes up to PM_WINDOW_S the first time."""
    if time.time() - _state["at"] < CACHE_S:
        return _state["value"]
    sub = '<create-subscription xmlns="urn:ietf:params:xml:ns:netconf:notification:1.0"/>'
    first: dict[str, int] = {}
    last: dict[str, int] = {}
    for m in _session([_rpc(sub)], 10 ** 6, PM_WINDOW_S):  # one report spans several notifications: read for the whole window
        if "<notification" in m:
            c = window_counts(m)
            first, last = {**c, **first}, {**last, **c}
    v = {"carriers": carriers(), "receive_windows": window_rates(first, last) if last != first else None}
    _state.update(at=time.time(), value=v)
    return v
