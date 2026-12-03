# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0

"""Who may call: the TOSSI NMS, with the service token it adds server side.

The browser never holds this token. The NMS (its dev gate, or the Go backend's RAN proxy) checks the NMS sign-in and
adds `Authorization: Bearer $TOSSI_ISAC_SIM_TOKEN` to every call it forwards; skyline's own login and sessions are gone.
Fails closed: with no token set, every guarded route answers 401 unless TOSSI_ISAC_SIM_OPEN=1 (a loopback test box).
The static map module (/sionna-map) and terrain tiles stay open, as in skyline: they carry no data of the platform's.
"""
from __future__ import annotations

import hmac
import os

from fastapi import Header, HTTPException

USER = "TOSSI NMS"


def _token() -> str:
    return os.environ.get("TOSSI_ISAC_SIM_TOKEN", "")


def _open_mode() -> bool:
    """Read at call time, not import time, so tests can flip it."""
    return os.environ.get("TOSSI_ISAC_SIM_OPEN", "").strip().lower() in ("1", "true", "yes")


def user_from_token(authorization: str | None) -> str | None:
    """USER when the caller holds the service token (`Bearer <token>` or the bare token), else None."""
    tok = _token()
    if not tok or not authorization:
        return None
    parts = authorization.split()
    given = parts[1] if len(parts) == 2 and parts[0].lower() == "bearer" else authorization
    return USER if hmac.compare_digest(given.encode(), tok.encode()) else None


def require_user(authorization: str | None = Header(default=None)) -> str:
    """FastAPI dependency: 401 unless the caller is the NMS (raises, so a route cannot forget the check)."""
    if _open_mode():
        return "open-mode"
    user = user_from_token(authorization)
    if not user:
        raise HTTPException(status_code=401, detail="the TOSSI ISAC simulation service answers the TOSSI NMS only")
    return user
