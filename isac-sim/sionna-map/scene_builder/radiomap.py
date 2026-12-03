# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0

"""Reading a radio map: what it says at a point, where the cells meet, and whether it was right.

coverage.py already solves one. What it does with the result is take the best server's path
gain, colour it viridis and write a PNG - so the map can be looked at and nothing else. Three
things are lost in that step and this module is about getting them back.

The other metrics. One solve produces path gain, received signal strength and SINR, and only
the first survives. RSS and SINR are the ones an operator acts on: path gain says how much the
geometry costs, RSS says what arrives after the transmitter's power and antenna, and SINR says
whether anything can be decoded through the interference from the other cells. They cost
nothing extra - the solver has already computed them.

Which transmitter serves where. `pg.max(axis=0)` throws away the argmax, and the argmax is the
cell plan: which transmitter owns each patch of ground, and therefore where the boundaries
between them fall. Those boundaries are where handovers happen, which connects a radio map to
the A3 work in handover.py rather than leaving it a picture.

Whether it was right. A radio map that cannot be checked against a measurement is an
illustration. This platform's whole claim is that the traced channel predicts a real modem -
r-squared 0.944 over 99 samples on the route - and the same question can be put to a map:
sample it at the positions a recorded run actually visited and compare against what the UE
reported there.

Pure NumPy, no Sionna, so it is testable without a scene and a GPU. The solve stays in
coverage.py where it belongs.

A measured warning about the numbers this reads. RadioMapSolver and PathSolver do not agree in
absolute terms on this scene. Sampled at the 123 positions of run 20260819-064141, the map
tracks the per-point trace closely in shape - slope 1.111, r-squared 0.947 - and sits about
15.7 dB below it throughout. Three things it is not: the antenna array (going from a 1x4 to a
1x1 array moved the gap by 6.0 dB, which is exactly 10log10(4), so the array is being applied
correctly), the cell area (a fourfold change moved it 1.7 dB, inside the noise of different
sample sets), and the sample count. Against free-space theory the per-point trace averages
+0.5 dB and the map -15.2 dB, so the map is the one adrift. That per-point average is itself a
cancellation - 19.5 dB below free space where buildings block at 192 m, 2.8 dB above at 1075 m
- but it is the trace, not the map, that has been checked against a real modem, at r-squared
0.944.

So: the map is sound for where, and not yet trustworthy for how much. Use it to compare cells,
find holes and place boundaries; do not read its dB as interchangeable with a traced gain or a
link budget until the offset is explained. offset_against() measures it for a given scene
rather than assuming this one generalises.

On sampling. Cells are found by nearest centre rather than by arithmetic on an origin and a
spacing, because a radio map can be given an orientation and then the grid is not axis-aligned
and index arithmetic quietly returns the wrong cell. Nearest-centre is O(cells) per query,
which for a 10^4-10^5 cell map and a run's worth of positions is nothing, and it is right for
any orientation. A point outside the map returns None rather than the nearest edge cell: off
the map is not the same as at the edge of it, and a comparison that silently substitutes one
for the other reports agreement it has not earned.
"""
from __future__ import annotations

import math
from typing import Optional, Sequence

import numpy as np

# Cells the solver never reached come back as zero power. In dB that is -inf, which is the
# honest value and also unplottable and un-averageable, so it is carried as NaN and every
# function here is explicit about ignoring it.
NO_COVERAGE = float("nan")

# How far outside its own centre a query may fall before it counts as off the map. Half a cell
# diagonal is the largest distance a point inside the grid can be from the nearest centre.
_EDGE_TOLERANCE = 1.0000001


def to_db(linear) -> np.ndarray:
    """Linear power to dB, with unreached cells as NaN rather than -inf.

    -inf is arithmetically correct and propagates through every mean, percentile and colour
    scale as -inf, so the choice is between carrying a value that poisons downstream maths and
    carrying one that has to be explicitly ignored. NaN is the one NumPy gives tools for.
    """
    a = np.asarray(linear, dtype=float)
    out = np.full(a.shape, NO_COVERAGE)
    good = a > 0
    out[good] = 10.0 * np.log10(a[good])
    return out


#: One watt is 30 dBm, by definition. The radio map reports rss in watts, so to_db gives dBW
#: while every other rss in the platform is dBm.
DBW_TO_DBM = 30.0


def to_dbm(watts):
    """Linear watts to dBm, matching the rss_dbm reported everywhere else.

    Unserved cells stay NaN rather than becoming a very negative number, for the same reason
    to_db keeps them NaN: "no signal reached here" and "a weak signal reached here" are
    different findings, and a coverage fraction that counts the first as the second is wrong in
    the direction that flatters the result.
    """
    return to_db(watts) + DBW_TO_DBM


def best_server(values) -> tuple[np.ndarray, np.ndarray]:
    """Per cell: which transmitter is strongest, and how strong.

    Returns (index, value). A cell no transmitter reached has index -1, not 0 - transmitter
    zero is a real transmitter and an unreached cell must not be attributed to it.
    """
    a = np.asarray(values, dtype=float)
    if a.ndim == 2:                       # single transmitter, already collapsed
        v = a
        idx = np.where(np.isnan(v) | (v <= 0), -1, 0)
        return idx, v
    if a.ndim != 3:
        raise ValueError(f"expected (num_tx, ny, nx) or (ny, nx), got {a.shape}")

    reached = np.isfinite(a) & (a > 0)
    any_reached = reached.any(axis=0)
    filled = np.where(reached, a, -np.inf)
    idx = np.argmax(filled, axis=0)
    val = np.take_along_axis(filled, idx[None], axis=0)[0]
    idx = np.where(any_reached, idx, -1)
    val = np.where(any_reached, val, NO_COVERAGE)
    return idx, val


def at_serving(values, serving_idx):
    """One metric read at whichever transmitter is serving each cell.

    The distinction this exists for: a receiver gets the serving cell's SINR, not the best SINR
    available from any cell. Taking a max over transmitters answers a question no receiver can
    ask, and answers it optimistically - max is never below the served value, so a map built
    that way overstates coverage exactly where the strongest cell is not the cleanest.

    A cell nobody serves comes back NaN rather than as transmitter zero's value.
    """
    a = np.asarray(values, dtype=float)
    idx = np.asarray(serving_idx)
    if a.ndim == 2:
        a = a[None]
    if a.ndim != 3:
        raise ValueError(f"expected (num_tx, ny, nx) or (ny, nx), got {a.shape}")
    if idx.shape != a.shape[1:]:
        raise ValueError(f"serving index {idx.shape} does not match the grid {a.shape[1:]}")

    served = idx >= 0
    safe = np.where(served, idx, 0)
    out = np.take_along_axis(a, safe[None], axis=0)[0]
    return np.where(served, out, NO_COVERAGE)


def association_edges(assoc) -> np.ndarray:
    """Cells where the serving transmitter changes.

    A cell is an edge if any of its four neighbours is served by a different transmitter.
    Unserved cells are not edges: the rim of a coverage hole is where service stops, not where
    one cell hands over to another, and conflating them draws boundaries around every hole.

    Do not reach for this as "the cell boundary" on a Monte Carlo radio map - use contested().
    The argmax behind it is decided by which transmitter happened to get rays into a cell, and
    where the two are comparable that is sampling luck, so this lights up a broad speckled band
    rather than a line. It is meaningful on a converged map, and this one is not converged at
    any sample count that is practical to run.
    """
    a = np.asarray(assoc)
    if a.ndim != 2:
        raise ValueError(f"expected (ny, nx), got {a.shape}")
    edge = np.zeros(a.shape, dtype=bool)
    served = a >= 0
    for axis, shift in ((0, 1), (0, -1), (1, 1), (1, -1)):
        nb = np.roll(a, shift, axis=axis)
        nb_served = np.roll(served, shift, axis=axis)
        differs = served & nb_served & (nb != a)
        # np.roll wraps, so the row or column that wrapped around is not a real neighbour.
        if axis == 0:
            differs[0 if shift == 1 else -1, :] = False
        else:
            differs[:, 0 if shift == 1 else -1] = False
        edge |= differs
    return edge


# How close two transmitters must be before the ground between them counts as contested. 3 dB
# is a factor of two in power and the order of a typical A3 offset, so it marks the band where
# a real UE would be deciding rather than the line where an argmax happened to tip.
DEFAULT_MARGIN_DB = 3.0


def contested(values, margin_db: float = DEFAULT_MARGIN_DB) -> dict:
    """Where no transmitter is clearly winning - the band a handover would happen in.

    This exists because association_edges() cannot do the job on a Monte Carlo map. The
    argmax is decided by which transmitter happened to get rays into a cell, and in the weak
    region that is sampling luck, so the "boundary" comes out as a broad speckle rather than a
    line. Measured on a two-transmitter scene, edges as a fraction of served cells ran 39% at
    2M samples per transmitter, 31.7% at 8M and 21.1% at 32M - falling like 1/sqrt(N), which
    is the signature of noise rather than geometry, and still nowhere near a line at 32M.

    A margin is stable under that noise in a way an argmax is not: a cell only becomes
    contested if the two are genuinely close, and sampling error has to be larger than the
    margin to move it.

    Returns the contested mask, the firmly-served mask, and a `sole` mask for cells only one
    transmitter reached at all - which is not the same as a cell one transmitter wins
    comfortably, and is much likelier to mean the other was never sampled there.
    """
    a = np.asarray(values, dtype=float)
    if a.ndim == 2:
        a = a[None]
    if a.ndim != 3:
        raise ValueError(f"expected (num_tx, ny, nx) or (ny, nx), got {a.shape}")

    reached = np.isfinite(a) & (a > 0)
    n_reached = reached.sum(axis=0)
    filled = np.where(reached, a, 0.0)

    if a.shape[0] == 1:
        top1 = filled[0]
        top2 = np.zeros_like(top1)
    else:
        part = np.sort(filled, axis=0)
        top1, top2 = part[-1], part[-2]

    both = n_reached >= 2
    with np.errstate(divide="ignore", invalid="ignore"):
        margin = 10.0 * np.log10(np.where(both & (top2 > 0), top1 / np.where(top2 > 0, top2, 1.0),
                                          np.inf))
    is_contested = both & (margin < float(margin_db))
    return {
        "contested": is_contested,
        "sole": n_reached == 1,
        "firm": (n_reached >= 1) & ~is_contested,
        "unserved": n_reached == 0,
        "margin_db": np.where(n_reached >= 1, margin, NO_COVERAGE),
        "threshold_db": float(margin_db),
        "cells_contested": int(is_contested.sum()),
        "cells_served": int((n_reached >= 1).sum()),
    }


def cell_index_at(cell_centers, x: float, y: float) -> Optional[tuple[int, int]]:
    """The (row, col) whose centre is nearest (x, y) in ENU, or None if that is off the map."""
    cc = np.asarray(cell_centers, dtype=float)
    if cc.ndim != 3 or cc.shape[2] < 2:
        raise ValueError(f"expected (ny, nx, 3) cell centres, got {cc.shape}")
    if cc.shape[0] == 0 or cc.shape[1] == 0:
        return None

    d2 = (cc[..., 0] - float(x)) ** 2 + (cc[..., 1] - float(y)) ** 2
    flat = int(np.argmin(d2))
    r, c = divmod(flat, cc.shape[1])

    # Off the map, rather than at the edge of it. The largest distance a point inside the grid
    # can sit from the nearest centre is half a cell diagonal, so anything beyond that is
    # outside and gets no value.
    limit = _max_inside_distance(cc)
    if limit is not None and math.sqrt(float(d2[r, c])) > limit * _EDGE_TOLERANCE:
        return None
    return r, c


def _max_inside_distance(cc: np.ndarray) -> Optional[float]:
    """Half the cell diagonal, from the grid itself rather than from a parameter."""
    ny, nx = cc.shape[0], cc.shape[1]
    dx = dy = None
    if nx > 1:
        dx = float(np.linalg.norm(cc[0, 1, :2] - cc[0, 0, :2]))
    if ny > 1:
        dy = float(np.linalg.norm(cc[1, 0, :2] - cc[0, 0, :2]))
    if dx is None and dy is None:
        return None                        # a 1x1 map has no spacing to infer
    dx = dx if dx is not None else dy
    dy = dy if dy is not None else dx
    return 0.5 * math.hypot(dx, dy)


def sample_at(grid, cell_centers, x: float, y: float) -> Optional[float]:
    """The map's value at an ENU point, or None off the map or in an unreached cell."""
    at = cell_index_at(cell_centers, x, y)
    if at is None:
        return None
    v = float(np.asarray(grid, dtype=float)[at])
    return None if not math.isfinite(v) else v


def sample_track(grid, cell_centers, positions: Sequence[Sequence[float]]) -> list[Optional[float]]:
    """The map's value along a walked track. None where the map has nothing to say."""
    return [sample_at(grid, cell_centers, p[0], p[1]) for p in positions]


def coverage_fraction(db_grid, threshold_db: float) -> dict:
    """How much of the map clears a threshold.

    Reported against served cells and against the whole grid, because they answer different
    questions and quoting one as the other is the usual way a coverage figure misleads: 95% of
    where there is signal is not 95% of the area.
    """
    a = np.asarray(db_grid, dtype=float)
    served = np.isfinite(a)
    n_served = int(served.sum())
    n_total = int(a.size)
    above = int((a[served] >= threshold_db).sum()) if n_served else 0
    return {
        "threshold_db": float(threshold_db),
        "cells_total": n_total,
        "cells_served": n_served,
        "cells_above": above,
        "fraction_of_served": (above / n_served) if n_served else None,
        "fraction_of_area": (above / n_total) if n_total else None,
    }


def summarise(db_grid) -> dict:
    """min, median, max and the usual percentiles, over served cells only."""
    a = np.asarray(db_grid, dtype=float)
    v = a[np.isfinite(a)]
    if v.size == 0:
        return {"cells_served": 0, "min_db": None, "max_db": None, "median_db": None,
                "p05_db": None, "p95_db": None}
    return {
        "cells_served": int(v.size),
        "min_db": float(v.min()),
        "max_db": float(v.max()),
        "median_db": float(np.median(v)),
        "p05_db": float(np.percentile(v, 5)),
        "p95_db": float(np.percentile(v, 95)),
    }


def offset_against(grid, cell_centers, reference: Sequence[dict], *,
                   value_key: str = "gain_db") -> dict:
    """How far the map sits from a reference series taken at the same places.

    The reference is normally the per-point traced gain recorded in a run's telemetry, which is
    the series that has been checked against a real modem. Measured rather than assumed,
    because the ~15.7 dB seen on one scene is one scene: a map is only worth correcting by a
    number somebody has computed for it.

    `spread` is the point of the result. A tight spread means one systematic offset, which can
    be subtracted; a wide one means the two solvers disagree differently in different places,
    and no single correction is honest.
    """
    diffs, paired = [], 0
    for s in reference:
        pos = s.get("pos") or s.get("position")
        ref = s.get(value_key)
        if not pos or len(pos) < 2 or ref is None:
            continue
        v = sample_at(grid, cell_centers, float(pos[0]), float(pos[1]))
        if v is None:
            continue
        paired += 1
        diffs.append(float(ref) - v)

    if not diffs:
        return {"n": 0, "mean_db": None, "median_db": None, "spread_db": None,
                "uniform": None, "value_key": value_key}
    a = np.asarray(diffs)
    spread = float(np.percentile(a, 95) - np.percentile(a, 5))
    return {
        "n": paired,
        "mean_db": float(a.mean()),
        "median_db": float(np.median(a)),
        "spread_db": spread,
        # A correction worth applying has to be roughly the same everywhere. 6 dB is a factor
        # of four in power, which is more than a single number should be papering over.
        "uniform": bool(spread <= 6.0),
        "value_key": value_key,
    }


def compare_to_measured(grid, cell_centers, samples: Sequence[dict], *,
                        value_key: str = "sinr") -> dict:
    """What the map predicted at the places a run actually went, against what was measured.

    This is the question that separates a radio map from an illustration, and it is the same
    question calibration.py asks of the per-point traces - so the output is deliberately the
    same shape, and the fit itself is left to calibration.linear_fit rather than reimplemented
    here with slightly different conventions.

    Positions off the map, and positions in cells nothing reached, are counted and excluded
    rather than dropped silently: how much of a track the map could not speak for is part of
    the answer.
    """
    pairs, off_map, unreached, no_measure = [], 0, 0, 0
    for s in samples:
        pos = s.get("pos") or s.get("position")
        if not pos or len(pos) < 2:
            continue
        y = s.get(value_key)
        if y is None:
            no_measure += 1
            continue
        at = cell_index_at(cell_centers, float(pos[0]), float(pos[1]))
        if at is None:
            off_map += 1
            continue
        x = float(np.asarray(grid, dtype=float)[at])
        if not math.isfinite(x):
            unreached += 1
            continue
        pairs.append({"x": x, "y": float(y), "pos": [float(pos[0]), float(pos[1])]})

    return {
        "pairs": pairs,
        "n": len(pairs),
        "excluded": {"off_map": off_map, "unreached_cell": unreached,
                     "no_measurement": no_measure},
        "value_key": value_key,
    }
