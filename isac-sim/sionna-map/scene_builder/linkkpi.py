#!/usr/bin/env python3
# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0
"""linkkpi.py — what a ray-traced link is actually worth.

The link budget says a link is at -104 dB. That is a number, not an answer: it does not say
how much data the link carries, how wide a block of spectrum behaves the same way on it, or
how much of the array's gain is being left on the table. All of that is already sitting in
the frequency response the solve produces — this reduces it.

Pure NumPy, on purpose. Nothing here imports Sionna, so the reduction can be tested without
a GPU, a scene or a solve, and every number below can be checked against one worked by hand.

The three beam cases are the point of the exercise:

  no_csi        every antenna fed equally, streams independent. What the array gives you
                when the transmitter knows nothing about the channel.
  uniform_beam  every element fed in phase - "just point it". What a naive implementation
                actually achieves.
  mrt           weights matched to the channel. The ceiling for a single stream.

The gap between uniform_beam and mrt is the beamforming gain this geometry is giving away,
measured on the traced channel rather than assumed from the element count.
"""
from __future__ import annotations

import csv
import io
import math
from typing import Optional, Sequence, Tuple

import numpy as np

# Thermal noise power spectral density at 290 K, in dBm/Hz.
THERMAL_DBM_HZ = -173.98
DEFAULT_NOISE_FIGURE_DB = 7.0

# Correlation levels the coherence bandwidth is quoted at. 0.5 is the usual convention;
# 0.9 is the one that matters for whether a single equaliser tap will hold across a block.
COHERENCE_LEVELS = (0.5, 0.9)

_EPS = 1e-30

# How precisely a delay is worth quoting.
#
# The solve is not bit-reproducible: on the LLVM backend, with the seed fixed, three runs of
# identical code give path delays differing by tens of femtoseconds and gains by a thousandth
# of a dB — reduction order across threads, not the seed. Measured at about one part in 1e4.
#
# So delays are quoted to the picosecond and gains to two decimals: every digit printed is one
# the solve actually determines. Printing sixteen of them implied a precision that was not
# there, and made any diff between two runs look like a change when nothing had changed.
#
# Rounding narrows this; it does not close it. A value sitting near a rounding boundary can
# still land either side of it, so two runs of the same scene are equal within a tolerance
# rather than byte for byte, and any regression check over these fields has to be written
# that way. That is also why the platform plan asks for KPI equivalence within tolerance
# rather than equality.
DELAY_DECIMALS_S = 12
GAIN_DECIMALS_DB = 2
SHARE_DECIMALS = 4


def _round_s(v):
    return None if v is None else round(float(v), DELAY_DECIMALS_S)


def noise_dbm_per_subcarrier(subcarrier_spacing_hz: float,
                             noise_figure_db: float = DEFAULT_NOISE_FIGURE_DB) -> float:
    """kTB over one subcarrier, plus the receiver's own noise."""
    return THERMAL_DBM_HZ + 10.0 * np.log10(max(subcarrier_spacing_hz, _EPS)) + noise_figure_db


def _link_matrix(h: np.ndarray, rx: int, tx: int) -> np.ndarray:
    """One link out of the CFR tensor, as [subcarrier, num_rx_ant, num_tx_ant].

    h arrives as [num_rx, num_rx_ant, num_tx, num_tx_ant, time, subcarrier] — Sionna's own
    layout, which channel_export.py writes unchanged. Only the first time step is used: a
    static solve has one, and a mobility solve wants its steps reduced separately rather
    than averaged into a single figure that describes no moment in particular.
    """
    if h.ndim != 6:
        raise ValueError("expected the CFR as [num_rx, num_rx_ant, num_tx, num_tx_ant, "
                         f"time, subcarrier]; got {h.shape}")
    block = h[rx, :, tx, :, 0, :]          # [num_rx_ant, num_tx_ant, subcarrier]
    return np.moveaxis(block, -1, 0)       # [subcarrier, num_rx_ant, num_tx_ant]


def coherence_bandwidth(hf: np.ndarray, subcarrier_spacing_hz: float,
                        levels=COHERENCE_LEVELS) -> dict:
    """How far apart two subcarriers can be before the channel stops looking the same.

    The frequency correlation is averaged over the antenna pairs first, so a link is
    described by one curve rather than one per port. The answer is quoted as the first lag
    at which correlation drops through each level; a channel that never drops through it
    inside the grid returns None, because "at least the whole grid" is the honest answer and
    a number would imply a measurement the grid cannot support.
    """
    nf = hf.shape[0]
    if nf < 2:
        return {f"bc_{int(l*100)}_hz": None for l in levels}

    # Flatten the spatial axes: correlation is computed per port pair, then averaged.
    #
    # The mean is deliberately NOT removed. R(df) = E[H(f) H*(f+df)] is the definition, and
    # subtracting the mean first breaks it on exactly the channels this is for: a two-path
    # link is a constant plus one complex exponential, so removing the constant leaves a pure
    # tone, whose correlation has magnitude 1 at every lag. Every multipath channel then
    # reports as perfectly coherent no matter how long its echo.
    x = hf.reshape(nf, -1)
    denom = np.mean(np.abs(x) ** 2, axis=0)
    keep = denom > _EPS
    if not np.any(keep):
        return {f"bc_{int(l*100)}_hz": None for l in levels}
    x = x[:, keep]
    denom = denom[keep]

    max_lag = nf - 1
    corr = np.empty(max_lag + 1)
    for lag in range(max_lag + 1):
        c = np.mean(x[lag:] * np.conj(x[:nf - lag]), axis=0) / denom
        corr[lag] = float(np.abs(np.mean(c)))
    if corr[0] > 0:
        corr = corr / corr[0]

    out = {}
    for level in levels:
        below = np.nonzero(corr < level)[0]
        out[f"bc_{int(level*100)}_hz"] = (float(below[0] * subcarrier_spacing_hz)
                                          if below.size else None)
    return out


def _effective_rank(sv: np.ndarray) -> float:
    """exp of the entropy of the normalised singular-value spectrum.

    How many streams the channel really supports, rather than how many it formally could:
    a 4x4 whose energy sits in one direction has an effective rank near 1.
    """
    p = sv ** 2
    total = p.sum()
    if total <= _EPS:
        return 0.0
    p = p / total
    p = p[p > _EPS]
    return float(np.exp(-np.sum(p * np.log(p))))


def link_kpis(h: np.ndarray, *, tx_power_dbm: float, subcarrier_spacing_hz: float,
              noise_figure_db: float = DEFAULT_NOISE_FIGURE_DB,
              rx: int = 0, tx: int = 0,
              interferers: Optional[Sequence[Tuple[int, float]]] = None) -> dict:
    """Reduce one link's frequency response to what it is worth.

    Transmit power is split evenly across the grid, which is what a full-buffer allocation
    over the whole carrier does; a scheduler putting everything on a few subcarriers would
    see a different number and this does not pretend otherwise.

    `interferers` are the other transmitters in the solve, as (index, power_dbm). Given them,
    the result carries SINR as well as SNR and the throughput figures are taken from SINR,
    because that is what the receiver actually gets. Each is assumed to be transmitting at full
    power on the same subcarriers - the worst case, and the one worth planning against - with
    its power split across its own ports, and beamforming at its own user rather than at this
    one, so its energy arrives without coherent gain. Omitted, nothing changes: SINR is None and
    every other figure is what it was.
    """
    hf = _link_matrix(h, rx, tx)                       # [F, Nr, Nt]
    nf, n_rx_ant, n_tx_ant = hf.shape

    n0_dbm = noise_dbm_per_subcarrier(subcarrier_spacing_hz, noise_figure_db)
    p_sc_dbm = tx_power_dbm - 10.0 * np.log10(max(nf, 1))
    # Signal-to-noise before any array gain: one transmit port, one receive port.
    p_over_n0 = 10.0 ** ((p_sc_dbm - n0_dbm) / 10.0)

    # Per subcarrier: the squared Frobenius norm is the total gain the array can collect
    # coherently; the squared magnitude of the summed ports is what feeding them all in
    # phase actually collects.
    frob2 = np.sum(np.abs(hf) ** 2, axis=(1, 2))                       # [F]
    coherent = np.abs(np.sum(hf, axis=(1, 2))) ** 2 / max(n_tx_ant, 1)  # [F]

    snr_mrt = p_over_n0 * frob2
    snr_uniform = p_over_n0 * coherent

    # Every other cell, at this receiver. Their channels are already in the same solve, so this
    # costs no extra tracing - only the arithmetic that was being left out.
    interf = np.zeros(nf)
    for j, p_dbm in (interferers or []):
        if int(j) == int(tx):
            continue                                   # the serving link is the signal
        hj = _link_matrix(h, rx, int(j))               # [F, Nr, Nt_j]
        n_tx_j = hj.shape[2]
        # Its power over the grid and over its own ports. No coherent gain: it is steering at
        # its own user, so its energy lands here as the plain sum of its ports' contributions.
        p_j = 10.0 ** ((float(p_dbm) - 10.0 * np.log10(max(nf, 1))) / 10.0)
        interf += (p_j / max(n_tx_j, 1)) * np.sum(np.abs(hj) ** 2, axis=(1, 2))

    has_interf = bool(np.any(interf > 0.0))
    # Noise in the same linear units the interference is in, so the two can be added.
    n0_lin = 10.0 ** (n0_dbm / 10.0)
    if has_interf:
        # Signal over interference plus noise. The ratio of the two floors is what makes this
        # differ from SNR, and it moves with position in a way the thermal floor never does.
        derate = n0_lin / (n0_lin + interf)
        sinr_mrt = snr_mrt * derate
        sinr_uniform = snr_uniform * derate
    else:
        sinr_mrt, sinr_uniform = snr_mrt, snr_uniform

    # No channel knowledge at the transmitter: power split evenly across the transmit ports
    # and the streams left independent. This is the log-det form, so it stays correct if a
    # receive array is ever more than one element.
    eye = np.eye(n_rx_ant)
    scale = p_over_n0 / max(n_tx_ant, 1)
    se_no_csi = np.empty(nf)
    sv_all = np.empty((nf, min(n_rx_ant, n_tx_ant)))
    for f in range(nf):
        hh = hf[f] @ hf[f].conj().T
        # The same derating applied to the no-CSI capacity, so all three rates are
        # measured against the same floor.
        sign, logdet = np.linalg.slogdet(
            eye + scale * hh * (n0_lin / (n0_lin + interf[f]) if has_interf else 1.0))
        se_no_csi[f] = logdet / np.log(2.0) if sign > 0 else 0.0
        sv_all[f] = np.linalg.svd(hf[f], compute_uv=False)

    # Rates from SINR: what the receiver gets, rather than what it would get if the
    # neighbours were silent. Identical to SNR when there are none.
    se_mrt = np.log2(1.0 + sinr_mrt)
    se_uniform = np.log2(1.0 + sinr_uniform)

    bandwidth_hz = nf * subcarrier_spacing_hz
    mean_mrt = float(np.mean(se_mrt))
    mean_uniform = float(np.mean(se_uniform))
    mean_no_csi = float(np.mean(se_no_csi))

    def _db(x):
        return float(10.0 * np.log10(x + _EPS))

    # Array gain: what the whole array collects coherently, against the best single port.
    #
    # This used to divide by snr_uniform - all ports fed in phase - and report the result beside
    # a ceiling of 10*log10(Nt), which is the ceiling for a DIFFERENT comparison. Uniform
    # feeding assumes the ports share a phase; where they do not, sum(h) cancels, the
    # denominator collapses and the ratio runs past the ceiling (measured: 19.1 dB against
    # 6.02 dB on a rank-1 link). The measurement was sound, the reference was not.
    #
    # Against the strongest single port it is the textbook quantity: 10*log10(Nt) when the ports
    # are equal, less when the geometry wastes some of them, and never more. The MRT-over-
    # uniform difference is not lost - snr_mrt and snr_uniform are both reported.
    best_port = np.max(np.sum(np.abs(hf) ** 2, axis=1), axis=1)         # [F]
    with np.errstate(divide="ignore", invalid="ignore"):
        ratio = np.where(best_port > _EPS, frob2 / np.maximum(best_port, _EPS), np.nan)
    gain_db = float(_db(np.nanmean(ratio))) if np.any(np.isfinite(ratio)) else None

    eff_rank = float(np.mean([_effective_rank(sv_all[f]) for f in range(nf)]))
    smax = sv_all.max(axis=1)
    smin = sv_all.min(axis=1)
    if sv_all.shape[1] > 1:
        with np.errstate(divide="ignore", invalid="ignore"):
            cond = np.where(smin > _EPS, smax / np.maximum(smin, _EPS), np.inf)
        cond_mean = float(np.mean(cond[np.isfinite(cond)])) if np.any(np.isfinite(cond)) else None
    else:
        # One receive port: there is only ever one singular value, so a condition number
        # would be 1 by construction and would say nothing about the channel.
        cond_mean = None

    return {
        "num_subcarriers": int(nf),
        "num_rx_ant": int(n_rx_ant),
        "num_tx_ant": int(n_tx_ant),
        "bandwidth_hz": float(bandwidth_hz),
        "subcarrier_spacing_hz": float(subcarrier_spacing_hz),
        "tx_power_dbm": float(tx_power_dbm),
        "noise_dbm_per_subcarrier": float(n0_dbm),
        "noise_figure_db": float(noise_figure_db),

        "snr_db": {
            "mrt": _db(float(np.mean(snr_mrt))),
            "uniform_beam": _db(float(np.mean(snr_uniform))),
        },
        # What the rates were actually taken from. None with nothing to interfere: repeating
        # the SNR under a second name would imply the interference had been measured and found
        # to be zero, rather than that there was none to measure.
        "sinr_db": ({"mrt": _db(float(np.mean(sinr_mrt))),
                     "uniform_beam": _db(float(np.mean(sinr_uniform)))}
                    if has_interf else None),
        # In the same units as the thermal floor above it, because the comparison between the
        # two is the point - interference is usually the larger by a long way.
        "interference_dbm_per_subcarrier": (_db(float(np.mean(interf)))
                                            if has_interf else None),
        "interferers": int(sum(1 for j, _ in (interferers or []) if int(j) != int(tx))),
        "spectral_efficiency_bps_hz": {
            "mrt": mean_mrt,
            "uniform_beam": mean_uniform,
            "no_csi": mean_no_csi,
        },
        "throughput_mbps": {
            "mrt": mean_mrt * bandwidth_hz / 1e6,
            "uniform_beam": mean_uniform * bandwidth_hz / 1e6,
            "no_csi": mean_no_csi * bandwidth_hz / 1e6,
        },
        # What matching the weights to the channel is worth, against the ceiling for an
        # array this size.
        "beamforming_gain_db": gain_db,
        "array_gain_ceiling_db": float(10.0 * np.log10(max(n_tx_ant, 1))),

        "effective_rank": eff_rank,
        "max_rank": int(min(n_rx_ant, n_tx_ant)),
        "condition_number": cond_mean,

        **coherence_bandwidth(hf, subcarrier_spacing_hz),

        "path_gain_db": _db(float(np.mean(frob2))),
    }


def _drop_antenna_axes(arr, ndim_with_ant, ant_axes):
    """Remove the per-antenna axes an exact (non-synthetic) array leaves in place.

    Sionna collapses these when synthetic_array=True and keeps them when it is False, so the
    same quantity arrives with two different ranks. They carry no information for anything
    that describes PATH GEOMETRY - the ray struck the same surface at the same time whichever
    element receives it - so they are dropped rather than indexed.

    Dropped by size, not by position: a transmitter that reaches the receiver by no path at
    all produces a zero-length axis, and `arr[:, 0, ...]` on that raises IndexError. Only
    length-1 axes are removed, so an empty solve stays empty and the callers' own
    "no paths" guards still fire.
    """
    import numpy as _np
    a = _np.asarray(arr)
    if a.ndim != ndim_with_ant:
        return a
    for ax in sorted(ant_axes, reverse=True):
        if a.shape[ax] == 1:
            a = _np.squeeze(a, axis=ax)
    return a


def rms_delay_spread(tau: np.ndarray, a: np.ndarray) -> dict:
    """How smeared in time the link is, weighted by the power that arrives at each delay.

    tau may be the compact [rx, tx, path] form or the broadcast one; a is the coefficient
    tensor. Both are collapsed to one delay profile per link.
    """
    tau = np.asarray(tau)
    a = np.asarray(a)
    if tau.ndim == 5:                       # exact-array form: drop the antenna axes
        # By size, not by position: a transmitter with no paths gives a zero-length axis and
        # tau[:, 0, :, 0, :] raises IndexError on it. Measured on 2GNBScene, where gNB-n2
        # reaches the UE by nothing at all.
        tau = _drop_antenna_axes(tau, 5, (3, 1))
    # Power per path, summed over the antenna and time axes of a.
    p = np.sum(np.abs(a) ** 2, axis=(1, 3, 5)) if a.ndim == 6 else np.abs(a) ** 2
    total = p.sum()
    if total <= _EPS or tau.size == 0:
        return {"rms_delay_spread_s": None, "mean_delay_s": None, "num_paths": 0}
    w = p / total
    mean = float(np.sum(w * tau))
    var = float(np.sum(w * (tau - mean) ** 2))
    return {
        "rms_delay_spread_s": _round_s(float(np.sqrt(max(var, 0.0)))),
        "mean_delay_s": _round_s(mean),
        "num_paths": int(np.sum(p > _EPS)),
    }


# ---------------------------------------------------------------------------- #
# What each path actually did on its way across
#
# Sionna records an interaction type per bounce, per path, as a bit value. A path whose
# every bounce is NONE went straight there; anything else says how it got there instead.
# ---------------------------------------------------------------------------- #
INTERACTION_NONE = 0
INTERACTION_SPECULAR = 1
INTERACTION_DIFFUSE = 2
INTERACTION_REFRACTION = 4
INTERACTION_DIFFRACTION = 8

_INTERACTION_NAMES = (
    (INTERACTION_SPECULAR, "specular"),
    (INTERACTION_DIFFUSE, "diffuse"),
    (INTERACTION_REFRACTION, "refraction"),
    (INTERACTION_DIFFRACTION, "diffraction"),
)


def interaction_name(code: int) -> str:
    """The one interaction a bounce was, or a joined name if it was several."""
    code = int(code)
    if code == INTERACTION_NONE:
        return "none"
    names = [n for bit, n in _INTERACTION_NAMES if code & bit]
    return "+".join(names) if names else f"unknown({code})"


def ray_points(vertices, interactions, tx_position, rx_position, *,
               rx: int = 0, tx: int = 0, path: int = 0) -> list:
    """The route one path took, as ENU points from transmitter to receiver.

    vertices is [depth, num_rx, num_tx, path, 3]. Only the slots whose interaction is not
    NONE hold a real bounce - and this matters more than it sounds, because the unused slots
    are not zeroed. On the New Delhi scene the slot after a two-bounce path holds the
    transmitter's own position, and the one after a three-bounce path holds it with the height
    negated. Drawing every slot would put a confident line from the last wall back to the gNB
    and out through the floor.
    """
    vertices = np.asarray(vertices)
    interactions = np.asarray(interactions)
    if vertices.ndim != 5 or vertices.shape[-1] != 3:
        raise ValueError("expected vertices [depth, rx, tx, path, 3]; got "
                         f"{vertices.shape}")

    kinds = interactions[:, rx, tx, path]
    pts = [[float(v) for v in tx_position]]
    for d in range(vertices.shape[0]):
        if int(kinds[d]) == INTERACTION_NONE:
            break                      # every later slot is unused too
        pts.append([round(float(v), 2) for v in vertices[d, rx, tx, path]])
    pts.append([float(v) for v in rx_position])
    return pts


def path_detail(interactions, tau, a, *, rx: int = 0, tx: int = 0, top_n: int = 15,
                vertices=None, tx_position=None, rx_position=None) -> dict:
    """One link's paths: how each arrived, when, and carrying how much.

    interactions is [depth, num_rx, num_tx, path], tau is [num_rx, num_tx, path], and a is
    the complex coefficient tensor [num_rx, num_rx_ant, num_tx, num_tx_ant, path, time].

    Only the strongest top_n paths are listed — a dense scene produces far more than anyone
    reads — but the counts and the line-of-sight flag are taken over all of them, so the
    summary describes the whole solve rather than the part of it that got printed.
    """
    interactions = np.asarray(interactions)
    tau = np.asarray(tau)
    a = np.asarray(a)

    # An exact (non-synthetic) array keeps the per-antenna dimensions, so the same solve comes
    # back as [depth, rx, rx_ant, tx, tx_ant, path] and [rx, rx_ant, tx, tx_ant, path] instead
    # of the collapsed [depth, rx, tx, path] / [rx, tx, path]. Both describe PATH GEOMETRY -
    # which surface a ray struck and when it arrived - and that is the same ray whichever
    # element receives it, so the antenna axes are dropped rather than indexed. Only `a` really
    # differs per element, and the power sum below already covers its antenna axes.
    # Measured: synthetic_array=False gave (5,1,1,2,1,25) and (1,1,2,1,25); without this the
    # trace raised ValueError and the Advanced panel's toggle broke the whole stage.
    if interactions.ndim == 6 and tau.ndim == 5:
        interactions = _drop_antenna_axes(interactions, 6, (4, 2))
        tau = _drop_antenna_axes(tau, 5, (3, 1))
        if vertices is not None:
            vertices = _drop_antenna_axes(np.asarray(vertices), 7, (4, 2))

    if interactions.ndim != 4 or tau.ndim != 3:
        raise ValueError("expected interactions [depth, rx, tx, path] and tau [rx, tx, path]; "
                         f"got {interactions.shape} and {tau.shape}")

    inter = interactions[:, rx, tx, :]                 # [depth, path]
    delays = tau[rx, tx, :]                            # [path]
    # Power per path for this link, over every antenna port and time step.
    power = np.sum(np.abs(a[rx, :, tx, :, :, :]) ** 2, axis=(0, 1, 3))   # [path]

    # Solving several receivers at once sizes the path axis to the busiest of them, so a
    # position with fewer paths comes back padded with zeros. Those slots have every
    # interaction set to NONE, and "interacted with nothing" is the line-of-sight test - so
    # left in, an empty slot reads as a clear view of the transmitter while every power figure
    # stays correct, which is the worst way for it to be wrong. Exact zero rather than a
    # tolerance: a traced path always carries some energy and the padding is true zeros.
    real = power > 0.0
    if real.size and not real.all():
        inter = inter[:, real]
        delays = delays[real]
        power = power[real]

    nof = int(delays.size)
    if nof == 0:
        return {"los": False, "num_paths": 0, "first_arrival_s": None,
                "interaction_counts": {}, "paths": []}

    bounces = np.sum(inter != INTERACTION_NONE, axis=0)                  # [path]
    # A path that never interacted with anything went straight there. Taken over every path,
    # not just the listed ones: a link is line-of-sight if any path is, however weak.
    los = bool(np.any(bounces == 0))

    counts = {}
    for bit, name in _INTERACTION_NAMES:
        n = int(np.sum((inter & bit) != 0))
        if n:
            counts[name] = n

    # Filtered index back to the solver's own path numbering, which is what `vertices`
    # and the untrimmed `interactions` are indexed by.
    original = np.flatnonzero(real) if real.size else np.arange(0)
    order = np.argsort(power)[::-1][:max(int(top_n), 0)]
    total = float(power.sum())
    listed = []
    want_geometry = (vertices is not None and tx_position is not None
                     and rx_position is not None)
    for i in order:
        kinds = [interaction_name(c) for c in inter[:, i] if int(c) != INTERACTION_NONE]
        row = {
            "delay_s": _round_s(float(delays[i])),
            "gain_db": round(float(10.0 * np.log10(power[i] + _EPS)), GAIN_DECIMALS_DB),
            "share": round(float(power[i] / total), SHARE_DECIMALS) if total > _EPS else 0.0,
            "bounces": int(bounces[i]),
            "kinds": kinds,
            "los": bool(bounces[i] == 0),
        }
        # Where it went, when the caller asked and the solve recorded it. Only the listed
        # paths carry geometry: a dense scene produces far more than a map can show, and the
        # counts above already describe the whole solve.
        if want_geometry:
            row["points"] = ray_points(vertices, interactions, tx_position, rx_position,
                                       rx=rx, tx=tx, path=int(original[i]))
        listed.append(row)

    return {
        "los": los,
        "num_paths": nof,
        "num_paths_listed": len(listed),
        "first_arrival_s": float(np.min(delays)) if nof else None,
        "interaction_counts": counts,
        "paths": listed,
    }


#: Metres per second. Used to turn a delay into a distance when the caller did not ask for
#: geometry - exact for a path through air, which is what these are.
SPEED_OF_LIGHT_M_S = 299792458.0

PATH_CSV_COLUMNS = (
    "path", "rank", "kinds", "bounces", "los",
    "delay_s", "distance_m", "distance_from",
    "gain_db", "rss_dbm", "share",
    "vertices_enu",
)


def path_rows(detail: dict, *, tx_power_dbm: Optional[float] = None,
              delays_normalized: bool = False) -> list[dict]:
    """One row per traced path: how it arrived, when, carrying how much, and where it went.

    `detail` is what path_detail returned. Pass tx_power_dbm to get received power; without it
    the column is left empty rather than filled from an assumed transmit power, because a dBm
    figure resting on a guess is worse than an absent one.
    """
    rows = []
    for rank, pth in enumerate(detail.get("paths") or []):
        pts = pth.get("points") or []
        dist, source = None, ""
        if len(pts) >= 2:
            dist = 0.0
            for a, b in zip(pts, pts[1:]):
                dist += math.dist(a[:3], b[:3])
            source = "vertices"
        elif pth.get("delay_s") is not None:
            # A path through air covers exactly c*tau, so the delay gives the length when the
            # geometry was not requested. But the solve is usually asked to normalise delays
            # against the first arrival, and then c*tau is how much FURTHER this path travelled,
            # not how far - the first arrival itself comes out at zero. Both are useful; only one
            # is a distance, so the column says which it is rather than letting them look alike.
            dist = float(pth["delay_s"]) * SPEED_OF_LIGHT_M_S
            source = "delay_excess" if delays_normalized else "delay"

        gain = pth.get("gain_db")
        rows.append({
            "path": rank,
            "rank": rank,
            "kinds": "|".join(pth.get("kinds") or []) or ("los" if pth.get("los") else ""),
            "bounces": pth.get("bounces"),
            "los": bool(pth.get("los")),
            "delay_s": pth.get("delay_s"),
            "distance_m": None if dist is None else round(dist, 3),
            "distance_from": source,
            "gain_db": gain,
            "rss_dbm": (None if (tx_power_dbm is None or gain is None)
                        else round(float(tx_power_dbm) + float(gain), 2)),
            "share": pth.get("share"),
            # Kept as text so one path is one row. A reader that wants geometry splits on ";"
            # and then on ","; a reader that does not can ignore the column entirely.
            "vertices_enu": ";".join(",".join(f"{c:.2f}" for c in v[:3]) for v in pts),
        })
    return rows


def paths_csv(detail: dict, *, tx_power_dbm: Optional[float] = None,
              delays_normalized: bool = False) -> str:
    """The paths as CSV, one row each, in the order path_detail ranked them."""
    buf = io.StringIO()
    w = csv.DictWriter(buf, fieldnames=list(PATH_CSV_COLUMNS), extrasaction="ignore")
    w.writeheader()
    for row in path_rows(detail, tx_power_dbm=tx_power_dbm,
                         delays_normalized=delays_normalized):
        w.writerow(row)
    return buf.getvalue()
