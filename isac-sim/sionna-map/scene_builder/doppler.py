# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0

"""How fast the channel is changing, and whether the publisher is keeping up with it.

The route walk moves the receiver and re-traces, and until now nothing anywhere recorded that
the receiver was moving at all. Sionna will report a Doppler shift per path once the receiver
has a velocity, and that shift is the only thing in the whole pipeline that says how quickly the
channel it just published is going stale.

That matters here because the publisher re-traces on a fixed interval. If the channel decorrelates
faster than the interval, every update the DU receives describes a channel that no longer exists,
and nothing in the output would say so - the gains would look perfectly reasonable the whole way.

The spread is computed from the real per-path powers and shifts rather than from an isotropic
scattering model. Clarke's formula would give a coherence time from the maximum shift alone, but
it assumes energy arriving uniformly from every direction, which is exactly what a traced city
scene is not: here the power is in a handful of paths off specific walls. Since the solve hands
back both the shift and the power of every one of them, the weighted spread is available directly
and costs nothing.
"""
from __future__ import annotations

import math
from typing import Optional, Sequence

import numpy as np

#: Coherence time is a decorrelation scale, not a hard edge, so the constant relating it to the
#: spread depends on which correlation level is called "decorrelated". 1/(2*pi*sigma) is the
#: standard-deviation-to-time conversion and is what this reports; the exact factor matters less
#: than applying one consistently and saying which.
_COHERENCE_K = 1.0 / (2.0 * math.pi)


def rms_spread_hz(shifts, powers) -> Optional[float]:
    """Power-weighted RMS spread of the Doppler shifts, in hertz.

    The width of the Doppler distribution actually present, weighting each path by what it
    carries: a strong direct path and a negligible reflection with opposite shift do not make a
    wide spectrum, and taking max-minus-min would say they do.
    """
    f = np.asarray(shifts, dtype=float).ravel()
    p = np.asarray(powers, dtype=float).ravel()
    if f.size == 0 or f.size != p.size:
        return None
    ok = np.isfinite(f) & np.isfinite(p) & (p > 0)
    if not ok.any():
        return None
    f, p = f[ok], p[ok]
    total = p.sum()
    if total <= 0:
        return None
    mean = float((p * f).sum() / total)
    var = float((p * (f - mean) ** 2).sum() / total)
    return math.sqrt(max(var, 0.0))


def mean_shift_hz(shifts, powers) -> Optional[float]:
    """Power-weighted mean shift: the common frequency offset the receiver has to track.

    Distinct from the spread, and the distinction is the whole point. When every path shifts by
    the same amount the channel is offset, not smeared - a receiver's frequency tracking removes
    it and the channel does not decorrelate at all. When they shift by different amounts no
    single correction fits them, and that is what the spread measures.
    """
    f = np.asarray(shifts, dtype=float).ravel()
    p = np.asarray(powers, dtype=float).ravel()
    if f.size == 0 or f.size != p.size:
        return None
    ok = np.isfinite(f) & np.isfinite(p) & (p > 0)
    if not ok.any():
        return None
    f, p = f[ok], p[ok]
    total = p.sum()
    if total <= 0:
        return None
    return float((p * f).sum() / total)


def max_shift_hz(shifts) -> Optional[float]:
    """The largest shift in magnitude, which bounds the frequency offset a receiver must track."""
    f = np.asarray(shifts, dtype=float).ravel()
    f = f[np.isfinite(f)]
    return None if f.size == 0 else float(np.abs(f).max())


def theoretical_max_hz(speed_mps: float, carrier_hz: float) -> float:
    """v*f/c: the shift a path arriving straight ahead would carry.

    No path can exceed it, so it is the sanity check on a measured figure rather than a
    prediction of one.
    """
    return abs(float(speed_mps)) * float(carrier_hz) / 299792458.0


def coherence_time_s(spread_hz: Optional[float]) -> Optional[float]:
    """How long the channel stays roughly itself, from the spread.

    A perfectly static channel has no spread and never decorrelates, which is reported as None
    rather than as an infinite time - "does not apply" and "very large" read differently in a log.
    """
    if spread_hz is None or spread_hz <= 0:
        return None
    return _COHERENCE_K / float(spread_hz)


def staleness(coherence_s: Optional[float], interval_s: float) -> Optional[float]:
    """How many coherence times pass between one published update and the next.

    Below 1 the DU is being shown a channel that still resembles the one it is using. Above 1 it
    is being shown one that has already changed, and the excess says by how much.
    """
    if coherence_s is None or coherence_s <= 0 or interval_s <= 0:
        return None
    return float(interval_s) / float(coherence_s)


def velocity_from_step(here: Sequence[float], nxt: Sequence[float],
                       interval_s: float) -> list[float]:
    """The velocity implied by the walk, as an ENU vector in metres per second.

    Derived from the step the route actually takes and the interval it is actually taken on,
    rather than from a speed anybody typed in: the walk spaces its positions evenly by distance,
    so this is the speed the receiver genuinely moves at between traces.
    """
    a = np.asarray(here, dtype=float).ravel()[:3]
    b = np.asarray(nxt, dtype=float).ravel()[:3]
    if a.size < 3 or b.size < 3 or not (interval_s > 0):
        return [0.0, 0.0, 0.0]
    return [float(v) for v in (b - a) / float(interval_s)]


def summarise(shifts, powers, *, speed_mps: float, carrier_hz: float,
              interval_s: float) -> dict:
    """Everything the motion says about how fast this channel is changing.

    `keeping_up` is the one to read: it is False when the publisher's interval is longer than
    the channel's own coherence time, which means the DU is being fed a channel that has already
    changed by the time it arrives.
    """
    moving = abs(float(speed_mps)) > 0.0
    spread = rms_spread_hz(shifts, powers)
    coh = coherence_time_s(spread)
    stale = staleness(coh, interval_s)
    mean = mean_shift_hz(shifts, powers)
    return {
        "speed_mps": round(float(speed_mps), 3),
        # The common offset, which a receiver corrects, as against the spread below, which it
        # cannot. Reporting only one of them hides whichever is the larger problem that run.
        "mean_shift_hz": None if mean is None else round(mean, 2),
        "max_shift_hz": (lambda m: None if m is None else round(m, 2))(max_shift_hz(shifts)),
        "theoretical_max_hz": round(theoretical_max_hz(speed_mps, carrier_hz), 2),
        "rms_spread_hz": None if spread is None else round(spread, 2),
        "coherence_time_s": None if coh is None else coh,
        "update_interval_s": float(interval_s),
        "updates_per_coherence_time": (None if stale is None or stale <= 0
                                       else round(1.0 / stale, 3)),
        "staleness": None if stale is None else round(stale, 2),
        # None only when nothing is moving: there is then nothing to keep up with, and False
        # would read as a fault. A moving receiver whose paths all shift by the same amount has
        # no spread and so no coherence time either, but it is not going stale - that is a
        # frequency offset, which a receiver corrects. Reporting it as "no verdict" would
        # suppress the note and hide the offset, which is the whole reason the offset is
        # reported separately.
        "keeping_up": (None if not moving
                       else (True if stale is None else bool(stale <= 1.0))),
    }
