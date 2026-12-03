# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0

"""kinematics.py - how a sensing target moves: along a waypoint route, and how its body is oriented.

Pure numpy (no Sionna), so it is tested in any environment (tests/test_sensing_kinematics.py).

Conventions, as Sionna's (sionna.rt, orientation (alpha, beta, gamma) = yaw about z, pitch about y,
roll about x, applied z-y-x; the target's nose is its local +x, its left side +y, its top +z):
  - yaw: counter-clockwise from east (+x). A compass heading h (clockwise from north) is yaw 90 - h.
  - pitch: positive turns the nose DOWN (rotating +x towards -z), so a climb is a negative pitch.
  - roll: positive raises the left side (+y towards +z), i.e. banks right - a right turn's bank.
tests/test_sensing_physics.py checks these against Sionna's own rotation.
"""
import math

import numpy as np

G0 = 9.80665                       # standard gravity, m/s^2


def route_xy(xy, agl, speed, t, loop=False):
    """Where a target is after t seconds on a waypoint route, at a constant ground speed.

    xy: [n, 2] waypoints (ENU m), agl: [n] heights above the ground there (m), interpolated along
    each leg. loop: after the last waypoint, back to the first and round again; otherwise the target
    stops at the last waypoint. Returns (xy [2], agl, unit tangent [2] of the leg it is on,
    {"leg": index, "finished": bool, "distance_m": along the route})."""
    p = np.asarray(xy, float)
    h = np.asarray(agl, float)
    if p.ndim != 2 or p.shape[1] != 2 or len(p) < 2 or len(h) != len(p):
        raise ValueError("a route needs at least two waypoints, each with a height")
    if loop:
        p = np.vstack([p, p[:1]])
        h = np.r_[h, h[:1]]
    seg = np.diff(p, axis=0)
    seglen = np.linalg.norm(seg, axis=1)
    if np.any(seglen < 1e-9):
        raise ValueError("two consecutive waypoints are at the same place")
    cum = np.r_[0.0, np.cumsum(seglen)]
    total = cum[-1]
    s = max(0.0, float(speed)) * max(0.0, float(t))
    finished = False
    if loop:
        s = s % total
    elif s >= total:
        s, finished = total, True
    i = int(min(np.searchsorted(cum, s, side="right") - 1, len(seglen) - 1))
    f = (s - cum[i]) / seglen[i]
    return (p[i] + f * seg[i], float(h[i] + f * (h[i + 1] - h[i])), seg[i] / seglen[i],
            {"leg": i % (len(xy) if loop else len(seglen)), "finished": finished, "distance_m": float(s)})


def polyline_pingpong(xy, s0, v, t):
    """A mover going along a road (polyline xy [n, 2], ENU m) from arc length s0 at signed speed v
    (m/s; negative goes towards the start), turning back at either end. Returns (xy [2], unit
    tangent [2] in the direction of motion, arc length now)."""
    p = np.asarray(xy, float)
    seg = np.diff(p, axis=0)
    seglen = np.linalg.norm(seg, axis=1)
    keep = seglen > 1e-9
    if not keep.any():
        raise ValueError("a road needs two distinct points")
    p = np.vstack([p[:1], p[1:][keep]])
    seg, seglen = seg[keep], seglen[keep]
    cum = np.r_[0.0, np.cumsum(seglen)]
    total = cum[-1]
    u = (float(s0) + float(v) * float(t)) % (2 * total)
    forward = u <= total
    s = u if forward else 2 * total - u
    i = int(min(np.searchsorted(cum, s, side="right") - 1, len(seglen) - 1))
    f = (s - cum[i]) / seglen[i]
    tan = seg[i] / seglen[i]
    going = 1.0 if (v >= 0) == forward else -1.0
    return p[i] + f * seg[i], tan * going, float(s)


def attitude(vel, turn_rate_rad=0.0, bank=False, yaw_if_still=None):
    """Sionna orientation [yaw, pitch, roll] (rad) of a body moving with velocity vel (ENU m/s).

    The nose points along the motion: yaw from the horizontal velocity, pitch from the climb. With
    bank, a turning body rolls into the turn as in a coordinated turn: tan(roll) = v w / g, w the
    turn rate (positive clockwise seen from above, i.e. a right turn, which banks right). A body that
    is not moving keeps yaw_if_still (its last heading) level."""
    v = np.asarray(vel, float)
    vh = math.hypot(v[0], v[1])
    if vh < 1e-9 and abs(v[2]) < 1e-9:
        return [float(yaw_if_still or 0.0), 0.0, 0.0]
    yaw = math.atan2(v[1], v[0]) if vh >= 1e-9 else float(yaw_if_still or 0.0)
    pitch = -math.atan2(v[2], vh)
    roll = math.atan(vh * float(turn_rate_rad) / G0) if bank else 0.0
    return [yaw, pitch, roll]


def attitude_many(vel, yaw_if_still):
    """attitude() for many bodies at once, without bank: vel [n, 3] (ENU m/s), yaw_if_still [n] ->
    [n, 3] Sionna (yaw, pitch, roll). The same formulas, for the coverage map's grid of cells."""
    v = np.asarray(vel, float)
    vh = np.hypot(v[:, 0], v[:, 1])
    still = (vh < 1e-9) & (np.abs(v[:, 2]) < 1e-9)
    yaw = np.where(vh >= 1e-9, np.arctan2(v[:, 1], v[:, 0]), np.asarray(yaw_if_still, float))
    pitch = np.where(still, 0.0, -np.arctan2(v[:, 2], vh))
    return np.column_stack([yaw, pitch, np.zeros(len(v))])


def heading_deg(yaw):
    """Compass heading (clockwise from north) of a Sionna yaw."""
    return (90.0 - math.degrees(yaw)) % 360.0
