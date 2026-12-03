#!/usr/bin/env python3
# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0
"""sense.py - sense the scene's targets with its gNBs (ISAC).

Every gNB transmits; Sionna RT traces what comes back to the gNBs' receivers, frame after frame
while the targets move, and each frame goes through a radar receiver: clutter removal, a
range-Doppler map per beam, CFAR detection, direction finding, and a tracker across frames.
Everything is scored against the truth.

The echoes
  - Sionna's RCSSolver: transmitter -> target -> receiver with line of sight, reflection and
    refraction on both legs, through the TR 38.901 clause 7.9.2 target models.
  - Its legs cannot diffract. The echoes that need diffraction are built here from two
    ordinary traces, gNB -> scattering point and scattering point -> gNB (PathSolver, first-order
    diffraction on), joined by the scattering point's own Jones matrix exactly as RCSSolver joins
    its legs. Measured on scene TEST: on a line-of-sight target this reproduces RCSSolver to
    0.001 dB, 0 rad, the same delay and the same Doppler, element by element on a 4x4 panel.
  - RCS fluctuation: TR 38.901's random parts - sigma_S (log-normal, per path), XPR and initial
    phases - drawn anew every frame (Sionna's random_sigma_s/xpr/phases, seeded per frame).
  - Background movers (people walking, cars driving) on open ground: the moving clutter of a
    street. They are TR 38.901 targets too, labelled as movers, never as targets or false alarms.

The receiver
  - Thermal noise kT0F per subcarrier, ADC quantisation from the received power.
  - Transmit-to-receive leakage computed, not assumed: element by element between the transmit
    panel and the receive panel 0.5 m below it, spherical waves (the panels are inside each
    other's near field) through the element pattern; extra isolation (shielding, cancellation)
    is a setting on top.
  - Phase noise: 3GPP TR 38.803 example 1, moved to the carrier. Monostatic shares one oscillator,
    so an echo keeps phi(t - tau) - phi(t) (range correlation); two gNBs have two oscillators.
    The common phase per symbol is applied as phase, the rest as inter-carrier interference.
    The static scene is no longer removed perfectly: what the oscillator smears is left behind.
  - Bistatic: each gNB's timing and frequency error within its 3GPP limit (TS 38.133 7.4: 3 us
    between cells; TS 38.104 6.5.1: 0.05 ppm). The receiver synchronises on the direct path
    (strongest return, known baseline) - delay, frequency and the common phase per symbol - as a
    real bistatic receiver does; a blocked direct path biases every range, and that is reported.
    Both directions of every gNB pair are sensed.
  - Beams: with more than one antenna the transmitter sweeps its DFT codebook, one coherent
    interval per beam; the monostatic receiver listens on the same beam, a bistatic receiver on
    each of its own beams. One antenna has one wide beam and nothing to sweep.
  - Direction: Bartlett scan over the receive panel at each detection. A 2-D panel gives azimuth
    and elevation, and with the range a position on the map; one row gives only a cone.

Scoring, per frame
  - Detections are matched to targets one-to-one (Hungarian), inside the main lobe of the
    target's truth - the main lobe measured on this run's own point response.
  - Each target's map is also computed alone, without noise, through the identical chain; so is
    the noise alone. Expected SNR is that map over that noise, exactly. Why a target was missed
    is read from these: no echo, echo only via a longer path, removed with the static clutter,
    below threshold, unresolved from another return, masked (the CFAR threshold actually applied
    at its cell was raised by others), or a miss by fluctuation.
  - Over the frames: detection rate with its 95 % interval, and tracks.

    sense.py package.json --scene scene.xml --targets targets.json --out sense.json [options]
"""
import argparse
import base64
import contextlib
import io
import json
import math
import os
import re
import sys
import time
from pathlib import Path

# --frame-workers N: this process is one of N - its math libraries get its share of the cores, set before numpy
# loads (afterwards they keep the machine's count and N processes oversubscribe it).
if "--frame-workers" in sys.argv:
    try:
        _n = int(sys.argv[sys.argv.index("--frame-workers") + 1])
        if _n > 1:
            # SKYLINE_CORES: the cores this run may use (the study runs several side by side); else all usable
            _c = int(os.environ.get("SKYLINE_CORES") or 0) or (len(os.sched_getaffinity(0)) if hasattr(os, "sched_getaffinity") else (os.cpu_count() or 4))
            for _k in ("OMP_NUM_THREADS", "OPENBLAS_NUM_THREADS", "MKL_NUM_THREADS"):
                os.environ.setdefault(_k, str(max(1, _c // _n)))
    except (ValueError, IndexError):
        pass

import numpy as np

import rf as rfmod
import run_scene as rs
import kinematics as kin
import sensing_dsp as sd

M_PER_DEG_LAT = 111320.0   # the map's own flat-earth constants (sionna-map/src/geo.js)

# Target classes as the platform names them -> how Sionna builds them.
TARGET_CLASSES = {
    "uav-small": ("uav-small-size", 1),
    "uav-large": ("uav-large-size", 2),
    "human": ("human", 2),
    # Five scattering points (front, back, sides, roof), as NVIDIA's RCS tutorial models cars.
    "vehicle": ("vehicle-multi-sp", 2),
    "agv": ("agv-single-sp", 2),
    "constant": None,            # ConstantRCSSensingTarget with the target's rcs_dbsm
}
# Nominal mean RCS from TR 38.901 Table 7.9.2.1 (dBsm), for display only.
# Body dimensions passed to Sionna where its default disagrees with TR 38.901 V19.5.0 7.9.2.1: the AGV's front
# is its short edge (size option 1 of 7.9.1, 0.5 m x 1.0 m x 0.5 m: 1.0 m front to back, 0.5 m wide).
TARGET_DIMS = {"agv-single-sp": {"length": 1.0, "width": 0.5, "height": 0.5},
               "agv-multi-sp": {"length": 1.0, "width": 0.5, "height": 0.5}}
# Stated with every result (Phase 6 of the physics plan: model micro-Doppler only if 3GPP defines it).
MICRO_DOPPLER_NOTE = ("Micro-Doppler (rotor blades, wheels, limbs) is not modelled: TR 38.901 V19.5.0 clause 7.9.4.1 "
                      "writes a scattering point's velocity as v_ma + v_mi, v_mi the velocity due to micro motion, but "
                      "defines no model for it, and Sionna RT models rigid motion only. Targets move as rigid bodies; "
                      "a real drone's or walker's echo spreads in Doppler around the line shown here.")
STANDARD_SCOPE_NOTE = (
    "TR 38.901 V19.5.0 clause 7.9 is a stochastic (GBSM) model; this run ray-traces the scene instead (Sionna RT, as "
    "the map-based hybrid model of clause 8 does). Followed as written: the targets (7.9.1, 7.9.2: sizes, RCS models "
    "1 and 2, sigma_S, XPR, phases - checked against the equations), the two-leg target channel (7.9.4.1, monostatic "
    "legs identical), blockage by other targets (7.9.5.6) and the large scale calibration (7.9.6.1). Replaced by the "
    "trace, as they generate from statistics what the trace computes from geometry: the clusters and rays of the fast "
    "fading (7.9.4.1), the background channel's reference points (7.9.4.2), spatial consistency (7.9.5.1), type-2 "
    "environment objects (7.9.5.2: walls are in the scene) and mobile scatterers (7.9.5.4: movers are traced objects). "
    "Not applied, as they adjust the stochastic model: power normalisation of target and background channel (7.9.5.3) "
    "and the extra lower power clusters (7.9.5.5).")
NOMINAL_RCS_DBSM = {"uav-small": -12.81, "uav-large": -5.85, "human": -1.37,
                    "vehicle": 11.25, "agv": -4.25}
# OpenMapTiles road classes that carry cars (roads.json); 'path' carries people.
ROAD_DRIVE = {"motorway", "trunk", "primary", "secondary", "tertiary", "minor", "service"}
# Background movers per setting (people, cars). Walking 1.0-1.6 m/s; urban driving 5-14 m/s.
MOVER_PRESETS = {"none": (0, 0), "light": (6, 4), "busy": (15, 10)}
WALK_MPS, DRIVE_MPS = (1.0, 1.6), (5.0, 14.0)

SENSING, NONE, DIFFRACTION, DIFFUSE = 16, 0, 8, 2
KIND = {1: "specular", 2: "diffuse", 4: "refraction", 8: "diffraction", 16: "target"}
RX_DROP_M = 0.5            # receive panel this far below the transmit panel
# 3GPP limits a bistatic pair can be off by (each gNB within half of the pairwise 3 us).
SYNC_TIME_S = 1.5e-6       # TS 38.133 7.4.2: < 3 us between any two cells -> +-1.5 us each
SYNC_FREQ_PPM = 0.05       # TS 38.104 6.5.1.2: wide area BS +-0.05 ppm
MAX_DETS = 40
DIFFUSE_DRAWS = 2000       # leg pairs with a diffuse leg drawn per scattering point (importance sampling)


ESTIMATION_NOTE = (
    "Estimate against ground truth. Processing, per beam combination: the clutter filter removes zero Doppler; a "
    "2-D cell-averaging CFAR (guard cells over the main lobe, 8 x 8 training cells each side, censored once) sets "
    "each cell's threshold for the chosen false-alarm rate; local maxima above it are detections, their range and "
    "speed refined by a parabola through the log-power peak and their direction by a Bartlett beamscan of the "
    "receive elements at the detection's cell. Validation: a detection is a target's only if it lies within the main "
    "lobe of the target's true range and speed (and, with a 2-D panel, its position within the beam's footprint); "
    "every other detection is a false alarm. Peak-to-background ratio: the peak's power over the CFAR's background "
    "estimate (the mean of its training cells). Doppler: f_D = -2 v f_c / c monostatic (v the range rate, + "
    "receding); bistatic f_D = -(dL/dt) f_c / c, with L the path length transmitter - target - receiver.")


# The false-alarm rates a finished run can be re-thresholded at (half decades, 1e-3 .. 1e-12).
SWEEP_PFA = [round(10 ** (-k / 2), 15) for k in range(6, 25)]


def log(*a):
    print(*a, file=sys.stderr, flush=True)


def to_enu(lon, lat, lon0, lat0):
    return [(lon - lon0) * M_PER_DEG_LAT * math.cos(math.radians(lat0)), (lat - lat0) * M_PER_DEG_LAT]


def to_lonlat(x, y, lon0, lat0):
    return [lon0 + x / (M_PER_DEG_LAT * math.cos(math.radians(lat0))), lat0 + y / M_PER_DEG_LAT]


def target_velocity(t):
    """Compass heading (clockwise from north) and speed -> ENU velocity."""
    s = float(t.get("speed_mps") or 0.0)
    h = math.radians(float(t.get("heading_deg") or 0.0))
    return [s * math.sin(h), s * math.cos(h), float(t.get("climb_mps") or 0.0)]


def _np(x):
    return np.asarray(x.numpy() if hasattr(x, "numpy") else x)


def _own(x):
    """A numpy copy that owns its memory. x.numpy() can still point into Dr.Jit's memory: while such an array lives,
    the trace's GPU memory (5.6 GB for the S=0.5 legs) cannot be freed, and a run beside it runs out (measured
    2026-11-13: 5956 MiB held after the turn, 356 once the arrays were gone)."""
    return np.array(_np(x), copy=True)


def sensing_geometry(scene):
    """The scattering points of every sensing target in the scene, gathered through Sionna's public
    API: what RCSSolver gathers internally (its private _sensing_geometry), less the occlusion
    boxes, which nothing here uses.

    Returns (spst, st_orientations, st_velocities, sp_target, sp_positions):
      spst            - one ScatteringPoints collection of all targets' points (for eval_jones_matrix)
      st_orientations - mi.Point3f, one per target, in scene.sensing_targets order
      st_velocities   - [n_target, 3] m/s
      sp_target       - [n_sp] index of each point's target
      sp_positions    - [n_sp, 3] world positions (scaled, rotated, translated)"""
    import mitsuba as mi
    from sionna.rt.rcs import ScatteringPoints
    sts = list(scene.sensing_targets.values())
    if not sts:
        raise ValueError("the scene has no sensing targets")

    def rows(attr):
        return np.array([[float(_np(c).ravel()[0]) for c in (getattr(st, attr).x, getattr(st, attr).y,
                                                             getattr(st, attr).z)] for st in sts])

    def p3(a, kind=mi.Point3f):
        return kind(mi.Float(a[:, 0]), mi.Float(a[:, 1]), mi.Float(a[:, 2]))

    pos, ort, vel, scl = rows("position"), rows("orientation"), rows("velocity"), rows("scaling")
    spst = ScatteringPoints().concat([st.scattering_model.spst for st in sts])
    counts = [int(_np(st.scattering_model.spst.lcs_positions.x).size) for st in sts]
    sp_target = np.repeat(np.arange(len(sts)), counts)
    if sp_target.size == 0:
        raise ValueError("the sensing targets of the scene have no scattering points")
    gp = spst.gcs_positions(p3(pos), p3(ort), mi.UInt(sp_target.astype(np.uint32)),
                            st_scalings=p3(scl, mi.Vector3f))
    sp_pos = np.stack([_np(c).astype(float).ravel() for c in (gp.x, gp.y, gp.z)], axis=1)
    return spst, p3(ort), vel, sp_target, sp_pos


def segments_cross_box(a, b, center, rot, half, eps=1e-6):
    """True where the segment a -> b (each [n, 3], world) passes through a box: centre `center`,
    rotation `rot` (box frame -> world, as rotation()), half extents `half` (box frame). Slab test;
    touching a face or an edge does not count."""
    A = (np.atleast_2d(a) - center) @ rot
    B = (np.atleast_2d(b) - center) @ rot
    d = B - A
    t0 = np.zeros(len(A))
    t1 = np.ones(len(A))
    for k in range(3):
        par = np.abs(d[:, k]) < 1e-12
        with np.errstate(divide="ignore", invalid="ignore"):
            ta = (-half[k] - A[:, k]) / d[:, k]
            tb = (half[k] - A[:, k]) / d[:, k]
        inside = np.abs(A[:, k]) < half[k]
        lo = np.where(par, np.where(inside, -np.inf, np.inf), np.minimum(ta, tb))
        hi = np.where(par, np.where(inside, np.inf, -np.inf), np.maximum(ta, tb))
        t0 = np.maximum(t0, lo)
        t1 = np.minimum(t1, hi)
    return t0 < t1 - eps


def legs_blocked_by_others(L, sp_owner, sp_xyz, srcs, boxes):
    """[sp, source, path] True where a leg crosses the body of an object other than its own scattering point's:
    every segment (source -> each bounce -> the scattering point) against each other box, as Sionna's absorbing
    targets shadow the legs of other targets. boxes: [(owner index, centre, rotation box->world, half extents)]."""
    n_s, n_t, n_p = L["valid"].shape
    out = np.zeros((n_s, n_t, n_p), bool)
    depth = L["depth"]
    for s in range(n_s):
        others = [b for b in boxes if b[0] != int(sp_owner[s])]
        if not others:
            continue
        for t in range(n_t):
            idx = np.where(L["valid"][s, t])[0]
            if idx.size == 0:
                continue
            d = depth[s, t, idx]
            hit = np.zeros(idx.size, bool)
            for m in range(int(d.max(initial=0)) + 1):
                live = d >= m                              # segment m exists (m == depth: the last, into the point)
                if not live.any():
                    break
                start = np.tile(np.asarray(srcs[t], float), (idx.size, 1)) if m == 0 else L["vert"][m - 1, s, t, idx]
                end = np.where((m < d)[:, None], L["vert"][min(m, L["vert"].shape[0] - 1), s, t, idx],
                               np.tile(np.asarray(sp_xyz[s], float), (idx.size, 1)))
                for _o, c_, r_, h_ in others:
                    hit |= live & segments_cross_box(start, end, c_, r_, h_)
            out[s, t, idx] = hit
    return out


def legs_through_own_body(L, s, t, idx, src, center, rot, half):
    """For legs from source t (at src) to the scattering point received at s, path indices idx:
    True where a segment before the last crosses the target's own box. RCSSolver blocks those (a
    leg is only tested once it has left its point's box, and re-entering it is a hit); the last
    segment, into the point, is free."""
    idx = np.asarray(idx, int)
    depth = L["depth"][s, t, idx]
    hit = np.zeros(idx.size, bool)
    for m in range(int(depth.max(initial=0))):
        live = depth > m                                   # legs that have a segment m before their last
        if not live.any():
            break
        a = np.where(m == 0, 0, 1)
        start = np.tile(np.asarray(src, float), (idx.size, 1)) if m == 0 else L["vert"][m - 1, s, t, idx]
        end = L["vert"][m, s, t, idx]
        hit |= live & segments_cross_box(start, end, center, rot, half)
    return hit


def _unit(theta, phi):
    theta, phi = np.asarray(theta, float), np.asarray(phi, float)
    return np.stack([np.sin(theta) * np.cos(phi), np.sin(theta) * np.sin(phi), np.cos(theta)], axis=-1)


def baseband(a, tau, fc):
    """Sionna's Paths.a is the passband coefficient; the baseband one is a exp(-j 2 pi fc tau)
    (Paths.cir docstring, eq. h_b). Without it every path keeps a wrong carrier phase relative to the
    others and multipath adds up wrongly. a [rx, rx_ant, tx, tx_ant, path], tau [rx, tx, path]."""
    t = tau.astype(float)
    return a * np.exp(-2j * np.pi * fc * t)[:, None, :, None, :]


def path_arrays_raw(paths):
    """The trace's arrays copied off the GPU (inside the GPU turn); path_arrays_np finishes them on the CPU."""
    re_, im_ = paths.a
    return tuple(_own(x) for x in (re_, im_, paths.tau, paths.doppler, paths.interactions, paths.objects, paths.vertices))


def path_arrays(paths, fc):
    return path_arrays_np(path_arrays_raw(paths), fc)


def path_arrays_np(raw, fc):
    """a [rx, rx_ant, tx, tx_ant, path] complex baseband; tau/doppler [rx, tx, path];
    interactions/objects [depth, rx, tx, path]; vertices [depth, rx, tx, path, 3]."""
    re_, im_, tau, dop, inter, objs, vert = raw
    a = re_ + 1j * im_
    if tau.ndim == 5:                       # exact arrays: keep the first element pair
        tau, dop = tau[:, 0, :, 0, :], dop[:, 0, :, 0, :]
        inter, objs = inter[:, :, 0, :, 0, :], objs[:, :, 0, :, 0, :]
        vert = vert[:, :, 0, :, 0, :, :]
    return baseband(a, tau, fc), tau, dop, inter, objs, vert


def pair_paths(arr, ri, ti):
    """One tx->rx pair's valid paths, element by element: A [rx_el, tx_el, path]."""
    a, tau, dop, inter, objs, vert = arr
    A = a[ri, :, ti, :, :]
    # a frame where the target gets no path at all (hidden, or out of reach) has a zero-length path axis
    keep = (np.abs(A).reshape(-1, A.shape[-1]).max(axis=0) > 0) if A.size else np.zeros(A.shape[-1], bool)
    return {"A": A[:, :, keep], "tau": tau[ri, ti, keep].astype(float), "doppler": dop[ri, ti, keep].astype(float),
            "inter": inter[:, ri, ti, keep], "objs": objs[:, ri, ti, keep], "vert": vert[:, ri, ti, keep, :]}


def panel_positions(panel, lam):
    """Element offsets [n_el, 3] in the panel frame (x boresight). Sionna's positions() comes out of
    .numpy() as [3, n] (measured for 1x1, 1x3, 3x1, 1x4 and 4x4)."""
    n = int(panel.num_ant)
    return _np(panel.positions(lam)).astype(float).reshape(3, n).T


def element_gain(panel, orientation, src, dst):
    """(linear power gain, degrees off boresight) of one element of `panel` towards dst, the antenna at src turned by
    orientation - Sionna's own pattern (TR 38.901 Table 7.3-1 for 'tr38901') and rotation, as the trace uses them."""
    import drjit as dr
    import mitsuba as mi
    from sionna.rt.utils import theta_phi_from_unit_vec
    v = np.asarray(dst, float) - np.asarray(src, float)
    v = rotation(orientation).T @ (v / max(float(np.linalg.norm(v)), 1e-9))       # world -> panel frame
    th, ph = theta_phi_from_unit_vec(mi.Vector3f(float(v[0]), float(v[1]), float(v[2])))
    ct, cp = panel.antenna_pattern.patterns[0](th, ph)
    g = float(np.asarray((dr.abs(ct) ** 2 + dr.abs(cp) ** 2).numpy()).ravel()[0])
    return g, math.degrees(math.acos(max(-1.0, min(1.0, float(v[0])))))


def rotation(orientation):
    """Sionna's own rotation matrix for (yaw, pitch, roll) - local panel frame to world."""
    import mitsuba as mi
    from sionna.rt.utils import rotation_matrix
    m = rotation_matrix(mi.Point3f(*[float(v) for v in orientation]))
    return np.array([[float(_np(m[i][j]).ravel()[0]) for j in range(3)] for i in range(3)])


# --------------------------------------------------------------------------- #
# The gNB's real waveform
# --------------------------------------------------------------------------- #
def load_capture(path, fs, scs, prb):
    """The gNB's real downlink, captured from the running DU, as an OFDM resource grid.

    Returns (X [symbol, subcarrier] complex, symbol times [s], info). Symbol timing comes from the
    cyclic prefix, not from the radio timestamp: measured on the first capture (2026-10-13) the
    timestamp-derived slot start had a CP correlation of 0.000 and the blind search found 1.000
    1392 samples earlier. Normal CP is 144*N/2048 samples, and the first symbol of every half
    subframe has 16*N*2^mu/2048 more (TS 38.211 5.3.1)."""
    hdr = json.loads(Path(path + ".json").read_text())
    x = np.fromfile(path, dtype=np.complex64)
    n_fft = int(round(fs / scs))
    mu = int(round(math.log2(scs / 15e3)))
    cp = 144 * n_fft // 2048
    cp_long = cp + 16 * n_fft * (2 ** mu) // 2048
    sym_per_half = 7 * 2 ** mu                       # symbols in 0.5 ms; the first has the long CP
    half = cp_long + n_fft + (sym_per_half - 1) * (cp + n_fft)

    def starts(offset):
        out, p, l = [], offset, 0
        while p + cp_long + n_fft <= len(x):
            c = cp_long if l % sym_per_half == 0 else cp
            if p + c + n_fft > len(x):
                break
            out.append((p, c))
            p += c + n_fft
            l += 1
        return out

    seg = np.arange(cp)

    def metric(offset):
        st = starts(offset)
        if not st:
            return 0.0
        p = np.array([s for s, _ in st]); c = np.array([k for _, k in st])
        a = x[(p + c - cp)[:, None] + seg]                 # last `cp` samples of each CP
        b = x[(p + c + n_fft - cp)[:, None] + seg]          # the samples they copy
        ea, eb = np.sum(np.abs(a) ** 2, 1), np.sum(np.abs(b) ** 2, 1)
        on = (ea > 0) & (eb > 0)
        if not on.any():
            return 0.0
        return float(np.mean(np.abs(np.sum(np.conj(a[on]) * b[on], 1)) / np.sqrt(ea[on] * eb[on])))

    coarse = max(((metric(o), o) for o in range(0, half, 8)))
    best = max(((metric(o), o) for o in range(max(0, coarse[1] - 8), coarse[1] + 9)))
    offset, cp_metric = best[1], best[0]
    st = starts(offset)
    n_sc = prb * 12
    k0 = n_fft // 2 - n_sc // 2
    grid = np.array([np.fft.fftshift(np.fft.fft(x[p + c:p + c + n_fft]))[k0:k0 + n_sc] for p, c in st])
    times = np.array([(p + c) / fs for p, c in st])
    pw = np.abs(grid) ** 2
    act = pw > 1e-3 * pw.max() if pw.max() > 0 else pw > 0
    info = {"file": Path(path).name, "nof_samples": int(len(x)), "duration_ms": round(len(x) / fs * 1e3, 3),
            "first_ts": hdr.get("first_ts"), "gaps": hdr.get("gaps"), "symbol_offset": int(offset),
            "cp_correlation": round(cp_metric, 4), "symbols": int(len(st)),
            "active_symbols": int(act.any(axis=1).sum()), "active_res": int(act.sum()),
            "re_occupancy_pct": round(100.0 * act.mean(), 3)}
    return grid, times, act, info


def masked_rd(y, mask, times, scs, fc, bistatic, v_grid, remove_static):
    """Range-Doppler map from a channel known only where the gNB transmitted (mask), at the
    symbols' real times. Range: IFFT over subcarriers (Hann). Doppler: a direct DFT over the
    active symbols at each velocity of v_grid - the symbols are not evenly spaced (SSB bursts,
    reference signals), so an FFT over symbol index would be wrong. Returns a dict shaped like
    sensing_dsp.range_doppler_map, plus the complex map."""
    yy = np.where(mask, y, 0)
    if remove_static:
        cnt = np.maximum(mask.sum(axis=0), 1)
        yy = np.where(mask, yy - (yy.sum(axis=0) / cnt)[None, :], 0)
    act = mask.any(axis=1)
    r = np.fft.ifft(yy[act] * np.hanning(y.shape[1])[None, :], axis=1)        # [active symbol, range]
    lam = sd.C / fc
    fd = -(1.0 if bistatic else 2.0) * v_grid / lam
    e = np.exp(-2j * np.pi * np.outer(fd, times[act]))                        # [v, active symbol]
    cmap = e @ r
    delay = np.arange(y.shape[1]) / (y.shape[1] * scs)
    return {"power": np.abs(cmap) ** 2, "complex": cmap, "delay_s": delay,
            "range_m": sd.C * delay * (1.0 if bistatic else 0.5), "velocity_mps": v_grid,
            "doppler_hz": fd}


# --------------------------------------------------------------------------- #
# Geometry the rays see
# --------------------------------------------------------------------------- #
class Ground:
    """Heights of the scene's ground mesh and whether a point is on a building, by ray casting
    straight down: once on the scene as built (loaded on its own, so the targets added to the live
    scene - a mover's own body - are never taken for a building), once on its ground mesh alone. A
    terrain scene's ground is not at z = 0 (scene TEST: -5.2 to +32.9 m), so a target's 'height
    above ground' is measured from the ground under it."""

    def __init__(self, scene, scene_xml):
        import mitsuba as mi
        self.mi = mi
        self.scene = scene
        xml = Path(scene_xml).read_text()
        if 'id="mesh-veg-' in xml:
            # Trees (build_scene's mesh-veg-* shapes) are not buildings: the ground under a crown is open ground.
            bare = re.sub(r'\s*<shape[^>]*id="mesh-veg-[^"]*".*?</shape>', "", xml, flags=re.S)
            tmp = Path(scene_xml).with_name(".scene_without_trees.xml")
            tmp.write_text(bare)
            self.static = mi.load_file(str(tmp))
        else:
            self.static = mi.load_file(str(scene_xml))
        m = re.search(r'<shape[^>]*id="mesh-ground"[^>]*>.*?name="filename" value="([^"]+)"', xml, re.S)
        self.ground = None
        if m:
            self.ground = mi.load_dict({"type": "scene", "g": {"type": "ply",
                                        "filename": str(Path(scene_xml).parent / m.group(1))}})

    def _cast(self, mi_scene, xy):
        mi = self.mi
        xy = np.atleast_2d(np.asarray(xy, float))
        top = 5000.0
        ray = mi.Ray3f(o=mi.Point3f(mi.Float(xy[:, 0]), mi.Float(xy[:, 1]), mi.Float(np.full(len(xy), top))),
                       d=mi.Vector3f(0.0, 0.0, -1.0))
        si = mi_scene.ray_intersect(ray)
        z = top - _np(si.t).astype(float)
        return np.where(_np(si.is_valid()).astype(bool), z, np.nan)

    def height(self, xy):
        """Ground height under each (x, y); 0 where the scene has no ground mesh."""
        if self.ground is None:
            return np.zeros(len(np.atleast_2d(xy)))
        z = self._cast(self.ground, xy)
        return np.where(np.isfinite(z), z, 0.0)

    def open_ground(self, xy, tol_m=0.5):
        """True where nothing (a building) stands above the ground."""
        top = self._cast(self.static, xy)
        return ~(np.nan_to_num(top, nan=-1e9) > self.height(xy) + tol_m)


def nearfield_leakage(panel, R, tx_pos, rx_pos, lam):
    """Transmit-to-receive coupling between every element pair of the two co-located panels.

    The panels are 0.5 m apart, inside each other's near field (a 4x4 panel's Fraunhofer distance
    is ~2.7 m at 3.5 GHz), so each element pair is a spherical wave of its own: its own distance,
    its own departure and arrival angles through the element pattern, Friis amplitude
    lambda / (4 pi d), polarisation from the two field vectors. Returns (A [rx_el, tx_el], tau)."""
    import mitsuba as mi
    pos = panel_positions(panel, lam)                        # [el, 3] panel frame
    pat = panel.antenna_pattern.patterns[0]
    ptx = np.asarray(tx_pos, float) + pos @ R.T
    prx = np.asarray(rx_pos, float) + pos @ R.T
    d = prx[:, None, :] - ptx[None, :, :]                    # [rx, tx, 3]
    dist = np.linalg.norm(d, axis=-1)
    u = d / dist[..., None]

    def field(dirs_world):
        dl = dirs_world.reshape(-1, 3) @ R                   # world -> panel frame
        th = np.arccos(np.clip(dl[:, 2], -1, 1))
        ph = np.arctan2(dl[:, 1], dl[:, 0])
        c_th, c_ph = pat(mi.Float(th), mi.Float(ph))
        c_th, c_ph = _np(c_th).astype(complex), _np(c_ph).astype(complex)
        e_th = np.stack([np.cos(th) * np.cos(ph), np.cos(th) * np.sin(ph), -np.sin(th)], -1)
        e_ph = np.stack([-np.sin(ph), np.cos(ph), np.zeros_like(ph)], -1)
        f = c_th[:, None] * e_th + c_ph[:, None] * e_ph        # panel frame
        return (f @ R.T).reshape(dirs_world.shape)

    f_tx = field(u)
    f_rx = field(-u)
    pol = np.einsum("rti,rti->rt", f_rx, f_tx)
    A = lam / (4 * np.pi * dist) * np.exp(-2j * np.pi * dist / lam) * pol
    return A, dist / sd.C


# Candidate cap for leg traces: PathSolver's default 1e6 dropped a diffracted leg of one target on
# scene TEST; 1e7 kept it; 1e8 exhausted the GPU (16 GB) at 1e6 rays.
LEG_PATH_CAP = 10_000_000
# Rays per leg trace: diffracted legs converge at ~2e7 (scene TEST, a street-level car: 1e6 rays
# -17.9 dB, 1e7 -9.4, 2e7 -10.0, 4e7 -10.0). 0.19 s per target trace on this GPU.
LEG_SAMPLES = 20_000_000
# A scene with two gNBs (twice the sources) ran the 16 GB card out of memory at 2e7 rays with 3 targets
# (jit_malloc of 256 MiB in PathSolver's diffraction buffer, 2026-11-03): the leg trace then retries with
# half the rays (and paths) down to LEG_SAMPLES_MIN, and the result says it did.
LEG_SAMPLES_MIN = 2_500_000
LEG_RAY_CUTS = []


@contextlib.contextmanager
def gpu_turn():
    """With SKYLINE_GPU_LOCK set (several runs side by side, e.g. the roughness study), one run on the GPU at a
    time, and its Dr.Jit memory cache given back after its turn, so the next run's trace finds the memory free.
    A turn is a trace (well under a second a frame); the runs' CPU signal processing still overlaps."""
    path = os.environ.get("SKYLINE_GPU_LOCK")
    if not path:
        yield
        return
    import fcntl
    t_w = time.time()
    with open(path, "a") as fh:
        fcntl.flock(fh, fcntl.LOCK_EX)
        t_h = time.time()
        try:
            yield
        finally:
            try:
                import drjit as dr
                # Dr.Jit gives the trace's memory back asynchronously: a flush straight after the trace still found
                # 5956 MiB held (S=0.5 legs), a second one a moment later 356 MiB. Without it the next run's trace
                # ran out of GPU memory and fell back to fewer rays (measured 2026-11-13).
                dr.sync_thread()
                dr.flush_malloc_cache()
                time.sleep(0.02)
                dr.flush_malloc_cache()
            except Exception:  # noqa: BLE001
                pass
            fcntl.flock(fh, fcntl.LOCK_UN)
            if os.environ.get("SKYLINE_SENSE_TIMING"):
                log(f"  [gpu turn] waited {t_h - t_w:.2f} s, held {time.time() - t_h:.2f} s")


def psd_root(M):
    """L with L L^H = M for a Hermitian positive semi-definite M (eigenvalues below 0 from rounding taken as 0)."""
    w, V = np.linalg.eigh(M)
    return V * np.sqrt(np.clip(w, 0.0, None))[None, :]


def _is_gpu_oom(exc) -> bool:
    e = exc
    while e is not None:
        m = str(e).lower()
        if "out of memory" in m or "jit_malloc" in m:
            return True
        e = e.__cause__ or e.__context__
    return False


def solve_legs(solver_cls, scene, kw, seed):
    """PathSolver on the legs scene; on a GPU out-of-memory, again with half the rays and paths."""
    n, cap = int(kw["samples_per_src"]), int(kw["max_num_paths_per_src"])
    if LEG_RAY_CUTS:                                    # start where the last trace of this run fitted
        n, cap = min(n, LEG_RAY_CUTS[-1]), max(min(cap, cap * LEG_RAY_CUTS[-1] // n), 1_000_000)
    while True:
        try:
            return solver_cls()(scene, **{**kw, "samples_per_src": n, "max_num_paths_per_src": cap}, seed=seed)
        except RuntimeError as exc:
            if not _is_gpu_oom(exc):
                raise
            try:
                import drjit as dr
                dr.flush_malloc_cache()
            except Exception:
                pass
            if n // 2 < LEG_SAMPLES_MIN:
                raise RuntimeError(f"the GPU ran out of memory tracing the diffracted echo legs, even at {n:.0e} rays") from None
            n, cap = n // 2, max(cap // 2, 1_000_000)
            LEG_RAY_CUTS.append(n)
            print(f"diffracted legs: GPU out of memory, retrying with {n:.1e} rays", file=sys.stderr, flush=True)


def merge_legs(parts, n_sp):
    """Leg sets traced separately (one per target) as one, indexed by scattering point: parts is a
    list of (scattering-point indices, leg_arrays(...)). Paths (and depth) are padded with invalid
    entries."""
    keys = {"a": (0, 4), "tau": (0, 2), "th": (0, 2), "ph": (0, 2), "depth": (0, 2), "diff": (0, 2),
            "diffuse": (0, 2), "valid": (0, 2), "inter": (1, 3), "vert": (1, 3)}
    n_path = max(Lp["a"].shape[-1] for _, Lp in parts)
    n_dep = max(Lp["inter"].shape[0] for _, Lp in parts)
    out = {}
    for key, (ax_sp, ax_p) in keys.items():
        ref = parts[0][1][key]
        shape = list(ref.shape)
        shape[ax_sp], shape[ax_p] = n_sp, n_path
        if key in ("inter", "vert"):
            shape[0] = n_dep
        arr = np.zeros(shape, ref.dtype)
        for idx, Lp in parts:
            src = Lp[key]
            sl = [slice(None)] * len(shape)
            sl[ax_sp] = np.asarray(idx, int)
            sl[ax_p] = slice(0, src.shape[ax_p])
            if key in ("inter", "vert"):
                sl[0] = slice(0, src.shape[0])
            arr[tuple(sl)] = src
        out[key] = arr
    return out


def leg_arrays_raw(lp):
    """The leg trace's arrays copied off the GPU (inside the GPU turn); leg_arrays_np finishes them."""
    re_, im_ = lp.a
    return {"re": _own(re_), "im": _own(im_), "tau": _own(lp.tau), "inter": _own(lp.interactions),
            "th": _own(lp.theta_r), "ph": _own(lp.phi_r), "vert": _own(lp.vertices)}


def leg_arrays(lp, fc):
    return leg_arrays_np(leg_arrays_raw(lp), fc)


def leg_arrays_np(raw, fc):
    """PathSolver legs to the scattering points (receivers, dual-polarised iso), baseband."""
    tau = raw["tau"]
    a = baseband(raw["re"] + 1j * raw["im"], tau, fc)        # [sp, pol, tx, tx_ant, path]
    inter = raw["inter"]                                     # [depth, sp, tx, path]
    return {"a": a, "tau": tau.astype(float), "th": raw["th"].astype(float),
            "ph": raw["ph"].astype(float), "depth": (inter != NONE).sum(axis=0),
            "diff": (inter == DIFFRACTION).any(axis=0), "diffuse": (inter == DIFFUSE).any(axis=0), "inter": inter,
            "vert": raw["vert"], "valid": np.abs(a).sum(axis=(1, 3)) > 0}


def diffracted_echoes(L, ti, ri, sp_owner, sp_vel, spst, st_ort, sp_st, lam, max_depth, seed,
                      n_draw=0, rng=None, cell=None):
    """Echoes through a scattering point that RCSSolver cannot make, built the way RCSSolver builds
    its own: a = sqrt(4 pi)/lambda * g_rx^T J g_tx per element pair, with J = sqrt(sigma) W the
    point's Jones matrix for the incident and scattered directions. ti / ri index the leg scene's
    transmitters (gNB transmit panel / gNB receive panel).

    - Pairs of legs with no diffuse leg and at least one diffracted leg: every one, exactly.
    - Pairs with a diffuse leg: there are up to (2.6e4)^2 per point on a city scene, so n_draw of
      them are drawn with probability proportional to the product of the two legs' powers, inside
      blocks that respect the depth limit exactly, and each is weighted by 1 / sqrt(n p) - the
      expected power of the draw is then the power of all the pairs (importance sampling, the
      Monte-Carlo principle Sionna's own diffuse reflection uses). Draws in the same fine
      delay x Doppler cell (cell = (delay step, Doppler step)) are merged."""
    import mitsuba as mi
    dif = L.get("diffuse")
    rows, wts, kinds = [], [], []
    n_pairs_diffuse = 0
    for s in range(L["a"].shape[0]):
        P = np.where(L["valid"][s, ti])[0]
        Q = np.where(L["valid"][s, ri])[0]
        if P.size == 0 or Q.size == 0:
            continue
        dP = dif[s, ti, P] if dif is not None else np.zeros(P.size, bool)
        dQ = dif[s, ri, Q] if dif is not None else np.zeros(Q.size, bool)
        nP, nQ = P[~dP], Q[~dQ]
        if nP.size and nQ.size:
            pp, qq = np.meshgrid(nP, nQ, indexing="ij")
            pp, qq = pp.ravel(), qq.ravel()
            ok = (L["diff"][s, ti, pp] | L["diff"][s, ri, qq]) & \
                 (L["depth"][s, ti, pp] + L["depth"][s, ri, qq] + 1 <= max_depth)
            rows += [(s, int(p), int(q)) for p, q in zip(pp[ok], qq[ok])]
            wts += [1.0] * int(ok.sum())
            kinds += [0] * int(ok.sum())
        if not n_draw or not (dP.any() or dQ.any()):
            continue
        w1 = (np.abs(L["a"][s, :, ti, :, :][:, :, P]) ** 2).sum(axis=(0, 1))
        w2 = (np.abs(L["a"][s, :, ri, :, :][:, :, Q]) ** 2).sum(axis=(0, 1))
        d1, d2 = L["depth"][s, ti, P], L["depth"][s, ri, Q]
        blocks = []
        for c1 in (False, True):
            for c2 in (False, True):
                if not (c1 or c2):
                    continue
                for e1 in np.unique(d1[dP == c1]):
                    for e2 in np.unique(d2[dQ == c2]):
                        if e1 + e2 + 1 > max_depth:
                            continue
                        m1, m2 = (dP == c1) & (d1 == e1), (dQ == c2) & (d2 == e2)
                        W1, W2 = float(w1[m1].sum()), float(w2[m2].sum())
                        n_pairs_diffuse += int(m1.sum()) * int(m2.sum())
                        if W1 > 0 and W2 > 0:
                            blocks.append((np.where(m1)[0], np.where(m2)[0], W1 * W2, W1, W2))
        total = sum(b[2] for b in blocks)
        for i1s, i2s, mass, W1, W2 in blocks:
            n_b = max(1, int(round(n_draw * mass / total)))
            i1 = rng.choice(i1s, size=n_b, p=w1[i1s] / W1)
            i2 = rng.choice(i2s, size=n_b, p=w2[i2s] / W2)
            sc = 1.0 / np.sqrt(n_b * (w1[i1] / W1) * (w2[i2] / W2))
            rows += [(s, int(P[a_]), int(Q[b_])) for a_, b_ in zip(i1, i2)]
            wts += sc.tolist()
            kinds += [1] * n_b
    if not rows:
        return None
    s_ = np.array([r[0] for r in rows]); p_ = np.array([r[1] for r in rows]); q_ = np.array([r[2] for r in rows])
    wts = np.asarray(wts, float); kinds = np.asarray(kinds, int)
    k_i = -_unit(L["th"][s_, ti, p_], L["ph"][s_, ti, p_])      # propagation direction arriving at the point
    k_s = _unit(L["th"][s_, ri, q_], L["ph"][s_, ri, q_])       # propagation direction leaving towards the rx
    J = np.empty((len(rows), 2, 2), complex)
    for c0 in range(0, len(rows), 1 << 20):
        sl = slice(c0, c0 + (1 << 20))
        Jr, Ji = spst.eval_jones_matrix(
            mi.Vector3f(mi.Float(k_i[sl, 0]), mi.Float(k_i[sl, 1]), mi.Float(k_i[sl, 2])),
            mi.Vector3f(mi.Float(k_s[sl, 0]), mi.Float(k_s[sl, 1]), mi.Float(k_s[sl, 2])),
            st_ort, mi.UInt(sp_st[s_[sl]].astype(np.uint32)), mi.UInt(s_[sl].astype(np.uint32)), int(seed))
        for i in range(2):
            for j in range(2):
                J[sl, i, j] = _np(Jr[i][j]).astype(float) + 1j * _np(Ji[i][j]).astype(float)
    # Sionna applies J in the implicit basis of the propagation direction (theta_hat(k), phi_hat(k));
    # the receiver at the point measured the incoming leg in the basis of its arrival direction -k,
    # where phi_hat(-k) = -phi_hat(k). Flip that component back (the outgoing leg arrives along k_s
    # itself and needs nothing). tests/test_sensing_physics.py: equal to RCSSolver, cross-polarised.
    J[:, :, 1] *= -1.0
    g1 = L["a"][s_, :, ti, :, p_]                               # [n, pol, tx_el]
    g2 = L["a"][s_, :, ri, :, q_]                               # [n, pol, rx_el]
    A = math.sqrt(4 * math.pi) / lam * np.einsum("npr,npq,nqt->rtn", g2, J, g1) * wts[None, None, :]
    tau = L["tau"][s_, ti, p_] + L["tau"][s_, ri, q_]
    dop = np.einsum("ni,ni->n", sp_vel[s_], k_s - k_i) / lam
    owner = sp_owner[s_]
    n_drawn = int((kinds == 1).sum())
    if n_drawn and cell is not None:
        # Merge draws of one point that fall in the same fine delay x Doppler cell.
        dr_ = np.where(kinds == 1)[0]
        key = (s_[dr_].astype(np.int64) * 1_000_003 + np.round(tau[dr_] / cell[0]).astype(np.int64)) * 1_000_003 \
            + np.round(dop[dr_] / cell[1]).astype(np.int64)
        uk, inv = np.unique(key, return_inverse=True)
        pw = (np.abs(A[:, :, dr_]) ** 2).sum(axis=(0, 1))
        A_m = np.zeros(A.shape[:2] + (uk.size,), complex)
        for r_ in range(A.shape[0]):
            for t_ in range(A.shape[1]):
                A_m[r_, t_] = np.bincount(inv, weights=A[r_, t_, dr_].real, minlength=uk.size) \
                    + 1j * np.bincount(inv, weights=A[r_, t_, dr_].imag, minlength=uk.size)
        wsum = np.maximum(np.bincount(inv, weights=pw, minlength=uk.size), 1e-300)
        tau_m = np.bincount(inv, weights=pw * tau[dr_], minlength=uk.size) / wsum
        dop_m = np.bincount(inv, weights=pw * dop[dr_], minlength=uk.size) / wsum
        rep = np.zeros(uk.size, int)                               # strongest draw of each cell, for drawing
        order = np.argsort(pw)
        rep[inv[order]] = dr_[order]
        det = np.where(kinds == 0)[0]
        A = np.concatenate([A[:, :, det], A_m], axis=2)
        tau = np.r_[tau[det], tau_m]
        dop = np.r_[dop[det], dop_m]
        src = np.r_[det, rep]
        owner, s_, p_, q_ = owner[src], s_[src], p_[src], q_[src]
        kinds = np.r_[kinds[det], np.ones(uk.size, int)]
    return {"A": A, "tau": tau, "doppler": dop, "owner": owner, "sp": s_, "p": p_, "q": q_,
            "diffuse": kinds == 1, "pairs_diffuse": n_pairs_diffuse, "drawn": n_drawn}


# --------------------------------------------------------------------------- #
# Pictures
# --------------------------------------------------------------------------- #
R4_REF_M = 100.0   # range the x R^4 picture is referenced to


def rd_png(maps, extent_range, v_lim, truths, dets, title, bistatic, r4=False):
    """Raw and clutter-removed range-Doppler maps side by side, as a PNG data URI.

    r4: multiply each range column by (R / 100 m)^4 first - the two-way spreading loss undone, as
    NVIDIA's RCS tutorial offers ("path-loss compensation"), so far echoes are as visible as near
    ones. For display only: detection always runs on the uncompensated map. Bistatic maps use half
    the path length as R (exact only where the target is equidistant from both gNBs)."""
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    fig, axes = plt.subplots(1, len(maps), figsize=(6.2 * len(maps), 4.2), squeeze=False)
    for ax, (label, rd) in zip(axes[0], maps):
        r, v = rd["range_m"], rd["velocity_mps"]
        order = np.argsort(v)
        v, pw = v[order], rd["power"][order]
        sel_r = r <= extent_range
        sel_v = np.abs(v) <= v_lim
        p = pw[np.ix_(sel_v, sel_r)]
        if r4:
            rr = r[sel_r] * (0.5 if bistatic else 1.0)
            p = p * (np.maximum(rr, 1.0) / R4_REF_M)[None, :] ** 4
        db = 10 * np.log10(np.maximum(p, 1e-300))
        top = db.max()
        im = ax.imshow(db, origin="lower", aspect="auto", vmin=top - 60, vmax=top, cmap="viridis",
                       extent=[r[sel_r][0], r[sel_r][-1], v[sel_v][0], v[sel_v][-1]])
        for tr in truths:
            if tr.get("range_m") is not None and tr["range_m"] <= extent_range and abs(tr["velocity_mps"]) <= v_lim:
                ax.plot(tr["range_m"], tr["velocity_mps"], "o", mfc="none",
                        mec="#9ca3af" if tr.get("mover") else "#ff4d4f", ms=8 if tr.get("mover") else 11, mew=2)
        if label.startswith("after"):
            for d in dets:
                if d["range_m"] <= extent_range and abs(d["velocity_mps"]) <= v_lim:
                    ax.plot(d["range_m"], d["velocity_mps"], "x", color="white", ms=9, mew=2)
        ax.set_xlim(r[sel_r][0], r[sel_r][-1])
        ax.set_ylim(v[sel_v][0], v[sel_v][-1])
        ax.set_title(label, fontsize=10)
        ax.set_xlabel("path length [m]" if bistatic else "range [m]")
        ax.set_ylabel("radial velocity [m/s] (+ receding)")
        fig.colorbar(im, ax=ax, label=("dB x (R/100 m)^4, display only (top 60 dB)" if r4 else "dB (top 60 dB shown)"))
    fig.suptitle(title, fontsize=10)
    fig.tight_layout()
    buf = io.BytesIO()
    fig.savefig(buf, format="png", dpi=90)
    plt.close(fig)
    return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode()


def track_png(times, truths_by_frame, dets_by_frame, tracks, bistatic, title):
    """Range (or path length) over time: truth lines, detections, confirmed tracks."""
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    fig, ax = plt.subplots(figsize=(8.0, 4.0))
    names = sorted({t["target"] for fr in truths_by_frame for t in fr})
    for nm in names:
        pts = [(times[f], t["range_m"]) for f, fr in enumerate(truths_by_frame) for t in fr if t["target"] == nm]
        mover = any(t.get("mover") for fr in truths_by_frame for t in fr if t["target"] == nm)
        if pts:
            ax.plot([p[0] for p in pts], [p[1] for p in pts], "-", color="#9ca3af" if mover else "#ff4d4f",
                    lw=1 if mover else 2, alpha=0.6 if mover else 0.9, label=None if mover else nm)
    for f, ds in enumerate(dets_by_frame):
        for d in ds:
            ax.plot(times[f], d["range_m"], "x" if d.get("false_alarm") else "o", ms=5,
                    color="#f59e0b" if d.get("false_alarm") else "#111827")
    for tr in tracks:
        if tr["confirmed"]:
            ax.plot(tr["t_s"], tr["range_m"], "-", lw=2.2, color="#22d3ee")
    ax.set_xlabel("time [s]")
    ax.set_ylabel("path length [m]" if bistatic else "range [m]")
    ax.set_title(title, fontsize=10)
    if names:
        ax.legend(fontsize=8, loc="best")
    fig.tight_layout()
    buf = io.BytesIO()
    fig.savefig(buf, format="png", dpi=90)
    plt.close(fig)
    return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode()


# --------------------------------------------------------------------------- #
# The run
# --------------------------------------------------------------------------- #
def provenance(args):
    """What produced this result: the code (git commit, and whether the tree had changes), this
    script's hash, the library versions, the GPU, the inputs' hashes, and for a captured waveform
    the RAN build that sent it."""
    import hashlib
    import platform
    import subprocess

    def git(repo, *a):
        try:
            return subprocess.run(["git", "-C", str(repo), *a], capture_output=True, text=True, timeout=10).stdout.strip()
        except Exception:
            return None

    def sha(path):
        try:
            return hashlib.sha256(Path(path).read_bytes()).hexdigest()[:16]
        except Exception:
            return None

    here = Path(__file__).resolve().parent
    vers = {}
    for mod in ("sionna", "mitsuba", "drjit", "numpy"):
        try:
            vers[mod] = __import__(mod).__version__
        except Exception:
            vers[mod] = None
    try:
        import importlib.metadata as md
        vers["sionna-rt"] = md.version("sionna-rt")
    except Exception:
        pass
    try:
        gpu = subprocess.run(["nvidia-smi", "--query-gpu=name,driver_version", "--format=csv,noheader"],
                             capture_output=True, text=True, timeout=10).stdout.strip()
    except Exception:
        gpu = None
    out = {"skyline_commit": git(here, "rev-parse", "HEAD"),
           "skyline_tree_changed": bool(git(here, "status", "--porcelain", "--", ".")),
           "sense_py_sha256": sha(__file__), "versions": vers, "python": platform.python_version(),
           "gpu": gpu, "host": platform.node(), "time_utc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
           "inputs_sha256": {"package": sha(args.manifest), "scene": sha(args.scene), "targets": sha(args.targets)}}
    if args.iq:
        ran = Path("/home/master/madhav/rfsim_stack/OCUDU-RAN")
        out["ran_commit"] = git(ran, "rev-parse", "HEAD")
        out["capture_sha256"] = sha(args.iq)
    return out


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("manifest")
    ap.add_argument("--scene", required=True)
    ap.add_argument("--targets", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--prb", type=int, default=106, help="resource blocks (106 = 40 MHz, 273 = 100 MHz at 30 kHz)")
    ap.add_argument("--scs", type=float, default=30e3)
    ap.add_argument("--n-symbols", type=int, default=256)
    ap.add_argument("--extra-isolation-db", type=float, default=0.0,
                    help="isolation on top of the computed panel-to-panel coupling (shielding, cancellation)")
    ap.add_argument("--noise-figure-db", type=float, default=5.0,
                    help="receiver noise figure; 5 dB is TR 38.901 Table 7.9.6.1-1's BS value for FR1")
    ap.add_argument("--adc-bits", type=int, default=0, help="ADC resolution; 0 = none (rfsimulator carries floats)")
    ap.add_argument("--tx-epre-dbm", type=float, default=None,
                    help="transmit energy per resource element; without it, the scene design's power / subcarriers")
    ap.add_argument("--tx-power-source", default="scene design", help="where --tx-epre-dbm came from, for the record")
    ap.add_argument("--pfa", type=float, default=1e-6)
    ap.add_argument("--no-bistatic", action="store_true")
    ap.add_argument("--frames", type=int, default=8, help="coherent intervals to sense, one per frame")
    ap.add_argument("--frame-interval-s", type=float, default=0.2,
                    help="time between frames; 0 repeats the same instant (Monte Carlo over RCS and noise)")
    ap.add_argument("--phase-noise", default="3gpp",
                    help="off | 3gpp-10 | 3gpp | 3gpp+10 (TR 38.803 example 1, scaled; -10/+10 dB a better/worse oscillator)")
    ap.add_argument("--sync", default="spec", help="spec (3GPP timing/frequency limits) | ideal")
    ap.add_argument("--movers", default="light", help="background movers: none | light | busy")
    rs._bool_pair(ap, "rcs-fluctuation", True, "TR 38.901 random sigma_S, XPR and phases")
    ap.add_argument("--cell-json", default=None,
                    help="the DU config's cell (carrier, bandwidth, SCS, PRB, antennas) - recorded as the source")
    ap.add_argument("--iq", default=None,
                    help="a downlink capture from the running DU (.cf32 + .json): sense on the gNB's real waveform")
    ap.add_argument("--iq-srate", type=float, default=61.44e6, help="the DU's sample rate for --iq")
    ap.add_argument("--tx-only", default=None,
                    help="sense only pairings this gNB transmits in (the one the --iq capture came from)")
    ap.add_argument("--hypothetical-panel", action="store_true",
                    help="the panel is not the gNB's own (an override) - recorded so")
    ap.add_argument("--roads", default=None,
                    help="roads.json (the scene's OSM roads): background cars drive the roads, people walk the paths")
    ap.add_argument("--dump-maps", default=None, help="directory to save each pair's processed map (.npz), for debugging")
    ap.add_argument("--max-depth", type=int, default=3)
    rs._bool_pair(ap, "los", True, "")
    rs._bool_pair(ap, "specular", True, "")
    rs._bool_pair(ap, "diffuse", False, "")
    rs._bool_pair(ap, "refraction", True, "")
    rs._bool_pair(ap, "diffraction", False, "")
    rs._bool_pair(ap, "edge-diffraction", False, "")
    rs._bool_pair(ap, "synthetic-array", True, "")
    ap.add_argument("--array-pattern", default=None)
    ap.add_argument("--array-pol", default=None)
    ap.add_argument("--array-rows", type=int, default=None)
    ap.add_argument("--array-cols", type=int, default=None)
    ap.add_argument("--rx-pattern", default="iso")
    ap.add_argument("--rx-pol", default="V")
    ap.add_argument("--freq-hz", type=float, default=None)
    ap.add_argument("--num-taps", type=int, default=None)
    ap.add_argument("--samples-per-src", type=int, default=1000000)
    ap.add_argument("--max-paths-per-src", type=int, default=1000000)
    ap.add_argument("--seed", type=int, default=42)
    ap.add_argument("--scattering-coefficient", type=float, default=None)
    ap.add_argument("--frame-workers", type=int, default=1,
                    help="split the frames over this many processes (the GPU traces take turns); 1 = all here")
    ap.add_argument("--worker-frames", default=None, help=argparse.SUPPRESS)    # internal: "a:b", this worker's frames
    ap.add_argument("--worker-dump", default=None, help=argparse.SUPPRESS)     # internal: where it leaves them
    args = ap.parse_args()
    t0 = time.time()
    workers = []                                     # (a, b, process, dump path) of the other chunks
    if args.worker_frames:
        # A worker dies with its parent (a Stop terminates the parent).
        try:
            import ctypes
            import signal
            ctypes.CDLL("libc.so.6").prctl(1, signal.SIGKILL)               # PR_SET_PDEATHSIG
        except Exception:  # noqa: BLE001
            pass
        mine = range(*[int(x) for x in args.worker_frames.split(":")])
    else:
        n_all = max(1, min(int(args.frames), 30))
        n_w = max(1, min(int(args.frame_workers), n_all // 3 or 1))           # at least 3 frames a process
        bounds = [round(i * n_all / n_w) for i in range(n_w + 1)]
        mine = range(bounds[0], bounds[1])
        if n_w > 1:
            import subprocess
            import tempfile
            os.environ.setdefault("SKYLINE_GPU_LOCK", "/tmp/skyline_gpu.lock")   # gpu_turn: one trace at a time
            try:
                cores = int(os.environ.get("SKYLINE_CORES") or 0) or len(os.sched_getaffinity(0))
            except AttributeError:
                cores = os.cpu_count() or 4
            th = str(max(1, cores // n_w))
            env = {**os.environ, "OMP_NUM_THREADS": th, "OPENBLAS_NUM_THREADS": th, "MKL_NUM_THREADS": th}
            argv, skip = [], False
            for a_ in sys.argv[1:]:
                if skip:
                    skip = False
                    continue
                if a_ == "--frame-workers":
                    skip = True
                    continue
                if a_.startswith("--frame-workers="):
                    continue
                argv.append(a_)
            for i in range(1, n_w):
                dump = tempfile.mktemp(prefix="sense_frames_", suffix=".pkl")
                pr = subprocess.Popen([sys.executable, "-u", sys.argv[0], *argv, "--worker-frames",
                                       f"{bounds[i]}:{bounds[i + 1]}", "--worker-dump", dump],
                                      stdout=subprocess.DEVNULL, env=env)      # its progress lines: our stderr
                workers.append((bounds[i], bounds[i + 1], pr, dump))
            log(f"frames split over {n_w} processes: {', '.join(f'{bounds[i] + 1}-{bounds[i + 1]}' for i in range(n_w))}")
    if args.movers not in MOVER_PRESETS:
        sys.exit(f"--movers must be one of {', '.join(MOVER_PRESETS)}")
    if args.phase_noise not in ("off", "3gpp-10", "3gpp", "3gpp+10"):
        sys.exit("--phase-noise must be off, 3gpp-10, 3gpp or 3gpp+10")
    if args.sync not in ("spec", "ideal"):
        sys.exit("--sync must be spec or ideal")
    n_frames = max(1, min(int(args.frames), 30))
    dt_frame = max(0.0, float(args.frame_interval_s))
    pn_on = args.phase_noise != "off"
    pn_offset = {"3gpp-10": -10.0, "3gpp+10": 10.0}.get(args.phase_noise, 0.0)

    sp = {k: getattr(args, k) for k in (
        "los", "specular", "diffuse", "refraction", "diffraction", "edge_diffraction",
        "synthetic_array", "array_pattern", "array_pol", "array_rows", "array_cols",
        "rx_pattern", "rx_pol", "freq_hz", "num_taps", "samples_per_src",
        "max_paths_per_src", "seed", "scattering_coefficient")}
    manifest = rs.load_manifest(args.manifest)
    lon0, lat0 = manifest["crs"]["origin_lonlat"]
    targets_in = json.loads(Path(args.targets).read_text()).get("targets", []) if Path(args.targets).exists() else []
    if not targets_in:
        sys.exit("no targets: place at least one target on the Sensing tab first")
    cfg = rs.scene_config(manifest, 61.44e6, sp=sp)
    txs = cfg["tx_placements"]
    if not txs:
        sys.exit("the scene has no gNB")
    fc = float(cfg["freq"])
    lam = sd.C / fc
    n_sc = int(args.prb) * 12
    bw = n_sc * args.scs
    t_sym = 1e-3 / (14 * args.scs / 15e3)        # normal CP: 14 symbols per slot of 15e3/scs ms
    t_useful = 1.0 / args.scs
    freqs = sd.subcarrier_freqs(n_sc, args.scs)
    times = sd.symbol_times(args.n_symbols, t_sym)

    # The real waveform, when given: the grid the gNB actually transmitted and when each symbol left.
    X = X_act = capinfo = None
    if args.iq:
        X, times, X_act, capinfo = load_capture(args.iq, args.iq_srate, args.scs, args.prb)
        log(f"Real waveform {capinfo['file']}: {capinfo['duration_ms']} ms, {capinfo['symbols']} symbols, "
            f"{capinfo['active_symbols']} carrying energy, {capinfo['re_occupancy_pct']}% of resource elements, "
            f"CP correlation {capinfo['cp_correlation']}")
        if capinfo["cp_correlation"] < 0.9:
            sys.exit(f"the capture's symbol timing could not be found (CP correlation {capinfo['cp_correlation']})")
        if capinfo["active_symbols"] < 2:
            sys.exit("the capture holds fewer than two symbols with energy - nothing to sense with")
    n_sym = times.size
    mask = X_act if X_act is not None else np.ones((n_sym, n_sc), bool)
    re_n, re_k = np.nonzero(mask)                           # the resource elements that carry anything
    if X is not None:
        # Levels relative to the SSB: the SSB power (ss-PBCH-BlockPower) is the SSS's EPRE, and
        # OCUDU sends the PSS at the SSS's EPRE (pss_to_sss_epre default 0 dB). A PSS symbol is the
        # one whose only energy is 127 consecutive subcarriers. Without one in the capture, the
        # median active RE stands in, and the record says so.
        pss_rows = [n for n in np.where(X_act.any(axis=1))[0]
                    if X_act[n].sum() == 127 and np.ptp(np.nonzero(X_act[n])[0]) == 126]
        if pss_rows:
            ref_pw, ref_src = float(np.mean(np.abs(X[pss_rows][X_act[pss_rows]]) ** 2)), f"PSS ({len(pss_rows)} symbols)"
        else:
            ref_pw, ref_src = float(np.median(np.abs(X[X_act]) ** 2)), "median active RE (no PSS in the capture)"
        Xn = X / math.sqrt(ref_pw)
        capinfo["level_reference"] = ref_src
        xn_re = Xn[re_n, re_k]
    t_act = times[mask.any(axis=1)]
    # Subcarrier combs in the transmission (reference signals on every m-th subcarrier) repeat the
    # range every c / (2 m scs): find the spacings the active subcarriers actually use.
    combs = []
    if X is not None:
        for row_ in mask[mask.any(axis=1)]:
            ks = np.nonzero(row_)[0]
            if ks.size > 1:
                gaps = np.diff(ks)
                g = int(np.bincount(gaps).argmax())
                if g > 1 and np.mean(gaps == g) > 0.9:
                    combs.append(g)
        combs = sorted(set(combs))
    cpi_s = float(t_act.max() - t_act.min()) if X is not None else n_sym * t_sym

    import mitsuba as mi  # noqa: F401  (variant chosen by sionna.rt on import)
    from sionna.rt import PathSolver, PlanarArray, Receiver, Transmitter, load_scene
    from sionna.rt.rcs import ConstantRCSSensingTarget, RCSSolver, TR38901SensingTarget

    scene = load_scene(args.scene)
    scene.frequency = fc
    panel = PlanarArray(num_rows=cfg["rows"], num_cols=cfg["cols"], pattern=cfg["tx_pattern"], polarization=cfg["tx_pol"])
    scene.tx_array = panel
    scene.rx_array = panel                      # the gNB receives on a panel like the one it transmits on
    n_mat = rfmod.apply_scattering(scene, args.scattering_coefficient)
    for t in txs:
        scene.add(Transmitter(name=t["name"], position=t["position"], orientation=t["orientation"],
                              power_dbm=t["power_dbm"]))
    for t in txs:
        p = list(t["position"])
        p[2] -= RX_DROP_M
        scene.add(Receiver(name="rx-" + t["name"], position=p, orientation=t["orientation"]))
    ground = Ground(scene, args.scene)
    rng_run = np.random.default_rng(int(args.seed))

    # Targets, then background movers - one list; movers are scored apart.
    objects = []
    for i, t in enumerate(targets_in):
        cls = t.get("cls", "uav-small")
        if cls not in TARGET_CLASSES:
            sys.exit(f"target {t.get('name')}: unknown class '{cls}'")
        xy = to_enu(float(t["lonlat"][0]), float(t["lonlat"][1]), lon0, lat0)
        route = t.get("route") or None
        r_xy = np.array([to_enu(float(q[0]), float(q[1]), lon0, lat0) for q in route], float) if route else None
        r_agl = np.array([float(q[2]) for q in route], float) if route else None
        objects.append({"id": t.get("id"), "name": t.get("name") or f"tgt-{i}", "cls": cls, "mover": False,
                        "xy0": np.array(r_xy[0] if route else xy, float),
                        "agl": float(r_agl[0] if route else (t.get("height_m") or 0.0)),
                        "vel": np.array(target_velocity(t), float), "heading_deg": float(t.get("heading_deg") or 0.0),
                        "speed": float(t.get("speed_mps") or 0.0), "turn_dps": float(t.get("turn_dps") or 0.0),
                        "climb": float(t.get("climb_mps") or 0.0),
                        "route_xy": r_xy, "route_agl": r_agl, "route_loop": bool(t.get("route_loop")),
                        "bank": bool(t.get("bank")),
                        "rcs_dbsm": float(t.get("rcs_dbsm", 0.0)) if cls == "constant" else NOMINAL_RCS_DBSM[cls]})
    n_people, n_cars = MOVER_PRESETS[args.movers]
    if n_people + n_cars:
        bb = manifest.get("bbox") or {}
        if bb:
            x0, y0 = to_enu(bb["min_lon"], bb["min_lat"], lon0, lat0)
            x1, y1 = to_enu(bb["max_lon"], bb["max_lat"], lon0, lat0)
        else:
            x0, y0, x1, y1 = -250.0, -250.0, 250.0, 250.0
        cand = np.column_stack([rng_run.uniform(x0, x1, 4000), rng_run.uniform(y0, y1, 4000)])
        cand = cand[ground.open_ground(cand)]
        kinds = ["human"] * n_people + ["vehicle"] * n_cars
        # The scene's real roads (OSM, via the basemap's tiles): cars drive the roads, people walk the
        # footpaths - or, where the map has none, beside the minor roads (4 m out, a pavement).
        lanes = {"vehicle": [], "human": []}
        if args.roads:
            rj = json.loads(Path(args.roads).read_text())
            for r in rj.get("roads", []):
                xy_r = np.array([to_enu(q[0], q[1], lon0, lat0) for q in r["coords"]], float)
                if len(xy_r) < 2 or np.linalg.norm(np.diff(xy_r, axis=0), axis=1).sum() < 5.0:
                    continue
                if r.get("class") in ROAD_DRIVE:
                    lanes["vehicle"].append((xy_r, r["class"]))
                if r.get("class") == "path":
                    lanes["human"].append((xy_r, "footpath"))
            if not lanes["human"]:
                for xy_r, cls_r in lanes["vehicle"]:
                    if cls_r in ("minor", "service"):
                        d_ = np.diff(xy_r, axis=0)
                        nrm = np.column_stack([-d_[:, 1], d_[:, 0]]) / np.maximum(np.linalg.norm(d_, axis=1, keepdims=True), 1e-9)
                        nrm = np.vstack([nrm, nrm[-1:]])
                        lanes["human"].append((xy_r + 4.0 * nrm, f"beside a {cls_r} road"))
            mover_source = rj.get("source")
        else:
            mover_source = None
        for j, kind in enumerate(kinds[:len(cand)]):
            spd = rng_run.uniform(*(WALK_MPS if kind == "human" else DRIVE_MPS))
            hd = rng_run.uniform(0.0, 360.0)
            v = [spd * math.sin(math.radians(hd)), spd * math.cos(math.radians(hd)), 0.0]
            o_m = {"id": f"mover-{j}", "name": f"{'person' if kind == 'human' else 'car'} {j + 1}",
                   "cls": kind, "mover": True, "xy0": cand[j], "agl": None, "speed": spd, "turn_dps": 0.0,
                   "climb": 0.0, "route_xy": None, "bank": False, "path_xy": None, "on": "open ground",
                   "vel": np.array(v, float), "heading_deg": hd, "rcs_dbsm": NOMINAL_RCS_DBSM[kind]}
            pool = lanes[kind]
            if pool:
                w_ = np.array([np.linalg.norm(np.diff(q[0], axis=0), axis=1).sum() for q in pool])
                for _try in range(30):                      # a start outside every building
                    xy_r, on_r = pool[int(rng_run.choice(len(pool), p=w_ / w_.sum()))]
                    s0 = rng_run.uniform(0.0, float(np.linalg.norm(np.diff(xy_r, axis=0), axis=1).sum()))
                    sv = spd if rng_run.random() < 0.5 else -spd
                    p0, _t, _s = kin.polyline_pingpong(xy_r, s0, sv, 0.0)
                    if ground.open_ground(p0[None, :])[0]:
                        o_m.update(path_xy=xy_r, path_s0=s0, path_v=sv, on=on_r, xy0=p0)
                        break
            objects.append(o_m)
    rnd = {"random_sigma_s": True, "random_phases": True, "random_xpr": True} if args.rcs_fluctuation else {}
    for i, o in enumerate(objects):
        yaw = math.radians(90.0 - o["heading_deg"])
        o["sionna"] = "obj-%d" % i
        if TARGET_CLASSES[o["cls"]] is None:
            obj = ConstantRCSSensingTarget(o["sionna"], sigma=10 ** (o["rcs_dbsm"] / 10), position=[0, 0, 0],
                                           orientation=[yaw, 0.0, 0.0], velocity=o["vel"].tolist())
            half_h = 0.0
        else:
            otype, model = TARGET_CLASSES[o["cls"]]
            obj = TR38901SensingTarget(o["sionna"], otype, model_type=model, position=[0, 0, 0],
                                       orientation=[yaw, 0.0, 0.0], velocity=o["vel"].tolist(), **rnd,
                                       **TARGET_DIMS.get(otype, {}))
            half_h = 0.5 * float(obj.height)
        # A mover stands on the ground (its centre half its height up); a target's height is the
        # user's, above the ground under it.
        o["obj"], o["center_agl"] = obj, (half_h if o["mover"] else o["agl"])
        scene.add(obj)
    order = list(scene.sensing_targets.keys())
    sidx_to_obj = {order.index(o["sionna"]): k for k, o in enumerate(objects)}
    n_obj = len(objects)
    tgt_idx = [k for k, o in enumerate(objects) if not o["mover"]]
    mov_idx = [k for k, o in enumerate(objects) if o["mover"]]

    _t_last = [time.time()]

    SELFCHECK = bool(os.environ.get("SKYLINE_SENSE_SELFCHECK"))
    fast = X is None             # modelled waveform on the full grid

    def stage(name):
        if os.environ.get("SKYLINE_SENSE_TIMING"):
            log(f"  [timing] {name}: {time.time() - _t_last[0]:.2f} s")
        _t_last[0] = time.time()

    def place(frame):
        """Positions, velocities and attitudes at this frame.

        - A route (waypoints with heights above the ground): along its legs at the target's ground
          speed (kinematics.route_xy), stopping at the last waypoint unless it loops.
        - A turn rate: an arc (heading h(t) = h0 + w t, clockwise from north; x = x0 + s/w (cos h0 -
          cos h), y = y0 + s/w (sin h - sin h0)).
        - Otherwise a straight line; a mover walking into a building turns back.
        Height is above the ground under the target, so over terrain its altitude changes: the
        vertical velocity carries that slope (and a route's height changes, or the climb rate) - the
        Doppler sees the real motion. The body points along the motion (kinematics.attitude: yaw,
        pitch from the climb, and with bank on a turning target the roll of a coordinated turn), so
        the RCS is seen from the aspect the motion gives it."""
        tt = frame * dt_frame
        hh = 0.05                                       # s, for the vertical velocity by central difference
        for o in objects:
            w = math.radians(o.get("turn_dps", 0.0))
            if o.get("route_xy") is not None:
                def z_at(t_, o=o):
                    q_xy, q_agl, _, _ = kin.route_xy(o["route_xy"], o["route_agl"], o["speed"], t_, o["route_loop"])
                    return float(ground.height(q_xy[None, :])[0]) + q_agl
                xy, agl, tan, info = kin.route_xy(o["route_xy"], o["route_agl"], o["speed"], tt, o["route_loop"])
                t_lo = max(0.0, tt - hh)
                vz = 0.0 if info["finished"] else (z_at(tt + hh) - z_at(t_lo)) / (tt + hh - t_lo)
                vh = np.zeros(2) if info["finished"] else tan * o["speed"]
                o["vel"] = np.array([vh[0], vh[1], vz])
                o["route_info"] = info
                o["agl_now"] = agl
                z = float(ground.height(xy[None, :])[0]) + agl
            else:
                if o.get("path_xy") is not None:
                    # Along its road, turning back at the ends - and at a building: it stays where it
                    # was (arc length s of the last frame) and goes back the way it came.
                    xy, tan, s_now = kin.polyline_pingpong(o["path_xy"], o["path_s0"], o["path_v"], tt)
                    if frame > 0 and not ground.open_ground(xy[None, :])[0]:
                        o["path_v"] = -o["path_dir"] * o["speed"]
                        o["path_s0"] = o["path_s"] - o["path_v"] * tt
                        xy, tan, s_now = kin.polyline_pingpong(o["path_xy"], o["path_s0"], o["path_v"], tt)
                    total = float(np.linalg.norm(np.diff(o["path_xy"], axis=0), axis=1).sum())
                    fwd = (o["path_s0"] + o["path_v"] * tt) % (2 * total) <= total
                    o["path_s"] = s_now                                     # where, and which way s is going
                    o["path_dir"] = (1.0 if o["path_v"] >= 0 else -1.0) * (1.0 if fwd else -1.0)
                    o["vel"][:2] = tan * o["speed"]
                elif w and not o["mover"]:
                    h0 = math.radians(o["heading_deg"])
                    h = h0 + w * tt
                    xy = o["xy0"] + o["speed"] / w * np.array([math.cos(h0) - math.cos(h), math.sin(h) - math.sin(h0)])
                    o["vel"][:2] = [o["speed"] * math.sin(h), o["speed"] * math.cos(h)]
                else:
                    xy = o["xy0"] + o["vel"][:2] * tt
                if o["mover"] and o.get("path_xy") is None and frame > 0 and not ground.open_ground(xy[None, :])[0]:
                    o["vel"][:2] *= -1.0
                    o["xy0"] = o["pos"][:2] - o["vel"][:2] * tt
                    xy = o["pos"][:2]
                # The ground's slope along the motion, plus the target's own climb.
                gs = (float(ground.height((xy + o["vel"][:2] * hh)[None, :])[0])
                      - float(ground.height((xy - o["vel"][:2] * hh)[None, :])[0])) / (2 * hh)
                o["vel"][2] = o.get("climb", 0.0) + gs
                o["agl_now"] = o["center_agl"] + (0.0 if o["mover"] else o.get("climb", 0.0) * tt)
                z = float(ground.height(xy[None, :])[0]) + o["agl_now"]
            o["pos"] = np.array([xy[0], xy[1], z])
            att = kin.attitude(o["vel"], 0.0 if o.get("route_xy") is not None else w, bank=o.get("bank", False),
                               yaw_if_still=(o.get("att") or [math.radians(90.0 - o["heading_deg"])])[0])
            o["att"] = att
            o["obj"].orientation = att
            o["obj"].position = o["pos"].tolist()
            o["obj"].velocity = o["vel"].tolist()

    log(f"Carrier {fc / 1e9:.5f} GHz, {args.prb} PRB = {bw / 1e6:.2f} MHz, {n_sym} symbols "
        f"({cpi_s * 1e3:.1f} ms), panel {cfg['rows']}x{cfg['cols']} {cfg['tx_pattern']}, {len(txs)} gNB, "
        f"{len(tgt_idx)} targets, {len(mov_idx)} background movers, {n_frames} frames every {dt_frame:g} s"
        + (f", scattering S={args.scattering_coefficient:g} on {n_mat} materials" if n_mat else ""))

    stage("scene, targets, movers")
    # The static scene, traced once (targets at their first position, as absorbers).
    place(0)
    t1 = time.time()
    with gpu_turn():
        env_raw = path_arrays_raw(rs.solve_paths(scene, args.max_depth, sp, deterministic=True))   # repeats from the seed
    env_arr = path_arrays_np(env_raw, fc)
    del env_raw
    log(f"Traced the static scene in {time.time() - t1:.2f} s")

    # The leg scene for diffracted echoes: same city, no targets, gNB panels as transmitters, the
    # scattering points as dual-polarised isotropic receivers.
    legs_scene = load_scene(args.scene)
    legs_scene.frequency = fc
    rfmod.apply_scattering(legs_scene, args.scattering_coefficient)
    legs_scene.tx_array = panel
    legs_scene.rx_array = PlanarArray(num_rows=1, num_cols=1, pattern="iso", polarization="VH")
    for t in txs:
        legs_scene.add(Transmitter(name="L-" + t["name"], position=t["position"], orientation=t["orientation"]))
    for t in txs:
        p = list(t["position"]); p[2] -= RX_DROP_M
        legs_scene.add(Transmitter(name="L-rx-" + t["name"], position=p, orientation=t["orientation"]))
    spst, st_ort, _v, sp_st, _p = sensing_geometry(scene)
    n_sp = len(sp_st)
    sp_owner = np.array([sidx_to_obj[int(s)] for s in sp_st])
    # RCSSolver keeps at most this many legs per scattering point. 1000 dropped real echo paths on
    # scene TEST (a reflection 10 dB under the line of sight); from 3000 up every path was kept.
    rcs_buffer = int(np.clip(5e6 / max(1, n_sp), 3000, 30000))
    log(f"RCSSolver leg buffer {rcs_buffer} per scattering point ({n_sp} points)")
    # Legs are traced per target (see merge_legs / LEG_PATH_CAP): receivers are added per trace.

    # Panels: element positions (panel frame) and the beams each side uses.
    pos_lcs = panel_positions(panel, lam)
    n_el = pos_lcs.shape[0]
    book = sd.dft_codebook(int(cfg["rows"]), int(cfg["cols"]))
    W = np.stack([sd.beam_weights(pos_lcs, d, lam) for d in book], axis=1)     # [el, beam]
    Rg = [rotation(t["orientation"]) for t in txs]
    two_d = int(cfg["rows"]) > 1 and int(cfg["cols"]) > 1

    # Pairs: every gNB alone, and every ordered pair of gNBs (both directions).
    pairs = [(i, i, "monostatic") for i in range(len(txs))]
    if not args.no_bistatic:
        pairs += [(i, j, "bistatic") for i in range(len(txs)) for j in range(len(txs)) if i != j]
    if args.tx_only:
        # A captured waveform belongs to one cell. Giving another gNB its samples would be made up.
        idx = next((i for i, t in enumerate(txs) if t["name"] == args.tx_only), None)
        if idx is None:
            sys.exit(f"{args.tx_only} is not a gNB of this scene")
        pairs = [p for p in pairs if p[0] == idx]

    # Clocks. Each gNB's timing and frequency error within its 3GPP limit; the specs give limits,
    # not distributions, so each is drawn uniformly inside its limit (or zero with --sync ideal).
    if args.sync == "spec":
        clk_t = rng_run.uniform(-SYNC_TIME_S, SYNC_TIME_S, len(txs))
        clk_f = rng_run.uniform(-SYNC_FREQ_PPM, SYNC_FREQ_PPM, len(txs)) * 1e-6 * fc
    else:
        clk_t = np.zeros(len(txs)); clk_f = np.zeros(len(txs))

    p_noise = sd.noise_power_w(args.scs, args.noise_figure_db)          # per subcarrier

    def p_re_of(ti):
        """Transmit power per resource element: the given EPRE (the gNB's own SSB power, or another
        named source), else the scene design's total power spread over the subcarriers."""
        if args.tx_epre_dbm is not None:
            return sd.dbm_to_w(args.tx_epre_dbm)
        return sd.dbm_to_w(txs[ti]["power_dbm"]) / n_sc
    sqnr = 10 ** ((6.02 * args.adc_bits + 1.76) / 10.0) if args.adc_bits > 0 else math.inf

    # Per pair, everything that does not change between frames.
    P = []
    for ti, ri, mode in pairs:
        mono = mode == "monostatic"
        tx_pos = np.asarray(txs[ti]["position"], float)
        rx_pos = np.asarray(txs[ri]["position"], float) - [0, 0, RX_DROP_M]
        ep = pair_paths(env_arr, ri, ti)
        direct = ~(ep["inter"] != NONE).any(axis=0)
        S_A, S_tau = ep["A"], ep["tau"]
        # The static clutter this pair receives (every static path but the direct one), per element pair
        # on average; and how much of it is diffuse scattering (the scene's S).
        g_p = np.mean(np.abs(S_A) ** 2, axis=(0, 1)) if S_A.size else np.zeros(0)
        is_diff = (ep["inter"] == DIFFUSE).any(axis=0) if S_A.size else np.zeros(0, bool)
        nd = np.where(~direct)[0] if S_A.size else np.zeros(0, int)
        top = nd[np.argsort(-g_p[nd])][:128] if nd.size else nd
        clutter = {"static_paths": [{"delay_s": float(S_tau[i]), "gain_db": round(float(10 * np.log10(g_p[i])), 2)}
                                    for i in top if g_p[i] > 0],
                   "paths": int((~direct).sum()), "diffuse_paths": int((is_diff & ~direct).sum()),
                   "gain": float(g_p[~direct].sum()), "diffuse_gain": float(g_p[is_diff & ~direct].sum()),
                   "direct_gain": float(g_p[direct].sum()),
                   "nearest_m": (float(sd.C * S_tau[~direct].min() * (0.5 if mono else 1.0)) if (~direct).any() else None)}
        leak = None
        if mono:
            # The traced panel-to-panel line goes; the element-by-element near-field coupling replaces
            # it (less any extra isolation). One "path" per element pair.
            S_A, S_tau = S_A[:, :, ~direct], S_tau[~direct]
            A_l, tau_l = nearfield_leakage(panel, Rg[ti], tx_pos, rx_pos, lam)
            A_l = A_l * 10 ** (-args.extra_isolation_db / 20.0)
            nr, nt = A_l.shape
            A_lp = np.zeros((nr, nt, nr * nt), complex)
            A_lp[np.repeat(np.arange(nr), nt), np.tile(np.arange(nt), nr), np.arange(nr * nt)] = A_l.ravel()
            S_A = np.concatenate([S_A, A_lp], axis=2)
            S_tau = np.concatenate([S_tau, tau_l.ravel()])
            leak = {"coupling_db": float(10 * np.log10(np.mean(np.abs(A_l) ** 2)))}
        # Static paths sorted into delay cells (one range cell each) - phase noise acts per delay.
        cellno = np.floor(S_tau * bw).astype(int)
        order = np.argsort(cellno, kind="stable")
        S_A, S_tau, cellno = S_A[:, :, order], S_tau[order], cellno[order]
        if S_tau.size:
            starts = np.r_[0, np.nonzero(np.diff(cellno))[0] + 1]
            ends = np.r_[starts[1:], S_tau.size]
            cell_tau = np.add.reduceat(S_tau, starts) / (ends - starts)
        else:
            starts = ends = np.zeros(0, int)
            cell_tau = np.zeros(0)
        # The static channel per element pair [rx_el, tx_el, subcarrier].
        Hst = np.zeros((n_el, n_el, n_sc), complex)
        for s0 in range(0, S_tau.size, 1024):
            ph = np.exp(-2j * np.pi * np.outer(S_tau[s0:s0 + 1024], freqs))
            Hst += (S_A[:, :, s0:s0 + 1024].reshape(n_el * n_el, -1) @ ph).reshape(n_el, n_el, n_sc)
        normF = np.sqrt((np.abs(S_A) ** 2).sum(axis=(0, 1)))
        tau_ref_ = float(S_tau[int(np.argmax(normF))]) if S_tau.size else 0.0
        # Which delay cells phase noise can make visible. A cell's power in any beam is at most
        # p_re (sum of its paths' Frobenius norms)^2 (|v^T A w| <= ||A||_F for unit-norm v, w); its
        # residue is that times the variance of its residual phase, estimated on three pilot
        # oscillators. Cells whose bound stays under 1e-4 of the noise per RE are left static,
        # and the sum of their bounds is reported.
        Hc_sel, sel_tau, pn_neglect = np.zeros((n_el, n_el, 0, n_sc), complex), np.zeros(0), 0.0
        Q, ici_c = np.zeros((n_el, 0, n_el, n_el), complex), np.zeros(0)
        if pn_on and S_tau.size:
            # Phase noise also moves power off each subcarrier (inter-carrier interference); from a
            # strong static return that acts as noise everywhere in the map. Its power in any beam w
            # on element r is w^H Q[r, cell] w, so the per-cell Gram matrices are kept, not the channels.
            ici_c = (np.array([float(sd.pn_ici_fraction(fc, t_useful, bw, pn_offset, tau=[tt_])[0]) for tt_ in cell_tau])
                     if mono else np.zeros(cell_tau.size))
            up = p_re_of(ti) * np.add.reduceat(normF, starts) ** 2
            pv = np.zeros(cell_tau.size)
            for pilot in range(3):
                rp = np.random.default_rng([int(args.seed), 99, pilot, ti])
                tg_, ph_ = sd.pn_generate(float(times.min()) - 2e-5, float(times.max()) + t_useful + 1e-6,
                                          t_useful / 8.0, fc, rp, pn_offset)
                late = sd.pn_symbol_phase(tg_, ph_, times, t_useful, delays=cell_tau)
                ref = sd.pn_symbol_phase(tg_, ph_, times, t_useful, delays=[0.0 if mono else tau_ref_])
                pv += np.var(late - ref, axis=1) / 3.0
            crit = up * pv
            keep_c = np.where(crit >= 1e-4 * p_noise)[0]
            pn_neglect = float(crit[np.setdiff1d(np.arange(cell_tau.size), keep_c)].sum() / p_noise)
            # Each cell's channel once: its Gram matrices for the ICI, and the channel itself where
            # its residual phase can show.
            Q = np.zeros((n_el, starts.size, n_el, n_el), complex)
            Hc_sel = np.zeros((n_el, n_el, keep_c.size, n_sc), complex)
            slot = {int(u): j for j, u in enumerate(keep_c)}
            for u in range(starts.size):
                sl = slice(starts[u], ends[u])
                Hu = (S_A[:, :, sl].reshape(n_el * n_el, -1)
                      @ np.exp(-2j * np.pi * np.outer(S_tau[sl], freqs))).reshape(n_el, n_el, n_sc)
                Q[:, u] = np.matmul(Hu.conj(), np.transpose(Hu, (0, 2, 1))) / n_sc
                if u in slot:
                    Hc_sel[:, :, slot[u], :] = Hu
            sel_tau = cell_tau[keep_c]
        log(f"{mode} {txs[ti]['name']} -> {txs[ri]['name']}: {S_tau.size} static paths in {starts.size} delay cells"
            + (f", {sel_tau.size} where phase noise can show (rest bounded at {pn_neglect:.2e} x noise)" if pn_on else ""))
        del S_A, normF
        # Beam combinations: (transmit beam, receive beam). Monostatic listens on its own beam.
        combos = ([(b, b) for b in range(W.shape[1])] if mono else
                  [(b, c) for b in range(W.shape[1]) for c in range(W.shape[1])])
        P.append({"ti": ti, "ri": ri, "mode": mode, "mono": mono, "tx_pos": tx_pos, "rx_pos": rx_pos,
                  "Hst": Hst, "Hc": Hc_sel, "cell_tau": sel_tau, "pn_neglect": pn_neglect,
                  "Q": Q, "ici_c": ici_c, "all_cell_tau": cell_tau,
                  "n_static": int(S_tau.size), "tau_ref": tau_ref_,
                  "leak": leak, "los": None if mono else bool(direct.any()), "combos": combos, "clutter": clutter,
                  "baseline_s": float(np.linalg.norm(rx_pos - tx_pos) / sd.C),
                  "delta_t": 0.0 if mono else float(clk_t[ti] - clk_t[ri]),
                  "delta_f": 0.0 if mono else float(clk_f[ti] - clk_f[ri]),
                  "frames": []})

    del env_arr                                   # the per-pair channels above are all that is needed
    stage("static scene trace and per-pair precompute")

    # Processing geometry: axes, windows, main lobes, CFAR windows - per kind (mono/bi).
    WD, WR = "blackmanharris", "hann"
    n_d = 2 * n_sym
    act_sym = mask.any(axis=1)
    hann_r = np.hanning(n_sc)
    wd_full, wr_full = sd._window(WD, n_sym), sd._window(WR, n_sc)
    wv_full = wd_full[:, None] * wr_full[None, :]

    def axes_for(mono):
        if X is not None:
            v_step = sd.velocity_resolution(fc, max(cpi_s, 1e-6)) / 2.0
            vg = np.arange(-75.0, 75.0 + v_step / 2, v_step) * (1.0 if mono else 2.0)
            delay = np.arange(n_sc) / (n_sc * args.scs)
            return {"velocity_mps": vg, "range_m": sd.C * delay * (0.5 if mono else 1.0)}
        rd0 = sd.range_doppler_map(np.zeros((n_sym, n_sc)), args.scs, t_sym, fc, bistatic=not mono, pad_doppler=2,
                                   window_doppler=WD, window_range=WR)
        return {"velocity_mps": rd0["velocity_mps"], "range_m": rd0["range_m"]}

    def process(y_grid, mono, remove_static, axes):
        """One component through the radar chain (linear): complex [doppler, range] map."""
        if X is not None:
            return masked_rd(y_grid, mask, times, args.scs, fc, not mono, axes["velocity_mps"], remove_static)["complex"]
        yy = y_grid - y_grid.mean(axis=0, keepdims=True) if remove_static else y_grid
        return np.fft.fftshift(np.fft.fft(np.fft.ifft(yy * wv_full, axis=1), n=n_d, axis=0), axes=0)

    def cell_value(y_grid, mono, di, rbin, axes):
        """process(y_grid, mono, True, axes)[di, rbin] for one cell, without the whole map."""
        kk = np.exp(2j * np.pi * np.arange(n_sc) * rbin / n_sc) / n_sc
        if X is not None:
            yy = np.where(mask, y_grid, 0)
            cnt = np.maximum(mask.sum(axis=0), 1)
            yy = np.where(mask, yy - (yy.sum(axis=0) / cnt)[None, :], 0)
            r = (yy[act_sym] * hann_r[None, :]) @ kk
            fd = -(2.0 if mono else 1.0) * axes["velocity_mps"][di] / lam
            return complex(np.exp(-2j * np.pi * fd * times[act_sym]) @ r)
        yy = y_grid - y_grid.mean(axis=0, keepdims=True)
        r = (yy * wv_full) @ kk
        return complex(np.exp(-2j * np.pi * np.arange(n_sym) * (di - n_d // 2) / n_d) @ r)

    def cell_values_all(vecs, cells, mono, axes):
        """cell_value for every row of vecs [element, RE] and every cell at once: [element, cell]."""
        nel, nc = vecs.shape[0], len(cells)
        g = np.zeros((nel, n_sym, n_sc), complex)
        g[:, re_n, re_k] = vecs
        kk = np.exp(2j * np.pi * np.outer(np.arange(n_sc), [rb for _, rb in cells]) / n_sc) / n_sc   # [K, cell]
        if X is not None:
            yy = np.where(mask[None], g, 0)
            cnt = np.maximum(mask.sum(axis=0), 1)
            yy = np.where(mask[None], yy - (yy.sum(axis=1) / cnt)[:, None, :], 0)
            xr = yy[:, act_sym, :] * hann_r[None, None, :]
            r = (xr.reshape(-1, n_sc) @ kk).reshape(nel, -1, nc)                 # [el, active symbol, cell]
            fd = np.array([-(2.0 if mono else 1.0) * axes["velocity_mps"][di] / lam for di, _ in cells])
            dk = np.exp(-2j * np.pi * np.outer(times[act_sym], fd))                # [active symbol, cell]
        else:
            yy = g - g.mean(axis=1, keepdims=True)
            r = ((yy * wv_full[None]).reshape(-1, n_sc) @ kk).reshape(nel, n_sym, nc)
            m = np.array([di - n_d // 2 for di, _ in cells])
            dk = np.exp(-2j * np.pi * np.outer(np.arange(n_sym), m) / n_d)
        return np.einsum("enc,nc->ec", r, dk)

    def main_lobes(mono, axes):
        """Main-lobe half-widths (map bins, and m / m/s) from this run's own point response, 8x
        oversampled so the window's nulls show between bins."""
        os_ = 8
        if X is not None:
            vg = axes["velocity_mps"]
            fine = np.linspace(vg[0], vg[-1], (vg.size - 1) * os_ + 1)
            prof_d = masked_rd(np.ones((n_sym, n_sc), complex), mask, times, args.scs, fc, not mono, fine, False)["power"][:, 0]
            prof_r = np.abs(np.fft.ifft(hann_r, n=n_sc * os_)) ** 2
        else:
            prof_d = np.abs(np.fft.fft(sd._window(WD, n_sym), n=n_d * os_)) ** 2
            prof_r = np.abs(np.fft.ifft(sd._window(WR, n_sc), n=n_sc * os_)) ** 2
        hw_d = sd.first_null_halfwidth(prof_d) / os_
        hw_r = sd.first_null_halfwidth(prof_r) / os_
        dv = abs(axes["velocity_mps"][1] - axes["velocity_mps"][0])
        dr = axes["range_m"][1] - axes["range_m"][0]
        return {"bins_d": hw_d, "bins_r": hw_r, "v": hw_d * dv, "r": hw_r * dr,
                "guard": (int(math.ceil(hw_d)), int(math.ceil(hw_r)))}

    AX = {m: axes_for(m) for m in (True, False)}
    ML = {m: main_lobes(m, AX[m]) for m in (True, False)}

    def cfar_neff(mono):
        """The CFAR training window's effective number of independent cells. The windows and the zero-padded
        Doppler FFT correlate neighbouring cells, so their mean varies more than that of N independent cells
        and alpha set from N gives more false alarms than asked for (measured on pure noise through this
        chain: 1.9x at Pfa 1e-4, 3.8x at 1e-6; with N_eff 1.1x)."""
        gd, gr = ML[mono]["guard"]
        Ld, Lr = 2 * (gd + 8) + 1, 2 * (gr + 8) + 1
        if X is not None:
            vg = AX[mono]["velocity_mps"]
            cd = sd.noise_corr_times(times[act_sym], abs(vg[1] - vg[0]) * (2.0 if mono else 1.0) / lam, Ld)
            cr = sd.noise_corr_dft(hann_r, n_sc, Lr)
        else:
            cd = sd.noise_corr_dft(sd._window(WD, n_sym), n_d, Ld)
            cr = sd.noise_corr_dft(sd._window(WR, n_sc), n_sc, Lr)
        return sd.cfar_effective_cells(cd, cr, ML[mono]["guard"], (8, 8))
    NEFF = {m: cfar_neff(m) for m in (True, False)}
    size = (manifest.get("bbox") or {}).get("size_m") or [500.0, 500.0]

    def grid_of(vec):
        g = np.zeros((n_sym, n_sc), complex)
        g[re_n, re_k] = vec
        return g

    tf_re = freqs[re_k]
    tt_re = times[re_n]
    rays, frame_times = [], []
    timing = {"rcs": 0.0, "legs": 0.0, "echoes": 0.0, "dsp": 0.0, "setup": time.time() - t0}
    pn_grid_dt = t_useful / 8.0
    ici_indep = float(sd.pn_ici_fraction(fc, t_useful, bw, pn_offset, independent=True)[0]) if pn_on else 0.0

    def nearest(axis, val):
        return int(np.argmin(np.abs(axis - val)))

    for frame in range(n_frames):
        tf = frame * dt_frame
        frame_times.append(tf)
        place(frame)
        if frame not in mine:                       # another process's frame: only the motion is kept up to date
            continue
        seed_f = int(args.seed) * 1000 + frame
        ta = time.time()
        stage("before frame")
        # Default generator: the deterministic one ran out of GPU memory with 25 background movers
        # (jit_malloc of 1 GiB failed, A4000 16 GB), so target echoes are not bit-for-bit repeatable.
        # Outside the GPU turn: the target trace holds ~350 MiB (measured), so runs side by side need not queue for it.
        tgt_raw = path_arrays_raw(RCSSolver()(scene, max_depth=max(1, min(args.max_depth, 3)), buffer_size_per_sp=rcs_buffer,
                                              synthetic_array=bool(args.synthetic_array), los=bool(args.los),
                                              specular_reflection=bool(args.specular), refraction=bool(args.refraction),
                                              seed=seed_f))
        tgt_arr = path_arrays_np(tgt_raw, fc)
        del tgt_raw
        tb = time.time()
        # Diffracted echoes: legs from every gNB panel to every scattering point.
        _s, st_ort, st_vel, _t, sp_xyz = sensing_geometry(scene)
        sp_vel = st_vel[sp_st]
        L = None
        n_legs_blocked = 0
        if args.max_depth >= 2:
            # One trace per target: with diffraction, PathSolver's legs to a receiver change with the
            # other receivers in the trace (measured), so each target's scattering points go alone.
            parts = []
            for o_i in np.unique(sp_owner):
                idx = np.where(sp_owner == o_i)[0]
                legs_scene.remove(list(legs_scene.receivers))
                legs_scene.add([Receiver(name=f"sp{s}", position=sp_xyz[s].tolist()) for s in idx])
                # Default generator: the deterministic one runs a 16 GB card out of memory at 2e7 rays.
                with gpu_turn():
                    lp = solve_legs(PathSolver, legs_scene, dict(
                        max_depth=max(1, min(args.max_depth, 3) - 1), los=bool(args.los),
                        specular_reflection=bool(args.specular), diffuse_reflection=bool(args.diffuse),
                        refraction=bool(args.refraction), diffraction=True, edge_diffraction=False,
                        synthetic_array=True, samples_per_src=max(int(args.samples_per_src), LEG_SAMPLES),
                        max_num_paths_per_src=max(int(args.max_paths_per_src), LEG_PATH_CAP)), seed_f)
                    raw_l = leg_arrays_raw(lp)
                    del lp
                parts.append((idx, leg_arrays_np(raw_l, fc)))
                del raw_l
            L = merge_legs(parts, n_sp)
            if n_obj > 1:
                # Other targets and movers shadow these legs, as their absorbing bodies shadow RCSSolver's.
                srcs = [np.asarray(t["position"], float) for t in txs] + \
                       [np.asarray(t["position"], float) - [0.0, 0.0, RX_DROP_M] for t in txs]
                boxes = [(j, np.asarray(objects[j]["pos"], float), rotation(objects[j]["att"]),
                          np.array([float(_np(c).ravel()[0]) for c in (objects[j]["obj"].lcs_half_extents.x,
                                                                         objects[j]["obj"].lcs_half_extents.y,
                                                                         objects[j]["obj"].lcs_half_extents.z)]))
                         for j in range(n_obj)]
                blocked = legs_blocked_by_others(L, sp_owner, sp_xyz, srcs, boxes)
                L["valid"] = L["valid"] & ~blocked
                n_legs_blocked = int(blocked.sum())
            else:
                n_legs_blocked = 0
        tc = time.time()
        timing["rcs"] += tb - ta
        timing["legs"] += tc - tb

        # Oscillators for this frame (one per gNB), over the interval plus the longest delay.
        pn = {}
        if pn_on:
            for g in range(len(txs)):
                pn[g] = sd.pn_generate(float(times.min()) - 2e-5, float(times.max()) + t_useful + 1e-6, pn_grid_dt, fc,
                                       np.random.default_rng([int(args.seed), frame, g, 7]), pn_offset)

        stage("echo traces (RCSSolver, legs) and oscillators")
        for pi_, PR in enumerate(P):
            tp0 = time.time()
            ti, ri, mono = PR["ti"], PR["ri"], PR["mono"]
            axes, ml = AX[mono], ML[mono]
            tx_pos, rx_pos = PR["tx_pos"], PR["rx_pos"]
            p_re = p_re_of(ti)
            amp = math.sqrt(p_re)
            # Echo paths of this frame: RCSSolver's, then the diffracted ones.
            tp = pair_paths(tgt_arr, ri, ti)
            sens = tp["inter"] == SENSING
            sidx = np.where(sens.any(axis=0), np.take_along_axis(tp["objs"], sens.argmax(axis=0)[None, :], 0)[0], -1)
            E_A, E_tau, E_dop = [tp["A"]], [tp["tau"]], [tp["doppler"]]
            E_own = [np.array([sidx_to_obj.get(int(o), -1) for o in sidx], int)]
            n_rcs = E_own[0].size
            de = None
            if L is not None:
                de = diffracted_echoes(L, ti, len(txs) + ri, sp_owner, sp_vel, spst, st_ort, sp_st, lam,
                                       max(1, min(args.max_depth, 3)), seed_f,
                                       n_draw=DIFFUSE_DRAWS if args.diffuse else 0,
                                       rng=np.random.default_rng([int(args.seed), frame, pi_, 23]),
                                       cell=(1.0 / (8.0 * bw), 1.0 / (8.0 * max(cpi_s, 1e-6))))
                if de is not None:
                    E_A.append(de["A"]); E_tau.append(de["tau"]); E_dop.append(de["doppler"]); E_own.append(de["owner"])
            timing["echoes"] += time.time() - tp0
            E_A = np.concatenate(E_A, axis=2); E_tau = np.concatenate(E_tau)
            E_dop = np.concatenate(E_dop); E_own = np.concatenate(E_own)
            E_src = np.r_[np.arange(n_rcs), -1 - np.arange(E_own.size - n_rcs)]   # >=0 RCSSolver index, <0 diffracted
            # Leave out echo paths no beam could ever lift to 1e-4 of the thermal noise: a path's
            # amplitude in any unit-norm beam pair is at most ||A||_F, and coherent integration over
            # every resource element multiplies its power by at most their number. The worst case of
            # everything left out adding in phase is reported.
            normA = np.sqrt((np.abs(E_A) ** 2).sum(axis=(0, 1)))
            vis = p_re * normA ** 2 * re_n.size >= 1e-4 * p_noise
            if os.environ.get("SKYLINE_SENSE_NO_PRUNE"):
                vis[:] = True                       # diagnostic: keep every path
            # Left-out paths land in their own range and Doppler cells: they add in phase only within
            # one cell. The worst cell bounds what they could show.
            pruned_bound = 0.0
            if (~vis).any():
                key = (np.floor(E_tau[~vis] * bw).astype(np.int64) * 100003
                       + np.floor(E_dop[~vis] * max(cpi_s, 1e-6)).astype(np.int64))
                _, inv = np.unique(key, return_inverse=True)
                pruned_bound = float(p_re * np.max(np.bincount(inv, weights=normA[~vis])) ** 2 * re_n.size / p_noise)
            n_pruned = int((~vis).sum())
            E_A, E_tau, E_dop, E_own, E_src = E_A[:, :, vis], E_tau[vis], E_dop[vis], E_own[vis], E_src[vis]
            n_diff = int((E_src < 0).sum())
            n_rcs_kept = int((E_src >= 0).sum())
            tau_ref = PR["tau_ref"]

            # Phase noise per path: what is left after range correlation (monostatic: one oscillator),
            # or after the receiver took the reference path's phase out (bistatic).
            def residual_pn(taus):
                if not pn_on or len(taus) == 0:
                    return np.zeros((len(taus), n_sym))
                tg, ph = pn[ti]
                late = sd.pn_symbol_phase(tg, ph, times, t_useful, delays=taus)
                ref = sd.pn_symbol_phase(tg, ph, times, t_useful, delays=[0.0 if mono else tau_ref])
                return late - ref

            psi_e = residual_pn(E_tau)
            psi_c = residual_pn(PR["cell_tau"])
            imp = np.ones(re_n.size, complex)
            if not mono:
                # Clock offsets and the common phase of two oscillators, on everything received.
                common = (sd.pn_symbol_phase(*pn[ti], times, t_useful, delays=[tau_ref])[0]
                          - sd.pn_symbol_phase(*pn[ri], times, t_useful, delays=[0.0])[0]) if pn_on else np.zeros(n_sym)
                imp = np.exp(1j * (-2 * np.pi * tf_re * PR["delta_t"] + 2 * np.pi * PR["delta_f"] * tt_re + common[re_n]))
            groups = {}
            for k in range(n_obj):
                sel = np.where(E_own == k)[0]
                if sel.size:
                    groups.setdefault("mover" if objects[k]["mover"] else k, []).extend(sel.tolist())
            groups = {kk: np.array(vv) for kk, vv in groups.items()}

            def echo_phases(sel):
                """exp(j phase) of these echo paths on the resource elements [path, RE]: delay, Doppler
                (scaled per subcarrier, f_D (1 + f/fc)) and the residual phase noise."""
                return np.exp(1j * (-2 * np.pi * np.outer(E_tau[sel], tf_re)
                                    + 2 * np.pi * E_dop[sel, None] * (1 + tf_re[None, :] / fc) * tt_re[None, :]
                                    + psi_e[sel][:, re_n]))

            def symbol_rows():
                """Modelled grid, symbols evenly spaced: yields (n, row [path, K], b [path]) with every
                echo path's phases on symbol n equal to row * b[:, None]. Row n is row n-1 times
                exp(j 2 pi f_D f t_sym / fc) - the same numbers as echo_phases without an exponential
                per RE; b holds the per-symbol Doppler and phase-noise term, applied by the caller to
                whichever side of its product is smaller."""
                row = np.exp(-2j * np.pi * np.outer(E_tau, freqs)).astype(np.complex64)
                step_k = np.exp(2j * np.pi * np.outer(E_dop / fc, freqs) * t_sym).astype(np.complex64)
                bt = np.exp(1j * (2 * np.pi * np.outer(E_dop, times) + psi_e)).astype(np.complex64)
                for n in range(n_sym):
                    if n:
                        row *= step_k
                    yield n, row, bt[:, n]

            def echo_grids(wt):
                """sum_p wt[r, p] x (echo path p on the resource elements), for every row r at once:
                one pass over the symbols and one matrix product per symbol for all beams and owners."""
                wt = np.asarray(wt, np.complex64)
                out = np.zeros((wt.shape[0], re_n.size), np.complex64)
                if E_tau.size == 0:
                    return out
                if X is not None:
                    step = max(1, int(2e7 // max(1, re_n.size)))
                    for c0 in range(0, E_tau.size, step):
                        ch = np.arange(c0, min(E_tau.size, c0 + step))
                        out += wt[:, ch] @ echo_phases(ch).astype(np.complex64)
                    return out
                out3 = out.reshape(wt.shape[0], n_sym, n_sc)
                for n, row, b in symbol_rows():
                    out3[:, n, :] = (wt * b[None, :]) @ row
                return out

            def echo_cell_values(cells):
                """For direction finding: process(echo path p x factor_j, MTI)[cell_j] for every path p
                and cell j - the per-path response at each detection cell, exactly as the chain makes
                it. factor_j (impairments and synchronisation of the cell's transmission) multiplies
                the received grid. Returns [path, cell]."""
                nc = len(cells)
                cv = np.zeros((E_tau.size, nc), complex)
                if E_tau.size == 0 or nc == 0:
                    return cv
                if X is not None:
                    cnt = np.maximum(mask.sum(axis=0), 1)
                    for j, (di, rb, fac) in enumerate(cells):
                        fd = -(2.0 if mono else 1.0) * axes["velocity_mps"][di] / lam
                        ker = hann_r[re_k] * np.exp(2j * np.pi * re_k * rb / n_sc) / n_sc * \
                            np.exp(-2j * np.pi * fd * tt_re)                       # per RE
                        dsum = np.zeros(n_sc, complex)                              # sum over symbols of the time kernel
                        np.add.at(dsum, re_k, np.exp(-2j * np.pi * fd * tt_re))
                        step = max(1, int(2e7 // max(1, re_n.size)))
                        for c0 in range(0, E_tau.size, step):
                            ch = np.arange(c0, min(E_tau.size, c0 + step))
                            ph = echo_phases(ch) * fac[None, :]
                            mean_k = np.zeros((ch.size, n_sc), complex)
                            for p_ in range(ch.size):
                                mean_k[p_] = np.bincount(re_k, weights=ph[p_].real, minlength=n_sc) / cnt \
                                    + 1j * np.bincount(re_k, weights=ph[p_].imag, minlength=n_sc) / cnt
                            cv[ch, j] = ph @ ker - mean_k @ (hann_r * np.exp(2j * np.pi * np.arange(n_sc) * rb / n_sc)
                                                             / n_sc * dsum)
                    return cv
                wd = sd._window(WD, n_sym)
                kk = np.arange(n_sc)
                facg = [grid_of(f) for _, _, f in cells]                           # factors on the grid
                ek = np.stack([sd._window(WR, n_sc) * np.exp(2j * np.pi * kk * rb / n_sc) / n_sc for _, rb, _ in cells], 1)
                m = np.array([di - n_d // 2 for di, _, _ in cells])
                s_sum = np.zeros((E_tau.size, nc), complex)
                for n, row, b in symbol_rows():
                    kn = (ek * np.stack([g[n] for g in facg], 1)).astype(np.complex64)   # [K, cell]
                    y = (row @ kn).astype(complex) * b[:, None]                      # [path, cell]
                    cv += y * (wd[n] * np.exp(-2j * np.pi * n * m / n_d))[None, :]
                    s_sum += y
                dsum = (wd[:, None] * np.exp(-2j * np.pi * np.outer(np.arange(n_sym), m) / n_d)).sum(axis=0)
                return cv - s_sum / n_sym * dsum[None, :]

            # Every beam combination's weight on every echo path, then all their grids in one pass.
            E_w = {b: np.einsum("rtp,t->rp", E_A, W[:, b]) for b in sorted({b for b, _ in PR["combos"]})}
            rowidx, wrows = {}, []
            for ci, (b, c) in enumerate(PR["combos"]):
                alpha = W[:, c] @ E_w[b]
                for kk, sel in groups.items():
                    wr = np.zeros(E_tau.size, complex)
                    wr[sel] = alpha[sel]
                    rowidx[(ci, kk)] = len(wrows)
                    wrows.append(wr)
            stage("echo paths, pruning, phase noise, weights")
            G = echo_grids(np.array(wrows)) if wrows else np.zeros((0, re_n.size), np.complex64)
            del wrows
            stage("echo grids, all beams")

            # Doppler of a speed on the map's axis: monostatic the axis is the range rate v (the path
            # changes at 2v), bistatic it is the path length's rate itself; f_D = -(dL/dt) f_c / c.
            fd_per_mps = -(2.0 if mono else 1.0) * fc / sd.C
            truths_geo = []
            for o in objects:
                T, v = o["pos"], o["vel"]
                ut, ur = (T - tx_pos) / np.linalg.norm(T - tx_pos), (T - rx_pos) / np.linalg.norm(T - rx_pos)
                # Monostatic: half the path out (transmit panel) and back (receive panel, 0.5 m lower).
                truths_geo.append((0.5 * float(np.linalg.norm(T - tx_pos) + np.linalg.norm(T - rx_pos)),
                                   0.5 * float(v @ ut + v @ ur)) if mono else
                                  (float(np.linalg.norm(T - tx_pos) + np.linalg.norm(T - rx_pos)), float(v @ ut + v @ ur)))

            reach = 1.2 * math.sqrt(size[0] ** 2 + size[1] ** 2
                                    + max([abs(o["pos"][2]) for o in objects] + [t["position"][2] for t in txs]) ** 2)
            reach_cells = axes["range_m"] <= reach * (1.0 if mono else 2.0)
            hd, hr = int(math.ceil(ml["bins_d"])), int(math.ceil(ml["bins_r"]))
            amb_m = [(g, sd.C / ((2.0 if mono else 1.0) * g * args.scs)) for g in combs]
            gd_, gr_ = ml["guard"]
            rng_c = np.random.default_rng([int(args.seed), frame, pi_, 11])
            summ = {}                 # (combo, target) -> what its own map shows
            corr_of = {}              # transmit beam -> the receiver's synchronisation factor
            _sub = {}
            all_dets = []
            sync_info = None
            img_mti, img_raw, img_raw_peak, n0_img = None, None, -1.0, None
            sweep_cands, ratio_img = [], None
            floor_info = None
            ncomb = len(PR["combos"])
            for bt in sorted({b for b, _ in PR["combos"]}):
                w = W[:, bt]
                _tp = time.time()
                h_el = np.einsum("rtk,t->rk", PR["Hst"], w)                     # static channel per element
                Hc_el = np.einsum("rtuk,t->ruk", PR["Hc"], w)                     # [el, cell, subcarrier]
                # Receiver noise per element: thermal + ADC (from that element's input) + phase-noise ICI.
                if X is not None:
                    p_in = p_re * n_sc * np.sum(np.abs(xn_re[None, :] * h_el[:, re_k]) ** 2, axis=1) / (n_sym * n_sc)
                else:
                    p_in = p_re * n_sc * np.mean(np.abs(h_el) ** 2, axis=1)
                q_el = p_in / sqnr / n_sc
                ici_el = np.zeros(n_el)
                ici_top = []
                if pn_on:
                    if mono and PR["ici_c"].size:
                        Pc = p_re * np.einsum("a,rcab,b->rc", w.conj(), PR["Q"], w).real   # [el, cell] per RE
                        per = Pc * PR["ici_c"][None, :]
                        ici_el = per.sum(axis=1)
                        for u in np.argsort(-per.mean(axis=0))[:3]:
                            ici_top.append({"range_m": round(float(PR["all_cell_tau"][u]) * sd.C / 2, 1),
                                            "return_dbm_per_re": round(float(sd.w_to_dbm(Pc[:, u].mean())), 1),
                                            "ici_dbm_per_re": round(float(sd.w_to_dbm(per[:, u].mean())), 1)})
                    elif not mono:
                        ici_el = (p_in / n_sc) * ici_indep
                _sub["pre: channel, ICI"] = _sub.get("pre: channel, ICI", 0.0) + time.time() - _tp; _tp = time.time()
                sig2 = p_noise + q_el + ici_el
                sc_el = np.sqrt(sig2 / 2)
                # Monostatic on the full grid listens on its own beam only: its noise is drawn as the beam's (exact in
                # distribution, 16x fewer draws); the elements' values at detections follow it (rest_cells).
                beam_only = fast and mono
                if beam_only:
                    v_b = W[:, bt]
                    a_var = float(np.sum(np.abs(v_b) ** 2 * sig2))
                    s_beam = math.sqrt(a_var / 2) * (rng_c.standard_normal(re_n.size) + 1j * rng_c.standard_normal(re_n.size))
                    nr_el = ni_el = None
                else:
                    nr_el = rng_c.standard_normal((n_el, re_n.size))
                    ni_el = rng_c.standard_normal((n_el, re_n.size))
                # What phase noise leaves of the static cells: sum_u (e^{j psi_u(n)} - 1) H_u(k).
                Em1 = np.exp(1j * psi_c) - 1.0 if PR["cell_tau"].size else None   # [cell, symbol]
                if fast:
                    # Modelled waveform, full grid: the per-element noise and clutter are only ever combined over the
                    # elements (a beam: noise_comb, clutter_comb) or read at a few detection cells (rest_cells), all
                    # linear - so the [element, RE] arrays are never formed.
                    noise_el = clutter_el = None
                else:
                    noise_el = sc_el[:, None] * (nr_el + 1j * ni_el) / xn_re[None, :]   # known-symbol division
                _sub["pre: noise"] = _sub.get("pre: noise", 0.0) + time.time() - _tp; _tp = time.time()
                if not fast:
                    clutter_el = h_el[:, re_k].copy()
                    if Em1 is not None:
                        clutter_el += np.einsum("ur,eur->er", Em1[:, re_n], Hc_el[:, :, re_k])

                def full_noise():          # noise_el on the full grid (self-check only; not for beam-only noise)
                    return sc_el[:, None] * (nr_el + 1j * ni_el)

                def full_clutter():        # clutter_el on the full grid (self-check only)
                    c_ = h_el[:, re_k].copy()
                    if Em1 is not None:
                        for r_ in range(n_el):
                            c_[r_] += (Em1.T @ Hc_el[r_]).reshape(-1)
                    return c_

                def noise_comb(v):
                    """v @ noise_el."""
                    if not fast:
                        return v @ noise_el
                    if beam_only:
                        if not np.allclose(v, v_b):
                            raise RuntimeError("monostatic beam noise asked for on another beam")
                        return s_beam
                    a_ = v * sc_el
                    return (a_.real @ nr_el - a_.imag @ ni_el) + 1j * (a_.imag @ nr_el + a_.real @ ni_el)

                def clutter_comb(v):
                    """v @ clutter_el."""
                    if not fast:
                        return v @ clutter_el
                    out_ = np.tile(v @ h_el, n_sym)
                    if Em1 is not None:
                        out_ += (Em1.T @ np.einsum("e,euk->uk", v, Hc_el)).reshape(-1)
                    return out_

                def rest_cells(cells):
                    """cell_values_all(rest_el, cells) for rest_el = (amp clutter_el imp + noise_el) corr, full grid:
                    the chain (clutter filter, windows, both DFTs) at those cells only is the functional
                    B_c[n, k] = wr[k] e^{j2pi k r_c/K}/K (wd[n] e^{-j2pi n m_c/N_d} - mean over n of the same), applied to
                    each part. [element, cell]"""
                    out_ = np.zeros((n_el, len(cells)), complex)
                    m_ = np.array([di - n_d // 2 for di, _ in cells])
                    rb_ = np.array([r for _, r in cells])
                    Bk = wr_full[:, None] * np.exp(2j * np.pi * np.outer(np.arange(n_sc), rb_) / n_sc) / n_sc
                    Bn = wd_full[:, None] * np.exp(-2j * np.pi * np.outer(np.arange(n_sym), m_) / n_d)
                    Bn = Bn - Bn.sum(axis=0, keepdims=True) / n_sym
                    f_c, f_n = amp * imp * corr, corr
                    if beam_only:
                        # n_e = beta_e s + r_e: the beam noise's own value at the cells, and the rest drawn jointly over
                        # elements and cells (K separable: corr is 1 on a monostatic grid).
                        if not np.all(corr == 1):
                            raise RuntimeError("monostatic grid with a synchronisation factor")
                        nc_ = len(cells)
                        zs = np.einsum("nc,nc->c", Bn, s_beam.reshape(n_sym, n_sc) @ Bk)
                        beta = sig2 * v_b.conj() / a_var
                        dv = sig2 * v_b.conj()
                        Cr = np.diag(sig2).astype(complex) - np.outer(dv, dv.conj()) / a_var
                        Kc = (Bn.T @ Bn.conj()) * (Bk.T @ Bk.conj())
                        Wn = (rng_c.standard_normal((n_el, nc_)) + 1j * rng_c.standard_normal((n_el, nc_))) / math.sqrt(2)
                        out_ += beta[:, None] * zs[None, :] + psd_root(Cr) @ Wn @ psd_root(Kc).T
                    for c0 in range(0, len(cells), 8):
                        sl = slice(c0, c0 + 8)
                        B = (Bn[:, None, sl] * Bk[None, :, sl]).reshape(n_sym * n_sc, -1)        # [RE, cell]
                        if beam_only:
                            zn = 0.0
                        else:
                            Fn = f_n[:, None] * B
                            Fr, Fi = np.ascontiguousarray(Fn.real), np.ascontiguousarray(Fn.imag)
                            zn = ((nr_el @ Fr - ni_el @ Fi) + 1j * (nr_el @ Fi + ni_el @ Fr)) * sc_el[:, None]
                        Fc3 = (f_c[:, None] * B).reshape(n_sym, n_sc, -1)
                        zc = h_el @ Fc3.sum(axis=0)
                        if Em1 is not None:
                            zc = zc + np.einsum("euk,ukc->ec", Hc_el, np.einsum("un,nkc->ukc", Em1, Fc3))
                        out_[:, sl] += zc + zn
                    return out_
                if floor_info is None:
                    floor_info = {"sigma2": float(np.mean(sig2)), "parts": (p_noise, float(np.mean(q_el)), float(np.mean(ici_el))),
                                  "cells": int(PR["cell_tau"].size), "neglected": PR["pn_neglect"], "ici_top": ici_top}
                # Bistatic synchronisation, once per transmission, on the receive beam that hears the
                # direct path best - delay, frequency and common phase, from the strongest return.
                _sub["pre: clutter"] = _sub.get("pre: clutter", 0.0) + time.time() - _tp; _tp = time.time()
                corr = np.ones(re_n.size, complex)
                if not mono:
                    c_star = max([c for b, c in PR["combos"] if b == bt],
                                 key=lambda c: float(np.sum(np.abs(W[:, c] @ h_el) ** 2)))
                    vs = W[:, c_star]
                    ci_star = PR["combos"].index((bt, c_star))
                    echo_star = sum((G[rowidx[(ci_star, kk)]].astype(complex) for kk in groups), np.zeros(re_n.size, complex))
                    y_star = (amp * (echo_star + clutter_comb(vs)) * imp + noise_comb(vs))
                    prof = np.fft.ifft(grid_of(y_star), axis=1)
                    pdp = np.mean(np.abs(prof[act_sym]) ** 2, axis=0)
                    dstar = int(np.argmax(pdp))
                    lv = [math.log(max(float(pdp[(dstar + j) % n_sc]), 1e-300)) for j in (-1, 0, 1)]
                    den = lv[0] - 2 * lv[1] + lv[2]
                    frac = 0.0 if den == 0 else float(np.clip(0.5 * (lv[0] - lv[2]) / den, -0.5, 0.5))
                    tau_meas = (dstar + frac) / (n_sc * args.scs)
                    if tau_meas > 0.5 / args.scs:
                        tau_meas -= 1.0 / args.scs                               # the delay axis wraps
                    d_hat = tau_meas - PR["baseline_s"]
                    th = np.where(act_sym, np.angle(prof[:, dstar]), 0.0)
                    corr = np.exp(-1j * th[re_n]) * np.exp(2j * np.pi * tf_re * d_hat)
                    if sync_info is None:
                        sync_info = {"time_error_true_us": round(PR["delta_t"] * 1e6, 3),
                                     "freq_error_true_hz": round(PR["delta_f"], 1),
                                     "time_estimate_us": round(d_hat * 1e6, 3),
                                     "range_bias_m": round(sd.C * (d_hat - PR["delta_t"]), 2),
                                     "reference_excess_m": round(sd.C * (tau_ref - PR["baseline_s"]), 2),
                                     "direct_path_traced": PR["los"]}
                corr_of[bt] = corr
                _sub["pre: sync"] = _sub.get("pre: sync", 0.0) + time.time() - _tp; _tp = time.time()
                rest_el = None                                                   # per element, all but the echoes
                for ci, (b, c) in enumerate(PR["combos"]):
                    if b != bt:
                        continue
                    v_rx = W[:, c]
                    _tp = time.time()
                    comps = {kk: amp * G[rowidx[(ci, kk)]].astype(complex) * imp * corr for kk in groups}
                    comps["clutter"] = amp * clutter_comb(v_rx) * imp * corr
                    comps["noise"] = noise_comb(v_rx) * corr
                    if fast and not beam_only and SELFCHECK and bt == min(b_ for b_, _ in PR["combos"]):
                        _fc, _fn = v_rx @ full_clutter(), v_rx @ full_noise()
                        log(f"self-check: beam clutter / noise, combined vs per element: max relative difference "
                            f"{float(np.max(np.abs(clutter_comb(v_rx) - _fc)) / max(np.max(np.abs(_fc)), 1e-300)):.2e} / "
                            f"{float(np.max(np.abs(noise_comb(v_rx) - _fn)) / max(np.max(np.abs(_fn)), 1e-300)):.2e}")
                    _sub["comps"] = _sub.get("comps", 0.0) + time.time() - _tp
                    _tb = time.time()
                    M, Rw = {}, {}
                    for kk, vec in comps.items():
                        g = grid_of(vec)
                        M[kk] = process(g, mono, True, axes)
                        if kk != "clutter" or frame == 0:
                            Rw[kk] = process(g, mono, False, axes)
                    total = sum(M.values())
                    power = np.abs(total) ** 2
                    n0 = float(np.mean(np.abs(M["noise"][:, reach_cells]) ** 2))
                    n0_raw = float(np.mean(np.abs(Rw["noise"][:, reach_cells]) ** 2))
                    _sub["maps"] = _sub.get("maps", 0.0) + time.time() - _tb; _tb = time.time()
                    cf = sd.ca_cfar_2d(power, guard=ml["guard"], train=(8, 8), pfa=args.pfa, censor=1, n_eff=NEFF[mono])
                    cf["mask"] &= reach_cells[None, :]
                    rdm = {"power": power, "range_m": axes["range_m"], "velocity_mps": axes["velocity_mps"]}
                    _sub["cfar"] = _sub.get("cfar", 0.0) + time.time() - _tb; _tb = time.time()
                    dets = sd.detections(rdm, cf["mask"], np.full_like(power, n0), max_targets=MAX_DETS)
                    # Threshold sweep: every local maximum whose CFAR statistic (power over the background
                    # estimate) clears the loosest swept threshold, so other false-alarm rates can be applied
                    # after the run without recomputing the maps.
                    ratio = power / np.maximum(cf["noise"], 1e-300)
                    a_lo = sd.ca_cfar_alpha(NEFF[mono], SWEEP_PFA[0])
                    for c_ in sd.detections(rdm, (ratio > a_lo) & reach_cells[None, :], np.full_like(power, n0), max_targets=400):
                        c_["ratio"] = float(ratio[c_["doppler_bin"], c_["range_bin"]])
                        sweep_cands.append(c_)
                    if frame == 0:
                        ratio_img = ratio if ratio_img is None else np.maximum(ratio_img, ratio)
                    for d in dets:
                        # Peak-to-background ratio: the peak's power over the CA-CFAR's own estimate of the
                        # background around it (the mean of its training cells, after censoring).
                        bg_ = float(cf["noise"][d["doppler_bin"], d["range_bin"]])
                        d["pbr_db"] = round(10 * math.log10(d["power"] / bg_), 2) if bg_ > 0 and d["power"] > 0 else None
                    _sub["detections"] = _sub.get("detections", 0.0) + time.time() - _tb; _tb = time.time()
                    # Each target's own map in this beam, read at its own cell (inside its main lobe).
                    for k in tgt_idx:
                        if k not in M:
                            continue
                        rr, vv_ = truths_geo[k]
                        di0, ri0 = nearest(axes["velocity_mps"], vv_), nearest(axes["range_m"], rr)
                        Mk = np.abs(M[k]) ** 2
                        rows_d = [(di0 + j) % Mk.shape[0] for j in range(-hd, hd + 1)]
                        cols_r = [x for x in range(ri0 - hr, ri0 + hr + 1) if 0 <= x < Mk.shape[1]]
                        sub = Mk[np.ix_(rows_d, cols_r)]
                        a_, b_ = np.unravel_index(int(np.argmax(sub)), sub.shape)
                        cell_ = (rows_d[a_], cols_r[b_])
                        gmax = np.unravel_index(int(np.argmax(Mk)), Mk.shape)
                        raw = np.abs(Rw[k]) ** 2
                        # who raised the threshold around it: power of each other component in the
                        # CFAR training ring
                        ring_d = [(cell_[0] + j) % Mk.shape[0] for j in range(-(gd_ + 8), gd_ + 9) if abs(j) > gd_]
                        ring_r = [x for x in range(cell_[1] - (gr_ + 8), cell_[1] + gr_ + 9) if 0 <= x < Mk.shape[1]]
                        ring = {kk: float(np.mean(np.abs(M[kk][np.ix_(ring_d, ring_r)]) ** 2))
                                for kk in M if kk != "noise"}
                        summ[(ci, k)] = {"cell": cell_, "snr": float(Mk[cell_] / n0), "pt": float(Mk[cell_]), "n0": n0,
                                         "gmax": gmax, "gsnr": float(Mk[gmax] / n0),
                                         "raw_snr": float(np.max(raw[np.ix_(rows_d, cols_r)]) / n0_raw),
                                         "alpha": float(cf["alpha"]), "thr": float(cf["threshold"][cell_]),
                                         "realized": float(power[cell_]), "ring": ring}
                    _sub["target maps"] = _sub.get("target maps", 0.0) + time.time() - _tb; _tb = time.time()
                    for d in dets:
                        d["combo"] = ci
                        d["at"] = {kk: float(np.abs(M[kk][d["doppler_bin"], d["range_bin"]]) ** 2) for kk in M}
                    # Direction at each detection: the receive elements' clutter residue and noise at
                    # its cell now; the echoes' part after the merge (echo_cell_values).
                    if n_el > 1 and dets:
                        cells_ = [(d["doppler_bin"], d["range_bin"]) for d in dets]
                        if fast:
                            zr = rest_cells(cells_)
                        else:
                            if rest_el is None:
                                rest_el = (amp * clutter_el * imp[None, :] + noise_el) * corr[None, :]
                            zr = cell_values_all(rest_el, cells_, mono, axes)
                        if SELFCHECK and not beam_only:
                            full_rest = rest_el if not fast else (amp * full_clutter() * imp[None, :] + full_noise()) * corr[None, :]
                            d0 = dets[0]
                            z1 = np.array([cell_value(grid_of(full_rest[r_]), mono, d0["doppler_bin"], d0["range_bin"], axes)
                                           for r_ in range(n_el)])
                            log(f"self-check: residue values, all-at-once vs one by one: max relative difference "
                                f"{float(np.max(np.abs(zr[:, 0] - z1)) / max(np.max(np.abs(z1)), 1e-300)):.2e}")
                        for j, d in enumerate(dets):
                            d["_bt"] = bt
                            d["_z_rest"] = zr[:, j]
                    _sub["direction rest"] = _sub.get("direction rest", 0.0) + time.time() - _tb; _tb = time.time()
                    all_dets += dets
                    if frame == 0:
                        n0_img = n0 if n0_img is None else n0_img
                        img_mti = power if img_mti is None else np.maximum(img_mti, power)
                        rawp = np.abs(sum(Rw.values())) ** 2
                        if float(rawp.max()) > img_raw_peak:
                            img_raw, img_raw_peak = rawp, float(rawp.max())
                    del M, Rw, comps

            if os.environ.get("SKYLINE_SENSE_TIMING"):
                log("  [timing] inside beams: " + ", ".join(f"{k} {v:.1f} s" for k, v in _sub.items()))
            stage("beams: noise, sync, maps, CFAR, per-target maps")
            # Merge detections across beams: one return seen on neighbouring beams is one detection.
            merged = []
            for d in sorted(all_dets, key=lambda d: -d["snr_db"]):
                if all(abs(d["range_m"] - m["range_m"]) > ml["r"] or abs(d["velocity_mps"] - m["velocity_mps"]) > ml["v"]
                       for m in merged):
                    merged.append(d)
            merged = merged[:MAX_DETS]
            for d in merged:
                d["doppler_hz"] = round(fd_per_mps * d["velocity_mps"], 2)
            todo = [d for d in merged if "_z_rest" in d]
            if todo:
                cv = echo_cell_values([(d["doppler_bin"], d["range_bin"], imp * corr_of[d["_bt"]]) for d in todo])
                for j, d in enumerate(todo):
                    z = amp * (E_w[d["_bt"]] @ cv[:, j]) + d["_z_rest"]
                    if os.environ.get("SKYLINE_SENSE_SELFCHECK") and j < 3:
                        # The same values the slow way: every element's whole echo grid, processed.
                        full = echo_grids(E_w[d["_bt"]]).astype(complex) * (imp * corr_of[d["_bt"]])[None, :] * amp
                        z_full = np.array([cell_value(grid_of(full[r_]), mono, d["doppler_bin"], d["range_bin"], axes)
                                           for r_ in range(n_el)]) + d["_z_rest"]
                        log(f"self-check: direction-finding values, cell-wise vs whole-grid: max relative "
                            f"difference {float(np.max(np.abs(z - z_full)) / max(np.max(np.abs(z_full)), 1e-300)):.2e}")
                    ds = sd.direction_scan(z, pos_lcs, lam, grid=0.1)
                    if ds.get("spectrum") is not None:
                        d["angle"] = {**ds["spectrum"], "peak_uv": [ds["u"], ds["v"]],
                                      "cuts": sd.angle_cuts(z, pos_lcs, lam, ds["u"], ds["v"])}
                    if ds["u"] is not None:
                        d["u"] = round(ds["u"], 4)
                    if ds["dir_lcs"] is None and ds["u"] is not None:
                        # one row: a cone; the bearing it gives holds only for a target level with the panel
                        yaw_ccw = math.degrees(math.atan2(Rg[ri][1, 0], Rg[ri][0, 0]))
                        d["bearing_if_level_deg"] = round((90.0 - yaw_ccw - math.degrees(math.asin(
                            max(-1.0, min(1.0, ds["u"]))))) % 360.0, 1)
                    if ds["dir_lcs"] is not None:
                        u_w = Rg[ri] @ ds["dir_lcs"]
                        pos = sd.bistatic_position(tx_pos, rx_pos, d["range_m"] * (2.0 if mono else 1.0), u_w)
                        d["elevation_deg"] = round(math.degrees(math.asin(max(-1.0, min(1.0, float(u_w[2]))))), 1)
                        d["bearing_deg"] = round(math.degrees(math.atan2(u_w[0], u_w[1])) % 360.0, 1)
                        if pos is not None:
                            d["enu_m"] = [round(float(q), 2) for q in pos]
                            d["lonlat"] = to_lonlat(float(pos[0]), float(pos[1]), lon0, lat0)
                            d["height_m"] = round(float(pos[2] - ground.height(pos[None, :2])[0]), 1)
            for d in all_dets:
                d.pop("_z_rest", None)
                d.pop("_bt", None)
            # What a detection without a position does say: its range from the gNB (a ring) or,
            # bistatic, its path length (an ellipse with the two gNBs as foci), drawn at ground level.
            for d in merged:
                if "lonlat" in d:
                    continue
                L_m = d["range_m"] * (2.0 if mono else 1.0)
                c2 = (tx_pos[:2] + rx_pos[:2]) / 2.0
                f = np.linalg.norm(rx_pos[:2] - tx_pos[:2]) / 2.0
                a_ = L_m / 2.0
                if a_ <= f:
                    continue
                b_ = math.sqrt(a_ * a_ - f * f)
                ang = math.atan2(rx_pos[1] - tx_pos[1], rx_pos[0] - tx_pos[0]) if f > 0 else 0.0
                t_ = np.linspace(0, 2 * np.pi, 73)
                xe = c2[0] + a_ * np.cos(t_) * math.cos(ang) - b_ * np.sin(t_) * math.sin(ang)
                ye = c2[1] + a_ * np.cos(t_) * math.sin(ang) + b_ * np.sin(t_) * math.cos(ang)
                d["ring_lonlat"] = [to_lonlat(float(x), float(y), lon0, lat0) for x, y in zip(xe, ye)]

            # Match detections to the truth: targets first, then movers; inside the main lobe.
            def match(idx_list, pool):
                if not idx_list or not pool:
                    return []
                cost = np.zeros((len(idx_list), len(pool)))
                ok = np.zeros_like(cost, bool)
                for a_, k in enumerate(idx_list):
                    rr, vv_ = truths_geo[k]
                    for b_, d in enumerate(pool):
                        dr_, dv_ = (d["range_m"] - rr) / ml["r"], (d["velocity_mps"] - vv_) / ml["v"]
                        cost[a_, b_] = math.hypot(dr_, dv_)
                        ok[a_, b_] = abs(dr_) <= 1.0 and abs(dv_) <= 1.0
                        if ok[a_, b_] and "enu_m" in d:
                            # A 2-D panel also says where: inside the main lobe in angle too. The
                            # first null of an N-element half-wavelength line is 2/N in sine-space,
                            # so across the beam the lobe is (distance from the rx) x 2/N.
                            dist_rx = float(np.linalg.norm(objects[k]["pos"] - rx_pos))
                            lobe = math.hypot(ml["r"], dist_rx * 2.0 / min(int(cfg["rows"]), int(cfg["cols"])))
                            ok[a_, b_] = float(np.linalg.norm(np.asarray(d["enu_m"]) - objects[k]["pos"])) <= lobe
                return [(idx_list[a_], b_) for a_, b_ in sd.assign(cost, ok)]

            m_t = match(tgt_idx, merged)
            det_of = {k: b for k, b in m_t}
            for k, b in m_t:
                merged[b]["target"] = objects[k]["name"]
            rest = [d for d in merged if not d.get("target")]
            for k, b in match(mov_idx, rest):
                rest[b]["mover"] = objects[k]["name"]

            # The same frame at every swept false-alarm rate: the candidates over that threshold, merged across
            # beams and capped as the run does, matched to the truth in range and speed.
            swp = {"detected": [], "false_alarms": [], "detections": [], "frame1": []}
            for pf_ in SWEEP_PFA:
                a_ = sd.ca_cfar_alpha(NEFF[mono], pf_)
                mg = []
                for c_ in sorted((c_ for c_ in sweep_cands if c_["ratio"] > a_), key=lambda c_: -c_["snr_db"]):
                    if all(abs(c_["range_m"] - m_["range_m"]) > ml["r"] or abs(c_["velocity_mps"] - m_["velocity_mps"]) > ml["v"]
                           for m_ in mg):
                        mg.append(c_)
                        if len(mg) >= MAX_DETS:
                            break
                tg = {b_: objects[k]["name"] for k, b_ in match(tgt_idx, mg)}
                rest_ = [j for j in range(len(mg)) if j not in tg]
                mv = {rest_[b_] for _, b_ in match(mov_idx, [mg[j] for j in rest_])}
                swp["detected"].append(len(tg))
                swp["false_alarms"].append(len(mg) - len(tg) - len(mv))
                swp["detections"].append(len(mg))
                if frame == 0:
                    swp["frame1"].append([{"range_m": round(c_["range_m"], 2), "velocity_mps": round(c_["velocity_mps"], 3),
                                          "doppler_hz": round(fd_per_mps * c_["velocity_mps"], 1),
                                          "snr_db": round(c_["snr_db"], 1), "cfar_db": round(10 * math.log10(c_["ratio"]), 2),
                                          "target": tg.get(j), "mover": j in mv} for j, c_ in enumerate(mg)])

            stage("merge, direction finding, matching")
            # The matched target's true direction in the angle view (the receive panel's u, v).
            for d in merged:
                if d.get("target") and "angle" in d:
                    k_t = next(j for j in range(n_obj) if objects[j]["name"] == d["target"])
                    u_l = Rg[ri].T @ ((objects[k_t]["pos"] - rx_pos) / np.linalg.norm(objects[k_t]["pos"] - rx_pos))
                    d["angle"]["truth_uv"] = [round(float(u_l[1]), 4), round(float(u_l[2]), 4)]
                    d["angle"].update(sd.angle_errors(u_l, d["angle"]["peak_uv"]))

            def ray_points(p_):
                """Echo path p_ through its bounces: points (ENU, from the transmit panel to the receive
                panel) and what happened at each (KIND; 'target' at the scattering point)."""
                pts, kinds = [tx_pos.tolist()], []
                if E_src[p_] >= 0:
                    for dpt in range(tp["inter"].shape[0]):
                        code = int(tp["inter"][dpt, E_src[p_]])
                        if code == NONE:
                            break
                        pts.append(tp["vert"][dpt, E_src[p_]].tolist())
                        kinds.append(KIND.get(code, "other"))
                else:
                    j = -1 - int(E_src[p_])
                    s, p1, q1 = int(de["sp"][j]), int(de["p"][j]), int(de["q"][j])
                    lti, lri = ti, len(txs) + ri
                    for dpt in range(L["inter"].shape[0]):
                        code = int(L["inter"][dpt, s, lti, p1])
                        if code == NONE:
                            break
                        pts.append(L["vert"][dpt, s, lti, p1].tolist()); kinds.append(KIND.get(code, "other"))
                    pts.append(sp_xyz[s].tolist()); kinds.append("target")
                    back = []
                    for dpt in range(L["inter"].shape[0]):
                        code = int(L["inter"][dpt, s, lri, q1])
                        if code == NONE:
                            break
                        back.append((L["vert"][dpt, s, lri, q1].tolist(), KIND.get(code, "other")))
                    for q_, kd in reversed(back):
                        pts.append(q_); kinds.append(kd)
                pts.append(rx_pos.tolist())
                return pts, kinds

            def path_kind(p_):
                """line of sight / reflection / diffraction / diffuse, from the codes (no points)."""
                if E_src[p_] >= 0:
                    codes = {int(x) for x in tp["inter"][:, E_src[p_]]} - {NONE, SENSING}
                else:
                    j = -1 - int(E_src[p_])
                    s, p1, q1 = int(de["sp"][j]), int(de["p"][j]), int(de["q"][j])
                    lri = len(txs) + ri
                    codes = ({int(x) for x in L["inter"][:, s, ti, p1]} | {int(x) for x in L["inter"][:, s, lri, q1]}) - {NONE}
                if DIFFRACTION in codes:
                    return "diffraction"
                if DIFFUSE in codes:
                    return "diffuse"
                return "reflection" if codes else "line of sight"

            pw_el = (np.abs(E_A) ** 2).mean(axis=(0, 1)) if E_tau.size else np.zeros(0)   # per element pair

            def echo_summary(k):
                """What made target k's echo: its paths' power by kind, and the strongest through their
                bounces (in the map's ray format). Powers per element pair, before beams."""
                sel = np.where(E_own == k)[0]
                if sel.size == 0:
                    return None
                pw = pw_el[sel]
                tot = float(pw.sum())
                kinds_k = [path_kind(int(p_)) for p_ in sel]
                by = {}
                for kd, w_ in zip(kinds_k, pw):
                    e_ = by.setdefault(kd, {"paths": 0, "share": 0.0})
                    e_["paths"] += 1
                    e_["share"] += float(w_) / tot if tot else 0.0
                for e_ in by.values():
                    e_["share"] = round(e_["share"], 4)
                paths = []
                for n_ in np.argsort(-pw)[:8]:
                    p_ = int(sel[n_])
                    pts, kinds = ray_points(p_)
                    paths.append({"points": [[round(cc, 2) for cc in q] for q in pts], "kinds": kinds,
                                  "kind": kinds_k[n_], "share": round(float(pw[n_]) / tot, 4) if tot else 0.0,
                                  "gain_db": round(10 * math.log10(float(pw[n_])), 1) if pw[n_] > 0 else None,
                                  "delay_s": float(E_tau[p_]), "path_m": round(float(E_tau[p_]) * sd.C, 2),
                                  "doppler_hz": round(float(E_dop[p_]), 2), "tx": txs[ti]["name"], "mode": PR["mode"],
                                  "diffracted": bool(E_src[p_] < 0)})
                return {"paths_total": int(sel.size), "gain_db": round(10 * math.log10(tot), 2) if tot > 0 else None,
                        "by_kind": by, "paths": paths}

            _kern = {}

            def snr_budget(k, ci, s_):
                """Target k's SNR in beam combination ci as a product of independent terms - transmit power,
                two-way spreading for the direct geometry, echo strength over it (the RCS seen plus
                multipath), beam gain, coherent processing gain, straddle / clutter filter / path phases
                (the closed-form point responses of sense_coverage.exact_points, which equal the run's
                processing), noise - and that product set against the run's own SNR."""
                if X is not None:
                    return {"available": False, "why": "a captured waveform is processed with its own resource-element "
                                                       "mask; the budget is for the modelled grid"}
                import sense_coverage as SC
                if not _kern:
                    _kern.update(SC._rd_kernels(n_sym, n_sc, args.scs, t_sym))
                K_ = _kern
                sel = np.where(E_own == k)[0]
                b, c = PR["combos"][ci]
                A = E_A[:, :, sel]
                g_echo = float(pw_el[sel].sum())
                alpha = W[:, c] @ np.einsum("rtp,t->rp", A, W[:, b])
                g_beam = float(np.sum(np.abs(alpha) ** 2))
                row_d, col_r = s_["cell"]
                tau_c = col_r * K_["tau_bin"]
                nu_c = (row_d - n_d // 2) / (n_d * t_sym)
                fd = E_dop[sel]
                Rk = SC._R(K_, tau_c - E_tau[sel])
                Dk = SC._D(K_, nu_c - fd) - SC._tone_mean(K_, fd) * SC._D(K_, nu_c)
                resp = complex(np.sum(alpha * Rk * Dk))
                peak = float(abs(SC._R(K_, 0.0) * SC._D(K_, 0.0)) ** 2)
                sig2 = float(floor_info["sigma2"])
                T_ = objects[k]["pos"]
                d1, d2 = float(np.linalg.norm(T_ - tx_pos)), float(np.linalg.norm(T_ - rx_pos))
                s_fs = lam ** 2 / ((4 * math.pi) ** 3 * d1 ** 2 * d2 ** 2)
                # The element pattern of both ends, for the direct geometry: the trace applies it to every path.
                g_tx, off_tx = element_gain(panel, txs[ti]["orientation"], tx_pos, T_)
                g_rx, off_rx = element_gain(panel, txs[PR["ri"]]["orientation"], rx_pos, T_)
                g_el = g_tx * g_rx
                db = lambda x: 10 * math.log10(max(x, 1e-300))           # noqa: E731
                p_re_k = p_re_of(ti)
                terms = [
                    {"term": "Transmit power per resource element", "db": db(p_re_k) + 30, "unit": "dBm"},
                    {"term": "Two-way spreading, direct geometry: lambda^2 / ((4 pi)^3 d1^2 d2^2)", "db": db(s_fs),
                     "detail": f"d1 {d1:.1f} m, d2 {d2:.1f} m"},
                    {"term": "Antenna element pattern, out and back (TR 38.901 Table 7.3-1)", "db": db(g_el),
                     "detail": f"{off_tx:.0f}° off the transmit panel's boresight, {off_rx:.0f}° off the receive panel's"},
                    {"term": "Echo over that: the RCS seen, plus multipath", "db": db(g_echo / (s_fs * g_el)), "unit": "dBsm"},
                    {"term": "Beam gain (transmit and receive beams)", "db": db(g_beam / g_echo) if g_echo > 0 else None},
                    {"term": "Coherent processing gain, windows included", "db": db(peak / K_["noise_gain"])},
                    {"term": "Off-bin straddle, clutter filter and how the paths add", "db": db(abs(resp) ** 2 / (g_beam * peak))
                     if g_beam > 0 else None},
                    {"term": "Noise per resource element", "db": -(db(sig2) + 30), "unit": "dBm"},
                ]
                closed = db(p_re_k * abs(resp) ** 2 / (sig2 * K_["noise_gain"]))
                run_db = db(s_["snr"])
                los = [p_ for p_ in sel if path_kind(int(p_)) == "line of sight"]
                p_noise_, p_q_, p_ici_ = floor_info["parts"]
                for t_ in terms:
                    if t_["db"] is not None:
                        t_["db"] = round(t_["db"], 2)
                return {"available": True, "terms": terms, "closed_form_snr_db": round(closed, 2),
                        "run_snr_db": round(run_db, 2), "difference_db": round(run_db - closed, 2),
                        "threshold_db": round(db(s_["alpha"]), 2),
                        "applied_threshold_db": round(db(s_["thr"] / s_["n0"]), 2),
                        "margin_db": round(run_db - db(s_["thr"] / s_["n0"]), 2),
                        "noise_parts_dbm": {"thermal": round(db(p_noise_) + 30, 2),
                                            "adc": round(db(p_q_) + 30, 2) if p_q_ > 0 else None,
                                            "phase_noise_ici": round(db(p_ici_) + 30, 2) if p_ici_ > 0 else None},
                        "rcs_dbsm": {"class_mean": NOMINAL_RCS_DBSM.get(objects[k]["cls"]),
                                     "direct_paths": round(db(float(pw_el[los].sum()) / (s_fs * g_el)), 2) if los else None,
                                     "with_multipath": round(db(g_echo / (s_fs * g_el)), 2)},
                        "element_gain_db": {"transmit": round(db(g_tx), 2), "receive": round(db(g_rx), 2),
                                            "off_boresight_deg": [round(off_tx, 1), round(off_rx, 1)]},
                        "beams": [int(b), int(c)], "cell": [int(row_d), int(col_r)]}

            truths = []
            for k in range(n_obj):
                o = objects[k]
                rr, vv_ = truths_geo[k]
                row = {"target": o["name"], "mover": o["mover"], "range_m": round(rr, 2), "velocity_mps": round(vv_, 2),
                       "enu_m": [round(float(q), 2) for q in o["pos"]],
                       "echo_paths": int((E_own == k).sum()), "diffracted_echo_paths": int(((E_own == k) & (E_src < 0)).sum())}
                # Within one frame the echo's delay is held where the frame starts and only its phase
                # turns (Doppler). That holds while the target moves well under a range bin and its
                # velocity changes well under a velocity bin during the frame.
                # Its motion this frame: velocity, attitude (heading, nose up, roll), and route progress.
                row["doppler_hz"] = round(fd_per_mps * vv_, 2)
                row["velocity_enu_mps"] = [round(float(q), 3) for q in o["vel"]]
                row["agl_m"] = round(float(o.get("agl_now", 0.0)), 2)
                row["attitude_deg"] = {"heading": round(kin.heading_deg(o["att"][0]), 2),
                                       "nose_up": round(-math.degrees(o["att"][1]), 2),
                                       "roll": round(math.degrees(o["att"][2]), 2)}
                if o.get("route_info"):
                    row["route"] = {"leg": int(o["route_info"]["leg"]), "finished": bool(o["route_info"]["finished"]),
                                    "distance_m": round(float(o["route_info"]["distance_m"]), 2)}
                fm = sd.frame_motion(vv_, o.get("speed", 0.0), o.get("turn_dps", 0.0), cpi_s,
                                     float(axes["range_m"][1] - axes["range_m"][0]),
                                     float(sd.velocity_resolution(fc, max(cpi_s, 1e-6))) * (1.0 if mono else 2.0))
                row["frame_motion"] = fm
                if not fm["ok"] and frame == 0:
                    log(f"note: {o['name']} moves {fm['range_walk_m']:.2f} m (range bin {fm['range_bin_m']:.2f} m) and "
                        f"changes speed by {fm['velocity_change_mps']:.2f} m/s (bin {fm['velocity_bin_mps']:.2f} m/s) "
                        f"within the {cpi_s * 1e3:.1f} ms frame: its echo smears; use fewer symbols per frame")
                if not o["mover"]:
                    row["echo"] = echo_summary(k)
                if o["mover"]:
                    row["on"] = o.get("on")
                    row["inside_building"] = bool(not ground.open_ground(o["pos"][None, :2])[0])
                    row["status"] = "detected" if any(d.get("mover") == o["name"] for d in merged) else "not detected"
                    truths.append(row)
                    continue
                if k in det_of:
                    d = merged[det_of[k]]
                    row.update(status="detected", detection=det_of[k], range_error_m=round(d["range_m"] - rr, 2),
                               velocity_error_mps=round(d["velocity_mps"] - vv_, 2),
                               doppler_error_hz=round(fd_per_mps * (d["velocity_mps"] - vv_), 2),
                               detection_snr_db=round(d["snr_db"], 2) if "snr_db" in d else None,
                               pbr_db=d.get("pbr_db"))
                    for kk in ("angle_kind", "angle_error_deg", "azimuth_error_deg", "elevation_error_deg"):
                        if (d.get("angle") or {}).get(kk) is not None:
                            row[kk] = d["angle"][kk]
                    if "enu_m" in d:
                        row["position_error_m"] = round(float(np.linalg.norm(np.asarray(d["enu_m"]) - o["pos"])), 2)
                        dv_ = np.asarray(d["enu_m"], float) - np.asarray(o["pos"], float)
                        row["horizontal_error_m"] = round(float(np.hypot(dv_[0], dv_[1])), 2)
                        row["vertical_error_m"] = round(float(abs(dv_[2])), 2)
                cands = [(ci, s_) for (ci, kk), s_ in summ.items() if kk == k]
                if not cands:
                    row.setdefault("status", "no echo")
                    truths.append(row)
                    continue
                ci, s_ = max(cands, key=lambda c: c[1]["snr"])
                row.update(expected_snr_db=round(10 * math.log10(max(s_["snr"], 1e-30)), 1),
                           map_snr_db=round(10 * math.log10(max(s_["realized"] / s_["n0"], 1e-30)), 1),
                           threshold_db=round(10 * math.log10(s_["alpha"]), 1),
                           applied_threshold_db=round(10 * math.log10(max(s_["thr"] / s_["n0"], 1e-30)), 1),
                           beam=ci)
                row["budget"] = snr_budget(k, ci, s_)
                if row.get("status") == "detected":
                    truths.append(row)
                    continue
                alpha = s_["alpha"]
                others = [j for j in range(n_obj) if j != k and (E_own == j).any()
                          and abs(truths_geo[j][0] - rr) <= ml["r"] and abs(truths_geo[j][1] - vv_) <= ml["v"]]
                g_r, g_v = float(axes["range_m"][s_["gmax"][1]]), float(axes["velocity_mps"][s_["gmax"][0]])
                if s_["snr"] < alpha and s_["gsnr"] >= alpha and (abs(g_r - rr) > ml["r"] or abs(g_v - vv_) > ml["v"]):
                    row["status"] = "multipath only"
                    row["multipath_at"] = [round(g_r, 1), round(g_v, 2)]
                elif s_["raw_snr"] >= alpha and s_["snr"] < alpha:
                    row["status"] = "removed by clutter filter"
                elif s_["snr"] < alpha:
                    row["status"] = "below threshold"
                elif others:
                    row["status"] = "unresolved"
                    row["unresolved_with"] = [objects[j]["name"] for j in others]
                elif s_["pt"] + s_["n0"] <= s_["thr"]:
                    row["status"] = "masked"
                    if s_["ring"]:
                        top = max(s_["ring"], key=s_["ring"].get)
                        row["masked_by"] = ("background movers" if top == "mover" else
                                            "static-clutter residue" if top == "clutter" else
                                            "its own sidelobes (where the transmission leaves gaps)" if top == k
                                            else objects[top]["name"])
                else:
                    row["status"] = "missed (fluctuation)"
                truths.append(row)

            # What an unmatched detection most likely is: the component with most power at its cell.
            # Every detection: what its cell was made of, and the echo paths in its main lobe.
            rng_p = E_tau * sd.C * (0.5 if mono else 1.0)            # each path where the map puts it
            vel_p = -E_dop * lam * (0.5 if mono else 1.0)
            name_of = lambda kk: (objects[kk]["name"] if isinstance(kk, (int, np.integer))      # noqa: E731
                                  else {"clutter": "static clutter", "mover": "background movers"}.get(kk, kk))
            for d in merged:
                d["false_alarm"] = not d.get("target") and not d.get("mover")
                at = d.pop("at")
                d.pop("power", None)
                tot_at = sum(at.values())
                d["made_of"] = {name_of(kk): round(v / tot_at, 4) for kk, v in sorted(at.items(), key=lambda x: -x[1])
                                if tot_at > 0 and v / tot_at >= 0.001}
                near = np.where((np.abs(rng_p - d["range_m"]) <= ml["r"]) & (np.abs(vel_p - d["velocity_mps"]) <= ml["v"]))[0]
                d["paths"] = []
                for p_ in near[np.argsort(-pw_el[near])][:6]:
                    pts, kinds = ray_points(int(p_))
                    d["paths"].append({"points": [[round(cc, 2) for cc in q] for q in pts], "kinds": kinds,
                                       "kind": path_kind(int(p_)), "owner": name_of(int(E_own[p_])) if E_own[p_] >= 0 else None,
                                       "gain_db": round(10 * math.log10(float(pw_el[p_])), 1) if pw_el[p_] > 0 else None,
                                       "delay_s": float(E_tau[p_]), "path_m": round(float(E_tau[p_]) * sd.C, 2),
                                       "tx": txs[ti]["name"], "mode": PR["mode"], "diffracted": bool(E_src[p_] < 0),
                                       "share": 0.0})
                if not d["false_alarm"]:
                    continue
                top = max(at, key=at.get)
                d["likely"] = ("noise" if top == "noise" else "static-clutter residue (phase noise)" if top == "clutter"
                               else "a background mover's echo (multipath or sidelobe)" if top == "mover"
                               else f"sidelobe or multipath echo of {objects[top]['name']}")
                if isinstance(top, (int, np.integer)) and amb_m:
                    rr = truths_geo[top][0]
                    for g, a_m in amb_m:
                        if abs(abs(d["range_m"] - rr) - a_m) <= ml["r"]:
                            d["likely"] = (f"range ambiguity of {objects[top]['name']}: the transmission uses every "
                                           f"{g}th subcarrier, so range repeats every {a_m:.0f} m")
                            break

            fr = {"t_s": round(tf, 3), "detections": merged, "truth": truths,
                  "metrics": {"targets": len(tgt_idx),
                              "detected": sum(1 for t in truths if not t["mover"] and t["status"] == "detected"),
                              "false_alarms": sum(1 for d in merged if d["false_alarm"]),
                              "mover_detections": sum(1 for d in merged if d.get("mover"))}}
            for st_ in ("no echo", "multipath only", "removed by clutter filter", "below threshold", "unresolved",
                        "masked", "missed (fluctuation)"):
                fr["metrics"][re.sub(r"[^a-z]+", "_", st_).strip("_")] = \
                    sum(1 for t in truths if not t["mover"] and t["status"] == st_)
            fr["floor_dbm_per_re"] = round(float(sd.w_to_dbm(floor_info["sigma2"])), 1)
            fr["floor_parts_dbm"] = {"thermal": round(float(sd.w_to_dbm(floor_info["parts"][0])), 1),
                                     "adc": round(float(sd.w_to_dbm(floor_info["parts"][1])), 1)
                                     if floor_info["parts"][1] > 0 else None,
                                     "phase_noise_ici": round(float(sd.w_to_dbm(floor_info["parts"][2])), 1)
                                     if floor_info["parts"][2] > 0 else None}
            fr["pn_cells"] = {"modelled": floor_info["cells"], "neglected_over_noise": round(floor_info["neglected"], 6)}
            if floor_info["ici_top"]:
                fr["phase_noise_floor_from"] = floor_info["ici_top"]
            fr["echo_paths"] = {"rcs_solver": n_rcs_kept, "diffracted": n_diff, "left_out": n_pruned,
                                "diffuse_pairs": int(de["pairs_diffuse"]) if de is not None else 0,
                                "diffuse_drawn": int(de["drawn"]) if de is not None else 0,
                                "left_out_worst_cell_snr": round(pruned_bound, 6),
                                "diffraction_legs_shadowed_by_other_targets": n_legs_blocked}
            if sync_info:
                fr["sync"] = sync_info
            fr["sweep"] = {k: v for k, v in swp.items() if k != "frame1"}
            if frame == 0:
                PR["sweep_frame1"] = swp["frame1"]
            if frame == 0:
                extent = max([t["range_m"] for t in truths if not t["mover"]] + [100.0]) * 1.3
                v_lim = max([30.0] + [1.5 * abs(t["velocity_mps"]) for t in truths if not t["mover"]])
                title = (f"{PR['mode']}: {txs[ti]['name']} -> {txs[ri]['name']}   {bw / 1e6:.1f} MHz, "
                         + (f"real gNB waveform ({capinfo['active_symbols']} active symbols)" if capinfo else f"{n_sym} symbols")
                         + (f", {ncomb} beam combinations" if ncomb > 1 else "") + f", frame 1 of {n_frames}")
                rd_maps = [("raw (leakage + clutter + targets)", {"power": img_raw, **axes}),
                           ("after static clutter removal" + (" (best beam per cell)" if ncomb > 1 else ""),
                            {"power": img_mti, **axes})]
                PR["image"] = rd_png(rd_maps, extent, v_lim, truths, merged, title, not mono)
                PR["image_r4"] = rd_png(rd_maps, extent, v_lim, truths, merged, title + "   [x R^4, display only]",
                                        not mono, r4=True)
                # The same maps as data for the browser's interactive plot (dB over one cell's noise),
                # with the CFAR detection mask of the clutter-removed map (the run's own CFAR settings).
                cf_img = sd.ca_cfar_2d(img_mti, guard=ml["guard"], train=(8, 8), pfa=args.pfa, censor=1, n_eff=NEFF[mono])
                PR["rd"] = {**sd.encode_rd_map({"raw": img_raw, "mti": img_mti}, n0_img, axes["range_m"], axes["velocity_mps"],
                                               extent, v_lim, masks={"detected": cf_img["mask"] & reach_cells[None, :]}),
                            "threshold_over_noise_db": round(10 * math.log10(float(cf_img["alpha"])), 2),
                            "n0": float(n0_img), "range_max": float(extent), "v_max": float(v_lim),
                            "beam_combinations": int(ncomb),
                            "doppler_hz_per_mps": fd_per_mps, "carrier_hz": fc,
                            # What the CFAR searches each frame: cells per map (within reach) and maps (beam
                            # combinations); at the set false-alarm rate, noise alone gives about
                            # cells x maps x pfa false alarms per frame before the merge across beams.
                            "cfar_cells_per_map": int(reach_cells.sum()) * int(img_mti.shape[0]),
                            "cfar_maps_per_frame": int(ncomb),
                            "cfar_training_cells": int(cf_img["n_train"]), "cfar_effective_cells": round(NEFF[mono], 1),
                            "mask_note": ("the run's detection mask" if ncomb == 1 else
                                          "CFAR on the best-beam map; the run detects per beam combination")}
                if ratio_img is not None:
                    # The CFAR statistic of frame 1 (best beam per cell), in dB: a cell is detected at a swept
                    # false-alarm rate where it exceeds that rate's alpha.
                    PR["rd"]["maps"]["cfar_ratio"] = sd.encode_rd_map(
                        {"cfar_ratio": ratio_img}, 1.0, axes["range_m"], axes["velocity_mps"], extent, v_lim)["maps"]["cfar_ratio"]
                if args.dump_maps:
                    Path(args.dump_maps).mkdir(parents=True, exist_ok=True)
                    np.savez_compressed(Path(args.dump_maps) / f"{PR['mode']}_{ti}_{ri}.npz", power=img_mti, raw=img_raw,
                                        range_m=axes["range_m"], velocity_mps=axes["velocity_mps"])
                # Rays for the map: this pair's strongest echo paths, through their bounces.
                pw_p = (np.abs(E_A) ** 2).sum(axis=(0, 1)) if E_tau.size else np.zeros(0)
                tot = float(pw_p.sum())
                for p_ in np.argsort(-pw_p)[:12]:
                    pts, kinds = ray_points(int(p_))
                    pw = float(pw_p[p_])
                    rays.append({"points": [[round(cc, 2) for cc in q] for q in pts], "kinds": kinds,
                                 "share": pw / tot if tot else 0.0, "gain_db": round(10 * math.log10(pw), 1) if pw > 0 else None,
                                 "delay_s": float(E_tau[p_]), "tx": txs[ti]["name"], "mode": PR["mode"],
                                 "diffracted": bool(E_src[p_] < 0)})
            stage("truth, attribution, pictures")
            timing["dsp"] += time.time() - tp0
            PR["frames"].append(fr)
            log(f"frame {frame + 1}/{n_frames} {PR['mode']:10s} {txs[ti]['name']} -> {txs[ri]['name']}: "
                f"{len(merged)} detections, {fr['metrics']['detected']}/{len(tgt_idx)} targets, "
                f"{fr['metrics']['false_alarms']} false alarms, {fr['metrics']['mover_detections']} movers; "
                f"echo paths {n_rcs_kept} + {n_diff} diffracted ({n_pruned} below any visibility, "
                f"their worst map cell {10 * math.log10(max(pruned_bound, 1e-30)):.1f} dB SNR)")

    if args.worker_dump:
        # A worker: its frames (per pair, in order) and its share of the timing, for the parent.
        import pickle
        with open(args.worker_dump, "wb") as fh:
            pickle.dump({"frames": [PR["frames"] for PR in P], "timing": timing, "leg_cuts": list(LEG_RAY_CUTS)}, fh)
        return
    if workers:
        import pickle
        for a_, b_, pr, dump in workers:                                     # in frame order
            rc = pr.wait()
            if rc != 0:
                for _a, _b, other, _d in workers:
                    if other.poll() is None:
                        other.kill()
                sys.exit(f"the process sensing frames {a_ + 1}-{b_} failed (exit code {rc})")
            with open(dump, "rb") as fh:
                w_ = pickle.load(fh)
            os.unlink(dump)
            for PR, frs in zip(P, w_["frames"]):
                PR["frames"].extend(frs)
            for k_ in ("rcs", "legs", "echoes", "dsp"):
                timing[k_] += w_["timing"].get(k_, 0.0)
            LEG_RAY_CUTS.extend(w_["leg_cuts"])

    # Over the frames: detection rate per target (with its 95 % interval), and tracks.
    out_pairs = []
    for PR in P:
        mono = PR["mono"]
        ml = ML[mono]
        pd_rows = []
        for k in tgt_idx:
            nm = objects[k]["name"]
            rows = [next(t for t in f["truth"] if t["target"] == nm) for f in PR["frames"]]
            kdet = sum(1 for r in rows if r["status"] == "detected")
            lo, hi = sd.wilson_interval(kdet, len(rows))
            snrs = [r["expected_snr_db"] for r in rows if r.get("expected_snr_db") is not None]
            pd_rows.append({"target": nm, "frames": len(rows), "detected": kdet,
                            "frames_with_echo": sum(1 for r in rows if r["status"] != "no echo"),
                            "pd": kdet / len(rows), "ci95": [round(lo, 3), round(hi, 3)],
                            "expected_snr_db_median": round(float(np.median(snrs)), 1) if snrs else None,
                            "statuses": {s: sum(1 for r in rows if r["status"] == s)
                                         for s in sorted({r["status"] for r in rows})}})
        tracks_out = []
        tracking = n_frames >= 3 and dt_frame > 0
        use_pos = tracking and two_d and all("enu_m" in d for f in PR["frames"] for d in f["detections"])
        if tracking:
            # Measurement spread: a main lobe is about +-sqrt(3) sigma of a uniform error.
            # No target in the run moves faster than this: 50 m/s, or 1.5 x the fastest object placed.
            v_gate = max(50.0, 1.5 * max([float(o.get("speed") or 0.0) for o in objects] + [0.0]))
            if use_pos:
                trk = sd.Tracker("position", dt_frame, [max(ml["r"], 1.0) / math.sqrt(3)] * 3, max_speed=v_gate)
            else:
                trk = sd.Tracker("range_rate", dt_frame, [ml["r"] / math.sqrt(3), ml["v"] / math.sqrt(3)], max_speed=v_gate)
            for f, fr in enumerate(PR["frames"]):
                zs = [d["enu_m"] if use_pos else [d["range_m"], d["velocity_mps"]] for d in fr["detections"]]
                refs = [d.get("target") or (("mover:" + d["mover"]) if d.get("mover") else None) for d in fr["detections"]]
                trk.step(f, zs, refs)
            for t in trk.tracks:
                if not t["confirmed"]:
                    continue
                # Every measurement the track took, false alarms (None) included: a track of noise
                # with one target hit is a false track, not that target's at purity 1.0.
                hits_all = t.get("hit_refs") or [h[2] for h in t["history"] if h[2] is not None]
                labs = [x for x in hits_all if x is not None]
                top = max(set(labs), key=labs.count) if labs else None
                purity = labs.count(top) / len(hits_all) if hits_all else 0.0
                label = top if top and purity >= 0.5 else None
                # The frames the radar measured the track in (its estimate there); the coasted guesses
                # between them are left out of what is drawn and scored.
                hit_frames = set(t["hits"])
                hist = [h for h in t["history"] if h[0] in hit_frames]
                # Errors against the truth the track claims, frame by frame.
                errs = []
                if label and not label.startswith("mover:"):
                    for fidx, x, _ref in hist:
                        tr = next((tt for tt in PR["frames"][fidx]["truth"] if tt["target"] == label), None)
                        if tr is None:
                            continue
                        if use_pos:
                            errs.append(float(np.linalg.norm(x[:3] - np.asarray(tr["enu_m"]))))
                        else:
                            errs.append((x[0] - tr["range_m"], x[1] - tr["velocity_mps"]))
                hist_r = ([float(h[1][0]) for h in hist] if not use_pos else
                          [float(np.linalg.norm(h[1][:3] - PR["tx_pos"])) if mono else
                           float(np.linalg.norm(h[1][:3] - PR["tx_pos"]) + np.linalg.norm(h[1][:3] - PR["rx_pos"]))
                           for h in hist])
                row = {"id": t["id"], "confirmed_at_s": round(t["confirmed_at"] * dt_frame, 3),
                       "label": (label[6:] + " (background mover)") if label and label.startswith("mover:") else label,
                       "false_track": label is None, "purity": round(purity, 2), "updates": len(hits_all),
                       "updates_from_noise": sum(1 for x in hits_all if x is None),
                       "t_s": [round(h[0] * dt_frame, 3) for h in hist],
                       "range_m": [round(v, 2) for v in hist_r], "confirmed": True,
                       "lonlat": [to_lonlat(float(h[1][0]), float(h[1][1]), lon0, lat0) for h in hist]
                       if use_pos else None}
                if errs and use_pos:
                    row["position_rmse_m"] = round(float(np.sqrt(np.mean(np.square(errs)))), 2)
                elif errs:
                    row["range_rmse_m"] = round(float(np.sqrt(np.mean([e[0] ** 2 for e in errs]))), 2)
                    row["velocity_rmse_mps"] = round(float(np.sqrt(np.mean([e[1] ** 2 for e in errs]))), 2)
                tracks_out.append(row)
            for row in pd_rows:
                mine = [t for t in tracks_out if t["label"] == row["target"]]
                row["tracks"] = len(mine)
                row["tracked_from_s"] = min((t["confirmed_at_s"] for t in mine), default=None)
        # Scores over every frame, in the terms of the 3GPP sensing metrics (TR 38.765 / TS 22.137):
        # missed detections, false alarms, and the 90th-percentile errors of what was detected.
        trows = [t for f in PR["frames"] for t in f["truth"] if not t["mover"]]
        n_tf = len(trows)
        n_miss = sum(1 for t in trows if t["status"] != "detected")
        n_det = sum(len(f["detections"]) for f in PR["frames"])
        n_fa = sum(f["metrics"]["false_alarms"] for f in PR["frames"])

        def p90(vals):
            vals = [abs(v) for v in vals if v is not None]
            return round(float(np.percentile(vals, 90)), 2) if vals else None

        lo, hi = sd.wilson_interval(n_miss, n_tf) if n_tf else (None, None)
        scores = {
            "target_frames": n_tf, "missed": n_miss,
            "missed_detection_rate": round(n_miss / n_tf, 4) if n_tf else None,
            "missed_ci95": [round(lo, 3), round(hi, 3)] if n_tf else None,
            "missed_with_an_echo": sum(1 for t in trows if t["status"] not in ("detected", "no echo")),
            "detections": n_det, "false_alarms": n_fa,
            "false_alarm_share": round(n_fa / n_det, 4) if n_det else None,
            "false_alarms_per_frame": round(n_fa / max(1, len(PR["frames"])), 3),
            "range_error_p90_m": p90([t.get("range_error_m") for t in trows]),
            "velocity_error_p90_mps": p90([t.get("velocity_error_mps") for t in trows]),
            "position_error_p90_m": p90([t.get("position_error_m") for t in trows]),
            # TR 38.765 scores position as two errors (the plan: "horizontal / vertical position error,
            # 90th percentile <= 10 m"), not one 3D error.
            "horizontal_error_p90_m": p90([t.get("horizontal_error_m") for t in trows]),
            "vertical_error_p90_m": p90([t.get("vertical_error_m") for t in trows]),
            # Stage 1 estimation errors: Doppler, direction (2-D panel: the angle between the estimated
            # and true directions; one row: the cone angle), and the detections' peak-to-background ratio.
            "doppler_error_p90_hz": p90([t.get("doppler_error_hz") for t in trows]),
            "angle_error_p90_deg": p90([t.get("angle_error_deg") for t in trows]),
            "azimuth_error_p90_deg": p90([t.get("azimuth_error_deg") for t in trows]),
            "elevation_error_p90_deg": p90([t.get("elevation_error_deg") for t in trows]),
            "pbr_median_db": (round(float(np.median([t["pbr_db"] for t in trows if t.get("pbr_db") is not None])), 2)
                              if any(t.get("pbr_db") is not None for t in trows) else None),
            "pbr_min_db": min((t["pbr_db"] for t in trows if t.get("pbr_db") is not None), default=None),
            # The plan's reference values for the UAV use case (TR 38.765, as summarised in the ISAC
            # plan of 2026-10-12): missed and false alarm <= 5 %, 90 % horizontal and vertical error
            # <= 10 m each, speed <= 5 m/s.
            "reference": {"missed_detection_rate": 0.05, "false_alarm_share": 0.05,
                          "position_error_p90_m": 10.0, "horizontal_error_p90_m": 10.0,
                          "vertical_error_p90_m": 10.0, "velocity_error_p90_mps": 5.0},
        }
        f0 = PR["frames"][0]
        pair_out = {
            "mode": PR["mode"], "tx": txs[PR["ti"]]["name"], "rx": txs[PR["ri"]]["name"],
            "beams": len(PR["combos"]), "frames": PR["frames"], "image": PR.get("image"),
            "image_r4": PR.get("image_r4"),
            "rd": PR.get("rd"),
            "sweep": {"pfa": SWEEP_PFA, "alpha_db": [round(10 * math.log10(sd.ca_cfar_alpha(NEFF[mono], q)), 2) for q in SWEEP_PFA],
                      "run_pfa": args.pfa, "target_frames": n_tf,
                      "missed": [n_tf - sum(f["sweep"]["detected"][i] for f in PR["frames"]) for i in range(len(SWEEP_PFA))],
                      "false_alarms": [sum(f["sweep"]["false_alarms"][i] for f in PR["frames"]) for i in range(len(SWEEP_PFA))],
                      "detections": [sum(f["sweep"]["detections"][i] for f in PR["frames"]) for i in range(len(SWEEP_PFA))],
                      "frame1": PR.get("sweep_frame1"),
                      "method": ("Re-thresholded after the run: each candidate peak keeps its CFAR statistic (power over "
                                 "the background estimate the run made, censored at the run's own rate), and a rate's "
                                 "threshold is alpha = N_eff (Pfa^(-1/N_eff) - 1). Merged across beams and capped as the "
                                 "run does; matched to the truth in range and speed only (the run also checks position "
                                 "with a 2-D panel), so at the run's own rate the counts can differ slightly from its scores.")},
            "clutter": {"paths": PR["clutter"]["paths"], "diffuse_paths": PR["clutter"]["diffuse_paths"],
                        "static_paths": PR["clutter"]["static_paths"],
                        "power_dbm_per_re": (round(float(sd.w_to_dbm(p_re_of(PR["ti"]) * PR["clutter"]["gain"])), 1)
                                             if PR["clutter"]["gain"] > 0 else None),
                        "diffuse_share": (round(PR["clutter"]["diffuse_gain"] / PR["clutter"]["gain"], 4)
                                          if PR["clutter"]["gain"] > 0 else None),
                        "direct_dbm_per_re": (round(float(sd.w_to_dbm(p_re_of(PR["ti"]) * PR["clutter"]["direct_gain"])), 1)
                                              if PR["clutter"]["direct_gain"] > 0 else None),
                        "nearest_m": (round(PR["clutter"]["nearest_m"], 1) if PR["clutter"]["nearest_m"] is not None else None),
                        "scattering_coefficient": args.scattering_coefficient},
            "detections": f0["detections"], "truth": f0["truth"], "metrics": f0["metrics"],
            "floor_dbm_per_re": f0["floor_dbm_per_re"], "pd": pd_rows, "tracks": tracks_out, "scores": scores,
            "tracking": ("position" if use_pos else "range and speed") if tracking else None,
            "main_lobe": {"range_m": round(ml["r"], 2), "velocity_mps": round(ml["v"], 3)},
            "leakage": None if not PR["leak"] else {"coupling_db": round(PR["leak"]["coupling_db"], 1),
                                                    "extra_isolation_db": args.extra_isolation_db},
            "track_image": track_png(frame_times, [f["truth"] for f in PR["frames"]],
                                     [f["detections"] for f in PR["frames"]], tracks_out, not mono,
                                     f"{PR['mode']}: {txs[PR['ti']]['name']} -> {txs[PR['ri']]['name']}, "
                                     f"{n_frames} frames") if tracking else None,
        }
        out_pairs.append(pair_out)

    result = {
        "ok": True,
        "config": {
            "carrier_hz": fc, "prb": args.prb, "scs_hz": args.scs, "bandwidth_hz": bw,
            "n_symbols": n_sym, "symbol_s": t_sym, "cpi_s": cpi_s,
            "range_resolution_m": sd.range_resolution(bw),
            "velocity_resolution_mps": sd.velocity_resolution(fc, cpi_s),
            "waveform": "captured" if capinfo else "modelled", "capture": capinfo,
            "max_velocity_mps": sd.max_unambiguous_velocity(fc, t_sym),
            "frames": n_frames, "frame_interval_s": dt_frame,
            "phase_noise": args.phase_noise, "sync": args.sync, "movers": args.movers,
            "movers_placed": len(mov_idx), "rcs_fluctuation": bool(args.rcs_fluctuation),
            "extra_isolation_db": args.extra_isolation_db, "noise_figure_db": args.noise_figure_db,
            "adc_bits": args.adc_bits, "pfa": args.pfa, "max_depth": args.max_depth,
            "panel": f"{cfg['rows']}x{cfg['cols']} {cfg['tx_pattern']}", "beams": int(W.shape[1]),
            "scattering_coefficient": args.scattering_coefficient,
            "tx_power_dbm": [t["power_dbm"] for t in txs],
            "tx_epre_dbm": (args.tx_epre_dbm if args.tx_epre_dbm is not None
                            else [round(float(sd.w_to_dbm(p_re_of(i))), 2) for i in range(len(txs))]),
            "clock_errors": [{"gnb": t["name"], "time_us": round(float(clk_t[i]) * 1e6, 3),
                              "freq_hz": round(float(clk_f[i]), 1)} for i, t in enumerate(txs)],
            "gnb_config": json.loads(args.cell_json) if args.cell_json else None,
            "sources": {
                "carrier_hz": "gnb", "bandwidth_hz": "gnb", "scs_hz": "gnb", "prb": "gnb",
                "panel": "hypothetical override" if args.hypothetical_panel else "gnb",
                "tx_power_dbm": args.tx_power_source, "gnb_positions": "design", "antenna_direction": "design",
                "leakage": "computed (element patterns, near field)", "extra_isolation_db": "model",
                "noise_figure_db": ("TR 38.901 Table 7.9.6.1-1 (BS, FR1)" if args.noise_figure_db == 5.0 else "setting"),
                "adc_bits": ("none: rfsimulator carries floating-point samples" if args.adc_bits <= 0 else "setting"),
                "scattering_coefficient": "the scene's Sionna settings", "pfa": "setting",
                "n_symbols": "model" if not capinfo else "gnb",
                "phase_noise": "3GPP TR 38.803 example 1, scaled to the carrier" if pn_on else "off",
                "sync": "3GPP limits (TS 38.133, TS 38.104), drawn within them" if args.sync == "spec" else "ideal",
                "rcs": "TR 38.901 7.9.2 (with its random components)" if args.rcs_fluctuation else "TR 38.901 mean RCS",
                "movers": "scenario setting",
                "waveform": "gnb (captured from the running DU)" if capinfo else "model",
            },
        },
        "notes": ([f"Diffracted echo legs: the GPU ran out of memory at {LEG_SAMPLES:.0e} rays, so "
                   f"{len(LEG_RAY_CUTS)} leg trace(s) used fewer, down to {min(LEG_RAY_CUTS):.1e} (they converge at "
                   f"~2e7; at 1e7 a street-level car's diffracted echo differed by 0.6 dB on scene TEST)."]
                  if LEG_RAY_CUTS else []) + [
            STANDARD_SCOPE_NOTE,
            ESTIMATION_NOTE,
            MICRO_DOPPLER_NOTE,
            (f"Transmit power: {args.tx_power_source}, "
             + (f"{args.tx_epre_dbm:g} dBm per resource element." if args.tx_epre_dbm is not None
                else "spread evenly over the subcarriers.")),
            (f"Waveform: the gNB's real downlink, captured from the running DU ({capinfo['file']}): "
             f"{capinfo['active_symbols']} of {capinfo['symbols']} symbols and {capinfo['re_occupancy_pct']}% of "
             f"resource elements carried energy. Echoes are estimated only on those elements, at each symbol's "
             f"real time, at their levels relative to the SSB ({capinfo.get('level_reference')})."
             + (" The same capture stands in for every beam of the sweep: the DU has one antenna and sends no beams."
                if W.shape[1] > 1 else "")
             if capinfo else
             "Waveform: modelled. Every resource element is treated as a known sensing signal at full power; "
             "the gNB's real downlink (SSB, CSI-RS, PDSCH occupancy, TDD uplink gaps) is not used, so "
             "SNR is optimistic. No running RAN, core or UE takes part in this run."),
            f"{n_frames} frame(s), {dt_frame:g} s apart; targets move in straight lines at their set velocity, at "
            f"their height above the ground under them. "
            + ("Frames 0 s apart repeat one instant: the spread is RCS fluctuation and noise only."
               if dt_frame == 0 else ""),
            ("RCS fluctuates as TR 38.901 7.9.2.1 specifies (log-normal sigma_S per path, with XPR and initial "
             "phases), drawn anew each frame." if args.rcs_fluctuation else
             "RCS fixed at the TR 38.901 mean (fluctuation off)."),
            ("Echoes that need diffraction are included, built from two traced legs: one diffraction per leg "
             "(Sionna's PathSolver is first-order), so up to two per echo; targets do not shadow those legs. "
             + ("Echoes with a diffuse leg are included by importance sampling of the leg pairs "
                f"({DIFFUSE_DRAWS} draws per scattering point, expected power preserved)."
                if args.diffuse else "Diffuse reflection is off in this scene's settings, so no diffuse echoes.")),
            ("Phase noise: 3GPP TR 38.803 example 1 (a 29.55 GHz oscillator) scaled by 20 log10 to the carrier"
             + (f" {pn_offset:+.0f} dB" if pn_offset else "") + " - an extrapolation, not a 3GPP figure at this carrier. "
             "Monostatic keeps what range correlation leaves; the part inside each symbol spreads strong static "
             "returns into the whole map as interference (the floor's parts and its main sources are reported)."
             if pn_on else "Phase noise off: the static scene is removed perfectly."),
            "Transmit-to-receive leakage is computed element by element between the two panels (0.5 m apart, "
            "near field) through the element pattern" + (f", with {args.extra_isolation_db:g} dB extra isolation."
                                                         if args.extra_isolation_db else "; no extra isolation."),
            ("Bistatic clocks: each gNB's timing (within 1.5 us, so pairs within the 3 us of TS 38.133) and frequency "
             "error (within 0.05 ppm, TS 38.104) drawn uniformly - the specs give limits, not distributions. The "
             "receiver synchronises on the strongest static return; if that is not the direct path, every bistatic "
             "range is biased by its excess length (reported per pair)." if args.sync == "spec" else
             "Bistatic clocks ideal (no timing or frequency error)."),
            (f"Background movers: {n_people} people and {n_cars} cars at random on open ground with random headings "
             f"(a scenario setting); their detections are counted apart, not as targets or false alarms."
             if n_people + n_cars else "No background movers."),
            ("Beams: " + (f"{W.shape[1]} DFT beams swept, one coherent interval each (a scan takes "
                          f"{W.shape[1] * cpi_s * 1e3:.0f} ms); bistatic receivers listen on each of theirs."
                          if W.shape[1] > 1 else "one antenna, one fixed wide beam - there is nothing to sweep.")),
            ("Direction: " + ("azimuth and elevation from the 2-D panel, and with the range a position on the map."
                              if two_d else "a single row measures only a cone (no elevation), so no position is placed."
                              if n_el > 1 else "one antenna measures no direction; tracks are in range and speed.")),
            ("Turning targets follow arcs and turn their body with the path, so their RCS is seen from the new "
             "aspect each frame. The TR 38.901 models used here have their scattering point on the target's "
             "vertical axis, so turning adds no Doppler of its own; that is exact for them. Rotor-blade and limb "
             "micro-Doppler are not modelled: TR 38.901 defines no model for them."),
        ],
        "targets": [{"id": o["id"], "name": o["name"], "cls": o["cls"], "enu_m": [round(float(v), 2) for v in o["pos"]],
                     "velocity_mps": [round(float(v), 2) for v in o["vel"]], "rcs_dbsm_nominal": o["rcs_dbsm"],
                     "ground_m": round(float(ground.height(o["pos"][None, :2])[0]), 2)}
                    for o in objects if not o["mover"]],
        "movers_placed": {"source": mover_source if (n_people + n_cars) else None,
                          "on": {k: sum(1 for o in objects if o["mover"] and o.get("on") == k)
                                 for k in sorted({o.get("on") for o in objects if o["mover"]})}},
        "movers": [{"name": o["name"], "cls": o["cls"], "on": o.get("on"),
                    "lonlat": to_lonlat(float(o["pos"][0]), float(o["pos"][1]), lon0, lat0),
                    "speed_mps": round(float(np.linalg.norm(o["vel"][:2])), 2)} for o in objects if o["mover"]],
        "pairs": out_pairs, "rays": rays,
        "origin_lonlat": [lon0, lat0],
        "provenance": provenance(args),
        "timing_s": {"setup": round(timing["setup"], 2), "target_trace": round(timing["rcs"], 2),
                     "diffraction_legs": round(timing["legs"], 2), "echo_pairs": round(timing["echoes"], 2),
                     "processing": round(timing["dsp"] - timing["echoes"], 2), "total": round(time.time() - t0, 2)},
    }
    Path(args.out).write_text(json.dumps(result, default=lambda o: o.item() if hasattr(o, "item") else str(o)))
    log(f"wrote {args.out} in {time.time() - t0:.1f} s")
    print(json.dumps({"ok": True, "out": args.out, "pairs": [
        {"mode": p["mode"], "tx": p["tx"], "rx": p["rx"], **p["metrics"],
         "pd": {r["target"]: r["pd"] for r in p["pd"]}} for p in out_pairs]}))


if __name__ == "__main__":
    main()
