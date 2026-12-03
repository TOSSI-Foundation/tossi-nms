#!/usr/bin/env python3
# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0
"""sense_coverage.py - where the scene's gNBs would detect a target of one class at one height.

For every cell of a grid at the target's height (above the ground under it, on a terrain scene),
and every sensing pair the scene has (each gNB listening to itself; with two or more, each gNB
listening to another's transmission), the probability that a target there is detected in one
frame. It answers the planning question a single sensing run cannot: not "was this drone seen"
but "where in this scene would a drone be seen".

Physics - the same as a sensing run, without the run:
  - Path gain gNB -> cell from Sionna's RadioMapSolver with the scene's settings, the gNB's own
    panel element pattern and orientation, and the scene's buildings, materials and terrain.
  - The echo through a target there is the two-leg product sense.py uses (and that matches
    Sionna's RCSSolver, tests/test_sensing_physics.py): power per resource element
        P_re * (4 pi / lambda^2) * sigma * PG_tx(x) * PG_rx(x) * G_tx * G_rx
    which in free space is exactly the radar equation. G is the gain of the panel's best DFT beam
    towards the cell (1 for a single element).
  - sigma from Sionna's TR 38.901 clause 7.9.2 model of the class (TR38901SensingTarget, the
    object sense.py builds), evaluated for this cell's real geometry - the angles to the
    transmitter and the receiver - averaged over the target's heading (unknown when planning) and
    over the random component sigma_S, drawn as Sionna draws it (Gaussian in dB, linear mean 1,
    capped at mean + 3 std).
  - Noise k T0 F per subcarrier; coherent integration over the frame's resource elements (all of
    them, or the share a captured cell actually fills), less the loss of sense.py's windows
    (Blackman-Harris over symbols, Hann over subcarriers).
  - Detection: square-law, cell-averaging CFAR at the chosen false-alarm probability with the
    training window sense.py uses; Pd averaged over the CFAR's own noise estimate.

  - The clutter filter, exactly as sense.py's removes the static scene: at the target's speed and
    each heading, the share of the echo left after the slow-time mean is subtracted (a target
    crossing the beam at zero radial speed is removed with the buildings; a hovering one always).

What the map does not include, and says so in its output: echoes beyond the cyclic-prefix
range (degraded by inter-symbol interference, not lost: marked), phase noise and the static
scene's residue (sense.py computes these for a run), and fusion of several pairs (each pair is
its own detector; the map shows the best one).

Prints progress on stderr and writes --out (JSON with PNG overlays like coverage.py's) and an
.npz grid beside it.
"""
import argparse
import base64
import io
import json
import math
import sys

import numpy as np

import rf as rfmod
import sensing_dsp as sd

M_PER_DEG_LAT = 111320.0
K_B = 1.380649e-23
CLASSES = {"uav-small": ("uav-small-size", 1), "uav-large": ("uav-large-size", 2), "human": ("human", 2),
           "vehicle": ("vehicle-multi-sp", 2), "agv": ("agv-single-sp", 2)}
# sense.py's CFAR: training half-widths (8, 8) around a guard of the main lobe, ~(2, 2) bins.
CFAR_TRAIN = (8, 8)


def cfar_cells(n_sym, n_sc):
    """The run's CFAR window (sense.py): guard = the main lobe's first-null half-width in map bins (Doppler
    Blackman-Harris FFT padded x2, range Hann), 8 x 8 training cells each side; its cell count and its
    effective number of independent cells (sensing_dsp.cfar_effective_cells), which sets alpha."""
    pd_ = np.abs(np.fft.fft(sd._window("blackmanharris", n_sym), n=2 * n_sym * 8)) ** 2
    pr_ = np.abs(np.fft.ifft(sd._window("hann", n_sc), n=n_sc * 8)) ** 2
    guard = (int(math.ceil(sd.first_null_halfwidth(pd_) / 8)), int(math.ceil(sd.first_null_halfwidth(pr_) / 8)))
    gd, gr = guard
    n_train = (2 * (gd + CFAR_TRAIN[0]) + 1) * (2 * (gr + CFAR_TRAIN[1]) + 1) - (2 * gd + 1) * (2 * gr + 1)
    Ld, Lr = 2 * (gd + CFAR_TRAIN[0]) + 1, 2 * (gr + CFAR_TRAIN[1]) + 1
    n_eff = sd.cfar_effective_cells(sd.noise_corr_dft(sd._window("blackmanharris", n_sym), 2 * n_sym, Ld),
                                    sd.noise_corr_dft(sd._window("hann", n_sc), n_sc, Lr), guard, CFAR_TRAIN)
    return guard, n_train, n_eff
# sense.py's windows (Doppler, range); each costs mean(w)^2 / mean(w^2) of the SNR.
WINDOWS = ("blackmanharris", "hann")


def window_loss(n_sym, n_sc):
    loss = 1.0
    for name, n in zip(WINDOWS, (n_sym, n_sc)):
        w = sd._window(name, n)
        loss *= float(np.mean(w) ** 2 / np.mean(w ** 2))
    return loss


def fromENU(x, y, lon0, lat0):
    mlon = 111320.0 * math.cos(math.radians(lat0))
    return [float(lon0 + float(x) / mlon), float(lat0 + float(y) / M_PER_DEG_LAT)]


def load_manifest(path):
    with open(path) as f:
        obj = json.load(f)
    return obj["manifest"] if "manifest" in obj and "buildings" in obj else obj


def clutter_filter_gain(n_sym, window="blackmanharris", n_fft=1 << 18):
    """What sense.py's clutter filter leaves of a moving echo, against its Doppler.

    The filter subtracts the slow-time mean on every subcarrier (sensing_dsp.remove_static); the
    Doppler FFT then windows the symbols. For an echo exp(j 2 pi nu n) (nu = Doppler x symbol
    period, cycles per symbol) the peak at its own frequency becomes W(0) - D(nu) W(nu), with D the
    mean of the tone and W the window's transform; the power left is |1 - D(nu) W(nu) / W(0)|^2.
    Returns (nu grid in [-0.5, 0.5), gain): 0 at zero Doppler, ~1 a few bins away."""
    w = sd._window(window, n_sym)
    W = np.fft.fft(w, n_fft)
    D = np.conj(np.fft.fft(np.full(n_sym, 1.0 / n_sym), n_fft))     # (1/N) sum exp(+j 2 pi nu n)
    g = np.abs(1.0 - D * W / W[0]) ** 2
    nu = np.fft.fftfreq(n_fft)
    k = np.argsort(nu)
    return nu[k], g[k]


def pd_table(pfa, n_train, snr_db):
    """Pd of a steady echo of the given SNR (one cell, one frame) under CA-CFAR in complex
    Gaussian noise: Marcum Q1(sqrt(2 snr), sqrt(2 alpha z)), averaged over the CFAR's estimate z
    of the noise level (the mean of n_train exponentials: Gamma(n_train, 1/n_train)). n_train is the
    window's effective number of independent cells (cfar_cells), as the run sets its threshold from."""
    from scipy.stats import gamma, ncx2
    alpha = sd.ca_cfar_alpha(n_train, pfa)
    q = (np.arange(64) + 0.5) / 64
    z = gamma.ppf(q, a=n_train, scale=1.0 / n_train)          # quantiles of the noise estimate
    snr = 10 ** (np.asarray(snr_db) / 10)
    # |s + n|^2 / (noise/2) is noncentral chi-square, 2 dof, noncentrality 2 snr.
    return np.mean(ncx2.sf(2 * alpha * z[None, :], 2, 2 * snr[:, None]), axis=1)


def render(v, vmin, vmax, cmap="viridis", floor=None, pale=None):
    """v as a PNG; transparent where it was not reached, or is under floor (a Pd of practically
    zero is drawn as nothing rather than as a dark wash over the whole scene); paler where `pale`
    (cells outside the scene's built area)."""
    import matplotlib.colors as mcolors
    from PIL import Image
    try:
        from matplotlib import colormaps
        cm = colormaps[cmap]
    except (ImportError, KeyError):
        from matplotlib import cm as _cm
        cm = _cm.get_cmap(cmap)
    ok = np.isfinite(v)
    if floor is not None:
        ok &= np.where(ok, v, -np.inf) >= floor
    rgba = cm(mcolors.Normalize(vmin=vmin, vmax=vmax, clip=True)(np.where(ok, v, vmin)))
    rgba[..., 3] = np.where(ok, np.where(pale, 0.55, 0.75) if pale is not None else 0.75, 0.0)
    buf = io.BytesIO()
    Image.fromarray((rgba * 255).astype(np.uint8), "RGBA").save(buf, format="PNG")
    return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode()


# --------------------------------------------------------------------------- #
# Exact (coherent) mode
# --------------------------------------------------------------------------- #
def _rd_kernels(n_sym, n_sc, scs, t_sym):
    """The run's processing as closed-form point responses (sense.py: Hann over subcarriers, an
    IFFT; Blackman-Harris over symbols, an FFT padded x2; the slow-time mean removed first).

    R(dtau) = sum_k wr_k exp(+j 2 pi f_k dtau)              (f_k the centred subcarrier offsets)
    D(dnu)  = sum_n wd_n exp(-j 2 pi dnu n T)  = exp(-j pi dnu (S-1) T) * Dt(dnu), Dt smooth
    Both tabulated finely and interpolated; D over its whole period (it is periodic in 1/T)."""
    wr = sd._window("hann", n_sc)
    wd = sd._window("blackmanharris", n_sym)
    f = sd.subcarrier_freqs(n_sc, scs)
    tau_bin = 1.0 / (n_sc * scs)
    u_r = np.arange(-8.0, 8.0 + 1e-9, 1.0 / 128)
    R = (wr[None, :] * np.exp(2j * np.pi * np.outer(u_r * tau_bin, f))).sum(axis=1)
    dop_bin = 1.0 / (n_sym * t_sym)
    u_d = np.arange(-n_sym / 2, n_sym / 2 + 1e-9, 1.0 / 32)
    nn = np.arange(n_sym)
    ph = np.exp(-1j * np.pi * u_d * dop_bin * (n_sym - 1) * t_sym)
    D = (wd[None, :] * np.exp(-2j * np.pi * np.outer(u_d * dop_bin * t_sym, nn))).sum(axis=1)
    Dt = D / ph
    return {"wr": wr, "wd": wd, "tau_bin": tau_bin, "dop_bin": dop_bin, "u_r": u_r, "R": R, "u_d": u_d,
            "Dt": Dt, "S": n_sym, "T": t_sym, "noise_gain": float(np.sum(wr ** 2) * np.sum(wd ** 2))}


def _R(K, dtau):
    u = dtau / K["tau_bin"]
    out = np.interp(u, K["u_r"], K["R"].real, left=0.0, right=0.0) + \
        1j * np.interp(u, K["u_r"], K["R"].imag, left=0.0, right=0.0)
    return out


def _D(K, dnu):
    T, S = K["T"], K["S"]
    dnu = ((dnu * T + 0.5) % 1.0 - 0.5) / T                          # one period
    u = dnu / K["dop_bin"]
    dt = np.interp(u, K["u_d"], K["Dt"].real) + 1j * np.interp(u, K["u_d"], K["Dt"].imag)
    return np.exp(-1j * np.pi * dnu * (S - 1) * T) * dt


def _tone_mean(K, fd):
    """(1/S) sum_n exp(+j 2 pi fd n T): what removing the slow-time mean takes from a tone."""
    S, T = K["S"], K["T"]
    x = np.pi * fd * T
    with np.errstate(invalid="ignore", divide="ignore"):
        r = np.where(np.abs(np.sin(x)) < 1e-12, 1.0, np.sin(S * x) / (S * np.sin(x)))
    return np.exp(1j * x * (S - 1)) * r


HH_S = 0.05      # s: the run's central difference for a target's vertical velocity (sense.py place())


def climb_over_ground(ground, xy, head, speed):
    """Vertical velocity [n] (m/s) a sensing run gives a target holding its height above the ground,
    flying at compass heading head (rad) and speed (m/s): the ground's slope along the heading times the
    speed, by the run's central difference over +-HH_S of travel."""
    vh = speed * np.array([math.sin(head), math.cos(head)])
    return (ground.height(xy + vh * HH_S) - ground.height(xy - vh * HH_S)) / (2 * HH_S)


def motion_at(climb, head, speed):
    """Velocity [n, 3] and Sionna orientation [n, 3] of those targets: the body along the motion
    (kinematics.attitude_many, the run's attitude: yaw from the heading, pitch from the climb, no roll)."""
    import kinematics as kin
    n = len(climb)
    vel = np.column_stack([np.full(n, speed * math.sin(head)), np.full(n, speed * math.cos(head)), climb])
    return vel, kin.attitude_many(vel, np.full(n, math.pi / 2 - head))


def rotations(ort):
    """sense.rotation for many orientations at once: Sionna's own body -> world matrices, [n, 3, 3]."""
    import mitsuba as mi
    from sionna.rt.utils import rotation_matrix
    o = np.asarray(ort, float)
    m = rotation_matrix(mi.Point3f(mi.Float(o[:, 0]), mi.Float(o[:, 1]), mi.Float(o[:, 2])))
    return np.stack([np.stack([np.asarray(m[i][j].numpy(), float).reshape(-1) * np.ones(len(o)) for j in range(3)], -1)
                     for i in range(3)], -2)


def exact_points(args, m, txs, ort, fc, lam, rows, cols, pattern, pol, ground, pts, heads, yaws, otype, model,
                 fluct, n_real, log):
    """Coherent echo SNR at points, exactly as a sensing run computes a target's expected SNR.

    For every point (a target's centre), heading and scattering point of the class (Sionna's
    TR38901SensingTarget at that heading, so its points sit where the run puts them): PathSolver
    legs from the transmit panel and from the receive panel (0.5 m below, sense.RX_DROP_M) to the
    scattering point itself, received by a dual-polarised isotropic antenna; every leg pair within
    the run's depth limit joined through the point's TR 38.901 Jones matrix,
    a = sqrt(4 pi)/lambda g_rx^T J g_tx (sense.py's two-leg echo, equal to RCSSolver:
    tests/test_sensing_physics.py) - full polarisation and XPR. The paths then go through the run's
    processing in closed form (windows, slow-time mean, padded Doppler FFT, its beams) and the SNR is
    read where the run reads it: the strongest cell within the main lobe around the target's true
    range and velocity, against the noise of one cell.

    Returns ({pair_index: snr_db [n_real*n_head, n_pts]}, pairs)."""
    import mitsuba as mi
    from sionna.rt import PathSolver, PlanarArray, Receiver, Transmitter, load_scene
    from sionna.rt.rcs import TR38901SensingTarget
    import sense as S_

    n_sc = 12 * args.prb
    t_sym = 1e-3 / (14 * args.scs / 15e3)                              # as sense.py
    K = _rd_kernels(args.n_symbols, n_sc, args.scs, t_sym)
    hd = int(math.ceil(sd.first_null_halfwidth(np.abs(np.fft.fft(K["wd"], n=2 * args.n_symbols * 8)) ** 2) / 8))
    hr = int(math.ceil(sd.first_null_halfwidth(np.abs(np.fft.ifft(K["wr"], n=n_sc * 8)) ** 2) / 8))
    depth_total = max(1, min(args.max_depth, 3))

    legs = load_scene(args.scene)
    legs.frequency = fc
    rfmod.apply_scattering(legs, args.scattering_coefficient)
    legs.tx_array = PlanarArray(num_rows=rows, num_cols=cols, pattern=pattern, polarization=pol)
    legs.rx_array = PlanarArray(num_rows=1, num_cols=1, pattern="iso", polarization="VH")
    G = len(txs)
    tx_pos = np.array([[float(v) for v in t["enu_m"]] for t in txs])
    rx_pos = tx_pos - [0.0, 0.0, S_.RX_DROP_M]
    for i in range(G):
        legs.add(Transmitter(name=f"T{i}", position=tx_pos[i].tolist(), orientation=ort[i]))
    for i in range(G):
        legs.add(Transmitter(name=f"R{i}", position=rx_pos[i].tolist(), orientation=ort[i]))

    # The target at every point and heading moves and is oriented as a run would move and orient it.
    rnd = {"random_sigma_s": True, "random_phases": True, "random_xpr": True} if fluct else {}
    motion = [motion_at(climb_over_ground(ground, pts[:, :2], h, args.speed_mps), h, args.speed_mps) for h in heads]

    def target_at(k):
        """At point k, for every heading: the class's scattering points and Sionna geometry (Sionna's own
        target model at the run's attitude), the body boxes (a body blocks legs that cross it before
        their last segment) and the velocity."""
        tsc = load_scene()
        for h_i in range(len(heads)):
            tsc.add(TR38901SensingTarget(f"h{h_i}", otype, model_type=model, position=[0.0, 0.0, 0.0],
                                         orientation=[float(v) for v in motion[h_i][1][k]], **rnd,
                                         **S_.TARGET_DIMS.get(otype, {})))
        spst_, st_ort_, _v, sp_tgt_, sp_off_ = S_.sensing_geometry(tsc)
        st_list = list(tsc.sensing_targets.values())
        half = [np.array([float(np.asarray(c.numpy()).ravel()[0]) for c in
                          (st.lcs_half_extents.x, st.lcs_half_extents.y, st.lcs_half_extents.z)]) for st in st_list]
        rot = [S_.rotation(motion[h_i][1][k]) for h_i in range(len(heads))]
        vel_k = np.array([motion[h_i][0][k] for h_i in range(len(heads))])
        return spst_, st_ort_, [np.where(sp_tgt_ == h_i)[0] for h_i in range(len(heads))], sp_off_, half, rot, vel_k

    el = np.asarray(PlanarArray(num_rows=rows, num_cols=cols, pattern=pattern, polarization=pol)
                    .positions(lam).numpy(), float).reshape(3, rows * cols).T
    book = sd.dft_codebook(rows, cols)
    W = np.stack([sd.beam_weights(el, d, lam) for d in book], axis=1)       # [el, beam]

    pairs = [(i, i) for i in range(G)]
    if not args.no_bistatic and G > 1:
        pairs += [(i, j) for i in range(G) for j in range(G) if i != j]
    p_re = 10 ** ((args.tx_epre_dbm - 30.0) / 10.0)
    n0_re = K_B * 290.0 * 10 ** (args.noise_figure_db / 10.0) * args.scs
    out = {pi_: np.full((n_real * len(heads), len(pts)), -np.inf) for pi_ in range(len(pairs))}

    # One point per leg trace: with diffraction PathSolver's legs to a receiver depend on the other
    # receivers in the trace, so each point goes alone, as sense.py traces each target alone.
    B = 1
    for b0 in range(0, len(pts), B):
        P = pts[b0:b0 + B]
        spst, st_ort, by_head, sp_off, box_half, box_rot, vel = target_at(b0)
        legs.remove(list(legs.receivers))
        idx = {}
        rcv = []
        seen = {}
        for k, x in enumerate(P):
            for h_i in range(len(heads)):
                for g in by_head[h_i]:
                    q = x + sp_off[g]
                    key = (k,) + tuple(np.round(q, 3))           # one receiver per distinct position
                    if key not in seen:
                        seen[key] = len(rcv)
                        rcv.append(Receiver(name=f"p{len(rcv)}", position=[float(v) for v in q]))
                    idx[(k, h_i, int(g))] = seen[key]
        legs.add(rcv)
        # Default generator, as sense.py's legs (the deterministic one runs a 16 GB card out of memory).
        lp = PathSolver()(legs, max_depth=max(1, depth_total - 1), los=bool(args.los),
                          specular_reflection=bool(args.specular), diffuse_reflection=False,
                          refraction=bool(args.refraction), diffraction=True, edge_diffraction=False,
                          synthetic_array=True, samples_per_src=max(int(args.samples_per_src or 0), S_.LEG_SAMPLES),
                          max_num_paths_per_src=max(int(args.max_paths_per_src or 1_000_000), S_.LEG_PATH_CAP),
                          seed=int(args.seed) * 1000)                 # sense.py's seed for frame 1
        L = S_.leg_arrays(lp, fc)
        for pi_, (i, j) in enumerate(pairs):
            ti, ri = i, G + j
            combos = [(b, b) for b in range(W.shape[1])] if i == j else \
                [(b, c) for b in range(W.shape[1]) for c in range(W.shape[1])]
            for k, x in enumerate(P):
                u_tx, u_rx = x - tx_pos[i], rx_pos[j] - x
                L_geo = np.linalg.norm(u_tx) + np.linalg.norm(u_rx)
                u_tx = u_tx / np.linalg.norm(u_tx)
                u_rx = u_rx / np.linalg.norm(u_rx)
                l0 = int(round(L_geo / sd.C / K["tau_bin"]))
                ls_ = np.arange(max(0, l0 - hr), l0 + hr + 1)
                tau_c = ls_ * K["tau_bin"]
                per_head = []
                for h_i in range(len(heads)):
                    # Every leg pair of every scattering point of the target at this heading.
                    G1, G2, KI, KS, TAU, SPI = [], [], [], [], [], []
                    for g in by_head[h_i]:
                        s = idx[(k, h_i, int(g))]
                        Pv = np.where(L["valid"][s, ti])[0]
                        Qv = np.where(L["valid"][s, ri])[0]
                        Pv = Pv[~S_.legs_through_own_body(L, s, ti, Pv, tx_pos[i], x, box_rot[h_i], box_half[h_i])]
                        Qv = Qv[~S_.legs_through_own_body(L, s, ri, Qv, rx_pos[j], x, box_rot[h_i], box_half[h_i])]
                        if Pv.size == 0 or Qv.size == 0:
                            continue
                        pp, qq = np.meshgrid(Pv, Qv, indexing="ij")
                        pp, qq = pp.ravel(), qq.ravel()
                        ok = L["depth"][s, ti, pp] + L["depth"][s, ri, qq] + 1 <= depth_total
                        pp, qq = pp[ok], qq[ok]
                        if pp.size == 0:
                            continue
                        G1.append(L["a"][s, :, ti, :, pp]); G2.append(L["a"][s, :, ri, :, qq])
                        KI.append(-S_._unit(L["th"][s, ti, pp], L["ph"][s, ti, pp]))
                        KS.append(S_._unit(L["th"][s, ri, qq], L["ph"][s, ri, qq]))
                        TAU.append(L["tau"][s, ti, pp] + L["tau"][s, ri, qq])
                        SPI.append(np.full(pp.size, int(g)))
                    if not G1:
                        per_head.append(None)
                        continue
                    k_i, k_s = np.concatenate(KI), np.concatenate(KS)
                    tau_all = np.concatenate(TAU)
                    fd_all = (vel[h_i] @ (k_s - k_i).T) / lam
                    f0 = float(vel[h_i] @ (u_rx - u_tx)) / lam
                    q0 = int(round(f0 / (K["dop_bin"] / 2)))
                    nu_c = np.arange(q0 - hd, q0 + hd + 1) * (K["dop_bin"] / 2)
                    Rk = _R(K, tau_c[None, :] - tau_all[:, None])                    # [path, l]
                    Dk = _D(K, nu_c[None, :] - fd_all[:, None]) \
                        - _tone_mean(K, fd_all)[:, None] * _D(K, nu_c)[None, :]       # with the clutter filter
                    per_head.append({"g1": np.concatenate(G1), "g2": np.concatenate(G2), "k_i": k_i, "k_s": k_s,
                                     "sp": np.concatenate(SPI), "Rk": Rk, "Dk": Dk})
                live = [h_i for h_i in range(len(heads)) if per_head[h_i] is not None]
                if not live:
                    continue
                KI_all = np.concatenate([per_head[h]["k_i"] for h in live])
                KS_all = np.concatenate([per_head[h]["k_s"] for h in live])
                SP_all = np.concatenate([per_head[h]["sp"] for h in live])
                ST_all = np.concatenate([np.full(per_head[h]["sp"].size, h) for h in live])
                bounds = np.cumsum([0] + [per_head[h]["sp"].size for h in live])
                for r in range(n_real):
                    Jr, Ji = spst.eval_jones_matrix(
                        mi.Vector3f(*[mi.Float(KI_all[:, c]) for c in range(3)]),
                        mi.Vector3f(*[mi.Float(KS_all[:, c]) for c in range(3)]),
                        st_ort, mi.UInt(ST_all.astype(np.uint32)), mi.UInt(SP_all.astype(np.uint32)),
                        int(args.seed + 1000 * r))
                    J_all = np.empty((SP_all.size, 2, 2), complex)
                    for a_ in range(2):
                        for b_ in range(2):
                            J_all[:, a_, b_] = np.asarray(Jr[a_][b_].numpy(), float) + 1j * np.asarray(Ji[a_][b_].numpy(), float)
                    J_all[:, :, 1] *= -1.0                         # incoming leg's basis, as sense.diffracted_echoes
                    for n_h, h_i in enumerate(live):
                        ph_ = per_head[h_i]
                        J = J_all[bounds[n_h]:bounds[n_h + 1]]
                        A = math.sqrt(4 * math.pi) / lam * np.einsum("npr,npq,nqt->nrt", ph_["g2"], J, ph_["g1"])
                        best = 0.0
                        for b, c in combos:
                            alpha = np.einsum("r,nrt,t->n", W[:, c], A, W[:, b])
                            resp = np.einsum("n,nl,nq->lq", alpha, ph_["Rk"], ph_["Dk"])
                            best = max(best, float(np.max(np.abs(resp) ** 2)))
                        out[pi_][r * len(heads) + h_i, b0 + k] = 10 * np.log10(
                            max(p_re * best / (n0_re * K["noise_gain"]), 1e-300))
        if (b0 + B) % 50 == 0 or b0 + B >= len(pts):
            log(f"[sense-coverage] exact: {min(b0 + B, len(pts))}/{len(pts)} points")
    return out, pairs


def run_exact(args, m, txs, ort, fc, lam, rows, cols, pattern, pol, ground, scene, lo, hi, n_mat):
    """--exact: the coherent map (or --points-json points), written like the fast map's output."""
    import mitsuba as mi
    lon0, lat0 = m["crs"]["origin_lonlat"]
    if args.points_json:
        xy = np.asarray(json.loads(open(args.points_json).read()), float)[:, :2]
        grid_shape = None
    else:
        cs = float(args.exact_cell)
        xs = lo[0] + cs / 2 + np.arange(max(1, int((hi[0] - lo[0]) // cs))) * cs
        ys = lo[1] + cs / 2 + np.arange(max(1, int((hi[1] - lo[1]) // cs))) * cs
        X, Y = np.meshgrid(xs, ys)
        xy = np.column_stack([X.ravel(), Y.ravel()])
        grid_shape = X.shape
    z = ground.height(xy) + args.height_m
    pts_all = np.column_stack([xy, z])
    o = mi.Point3f(*[mi.Float(pts_all[:, k] + (0.01 if k == 2 else 0.0)) for k in range(3)])
    si = scene.mi_scene.ray_intersect(mi.Ray3f(o, mi.Vector3f(0.0, 0.0, 1.0)))
    inside = np.asarray(si.is_valid().numpy(), bool) & (np.asarray(si.n.z.numpy(), float) > 0.0)
    pts = pts_all[~inside]
    otype, model = CLASSES[args.cls]
    heads = (np.array([math.radians(args.heading_deg)]) if args.heading_deg is not None
             else np.radians(np.arange(args.headings) * 360.0 / args.headings))
    yaws = math.pi / 2 - heads
    fluct = not args.no_sigma_s
    n_real = max(1, int(args.realizations)) if fluct else 1
    log = lambda s: print(s, file=sys.stderr, flush=True)
    log(f"[sense-coverage] exact (coherent, full polarisation): {len(pts)} points, {heads.size} heading(s), "
        f"{n_real} realisation(s) of the RCS draws")
    snr, pairs = exact_points(args, m, txs, ort, fc, lam, rows, cols, pattern, pol, ground, pts, heads, yaws,
                              otype, model, fluct, n_real, log)
    n_sc = 12 * args.prb
    cf_guard, n_train, n_eff = cfar_cells(args.n_symbols, n_sc)
    tab_db = np.arange(-30.0, 60.0, 0.05)
    tab_pd = pd_table(args.pfa, n_eff, tab_db)
    names = [txs[i]["name"] if i == j else f"{txs[i]['name']} -> {txs[j]['name']}" for i, j in pairs]
    pd_p, snr_p = [], []
    for pi_ in range(len(pairs)):
        sd_ = snr[pi_]
        pd_p.append(np.mean(np.interp(sd_, tab_db, tab_pd, left=0.0, right=1.0), axis=0))
        with np.errstate(divide="ignore"):
            snr_p.append(10 * np.log10(np.maximum(np.mean(10 ** (sd_ / 10), axis=0), 1e-300)))
    P, Sm = np.stack(pd_p), np.stack(snr_p)
    best_pd, best_snr = P.max(axis=0), Sm.max(axis=0)
    pair_rows = [{"pair": names[k], "mode": "monostatic" if i == j else "bistatic",
                  "area_pd_90": float(np.mean(P[k] >= 0.9)), "area_pd_50": float(np.mean(P[k] >= 0.5))}
                 for k, (i, j) in enumerate(pairs)]
    stats = {"cells": int(len(pts_all)), "cells_inside_buildings": int(inside.sum()), "cells_reached": int(len(pts)),
             "area_pd_90": float(np.mean(best_pd >= 0.9)) if len(pts) else 0.0,
             "area_pd_50": float(np.mean(best_pd >= 0.5)) if len(pts) else 0.0}
    inputs = {"mode": "exact", "cls": args.cls, "object_type": otype, "rcs_model": model, "height_m": args.height_m,
              "speed_mps": args.speed_mps, "heading_deg": args.heading_deg, "headings": int(heads.size),
              "realizations": n_real, "rcs_fluctuation": fluct, "pfa": args.pfa, "n_symbols": args.n_symbols,
              "prb": args.prb, "scs_hz": args.scs, "re_share": 1.0, "tx_epre_dbm": args.tx_epre_dbm,
              "noise_figure_db": args.noise_figure_db,
              "noise_dbm_per_re": float(sd.w_to_dbm(K_B * 290.0 * 10 ** (args.noise_figure_db / 10.0) * args.scs)),
              "panel": [rows, cols], "pattern": pattern, "carrier_hz": fc, "exact_cell_m": args.exact_cell,
              "hypothetical_panel": bool(args.hypothetical_panel), "hypothetical_cell": bool(args.hypothetical_cell),
              "polarisation": "full (dual-polarised legs, the target's TR 38.901 cross-polarisation matrix)",
              "scattering_materials": int(n_mat), "ground": f"{args.height_m:g} m above the scene's ground"}
    from sense import MICRO_DOPPLER_NOTE
    not_inc = [MICRO_DOPPLER_NOTE,
               "echoes through diffuse scattering (the scene's S > 0) - a run draws them; this map does not",
               "phase noise and static-scene residue (a sensing run computes them)",
               "fusion of several sensing pairs (each pair detects alone; the map shows the best)"]
    out = {"type": "coverage_overlay", "metric": "pd", "mode": "exact", "stats": stats, "pairs": pair_rows,
           "inputs": inputs, "not_included": not_inc}
    if grid_shape is not None:
        full_pd = np.full(len(pts_all), np.nan); full_pd[~inside] = best_pd
        full_snr = np.full(len(pts_all), np.nan); full_snr[~inside] = best_snr
        gp, gs = full_pd.reshape(grid_shape), full_snr.reshape(grid_shape)
        cc = pts_all.reshape(grid_shape + (3,))
        tl = fromENU(cc[0, 0, 0], cc[0, 0, 1], lon0, lat0)
        tr = fromENU(cc[0, -1, 0], cc[0, -1, 1], lon0, lat0)
        br = fromENU(cc[-1, -1, 0], cc[-1, -1, 1], lon0, lat0)
        bl = fromENU(cc[-1, 0, 0], cc[-1, 0, 1], lon0, lat0)
        out.update(images={"pd": render(gp, 0.0, 1.0, "magma", floor=0.05), "snr": render(gs, 0.0, 40.0, floor=0.0)},
                   scales={"pd": [0.0, 1.0], "snr": [0.0, 40.0]}, units={"pd": "", "snr": "dB"},
                   coordinates=[tl, tr, br, bl])
        out["image"] = out["images"]["pd"]
        grid_path = (args.out[:-5] if args.out.endswith(".json") else args.out) + ".npz"
        np.savez_compressed(grid_path, cell_centers=cc, pd=gp, snr_db=gs, inside_building=inside.reshape(grid_shape),
                            pairs=np.array(names), axes=np.array("cell_centers[y,x,enu]; pd and snr_db [y,x]"))
        out["grid"] = grid_path
    else:
        out["points"] = [{"enu_m": [round(float(v), 2) for v in pts_all[q]], "inside_building": bool(inside[q])}
                         for q in range(len(pts_all))]
        kk = np.where(~inside)[0]
        for n_, q in enumerate(kk):
            out["points"][q].update({"pd": {names[k]: round(float(P[k, n_]), 4) for k in range(len(pairs))},
                                     "snr_db": {names[k]: round(float(Sm[k, n_]), 2) for k in range(len(pairs))}})
    with open(args.out, "w") as f:
        json.dump(out, f)
    print(json.dumps({"ok": True, "out": args.out, "stats": stats, "pairs": pair_rows}))
    return 0


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("manifest")
    ap.add_argument("--scene", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--cls", required=True, choices=sorted(CLASSES))
    ap.add_argument("--height-m", type=float, required=True, help="target height above the ground")
    ap.add_argument("--cell-size", type=float, default=5.0)
    ap.add_argument("--beyond-m", type=float, default=0.0,
                    help="fast mode: extend the grid this far past the scene's box (with --box-scene, through the widened scene's real buildings; else open ground)")
    ap.add_argument("--box-scene", default=None, help="the designed scene, whose extent is the box, when --scene is the widened one (coverage_scene.py)")
    # 20 M rays on 5 m cells: measured on scene TEST (physics validation, 2026-10-16), the map's SNR at
    # the five of six drones (60 m up, 120-250 m out) above the run's -40 dB floor matched full sensing
    # runs to 2.5 dB; 4 M rays on 2 m cells left cells at 250 m empty.
    ap.add_argument("--samples", type=int, default=20_000_000, help="RadioMapSolver samples per gNB")
    ap.add_argument("--prb", type=int, required=True)
    ap.add_argument("--scs", type=float, required=True, help="subcarrier spacing [Hz]")
    ap.add_argument("--n-symbols", type=int, default=256, help="symbols per frame (the coherent interval)")
    ap.add_argument("--re-share", type=float, default=1.0,
                    help="share of the frame's resource elements that carry energy (1 = every RE)")
    ap.add_argument("--tx-epre-dbm", type=float, required=True, help="transmit energy per resource element")
    ap.add_argument("--noise-figure-db", type=float, default=5.0)
    ap.add_argument("--pfa", type=float, default=1e-6)
    ap.add_argument("--speed-mps", type=float, default=10.0,
                    help="target speed; the clutter filter removes what moves too little towards the radar")
    ap.add_argument("--headings", type=int, default=24, help="target headings averaged over")
    ap.add_argument("--draws", type=int, default=16, help="sigma_S draws per heading")
    ap.add_argument("--heading-deg", type=float, default=None,
                    help="one fixed heading (compass, clockwise from north) instead of an average")
    ap.add_argument("--no-sigma-s", action="store_true", help="sigma_S fixed to its mean (as a run without RCS fluctuation)")
    ap.add_argument("--no-bistatic", action="store_true")
    ap.add_argument("--exact", action="store_true",
                    help="coherent mode: the run's own echo physics and processing at grid points (slower)")
    ap.add_argument("--exact-cell", type=float, default=25.0, help="grid spacing of the exact mode [m]")
    ap.add_argument("--points-json", default=None, help="exact mode at these [x, y] points (ENU m) instead of a grid")
    ap.add_argument("--realizations", type=int, default=4,
                    help="exact mode: independent draws of the TR 38.901 random RCS components (sigma_S, XPR, phases)")
    ap.add_argument("--hypothetical-panel", action="store_true", help="the panel is not the gNB's own (a what-if)")
    ap.add_argument("--hypothetical-cell", action="store_true", help="carrier/numerology not the gNB's own (a what-if)")
    # The scene's solver settings, as every other stage takes them (sionna_bridge._solver_flags).
    ap.add_argument("--max-depth", type=int, default=3)
    for name, dest, default in (("los", "los", True), ("specular", "specular", True), ("diffuse", "diffuse", False),
                                ("refraction", "refraction", True), ("diffraction", "diffraction", False),
                                ("edge-diffraction", "edge_diffraction", False)):
        g = ap.add_mutually_exclusive_group()
        g.add_argument(f"--{name}", dest=dest, action="store_true", default=default)
        g.add_argument(f"--no-{name}", dest=dest, action="store_false")
    ap.add_argument("--array-pattern", default=None)
    ap.add_argument("--array-pol", default=None)
    ap.add_argument("--array-rows", type=int, default=None)
    ap.add_argument("--array-cols", type=int, default=None)
    ap.add_argument("--rx-pattern", default="iso")
    ap.add_argument("--rx-pol", default="V")
    ap.add_argument("--freq-hz", type=float, default=None)
    ap.add_argument("--seed", type=int, default=42)
    ap.add_argument("--scattering-coefficient", type=float, default=None)
    for unused in ("--samples-per-src", "--max-paths-per-src", "--num-taps"):
        ap.add_argument(unused, default=None)        # accepted for one call shape; unused here
    ap.add_argument("--no-synthetic-array", action="store_true")
    args = ap.parse_args()
    if not 0.0 < args.re_share <= 1.0:
        sys.exit("--re-share must be in (0, 1]")
    if not 0.0 <= args.height_m <= 2000.0:
        sys.exit("--height-m must be 0..2000")

    m = load_manifest(args.manifest)
    lon0, lat0 = m["crs"]["origin_lonlat"]
    rf = rfmod.tx_rf(m)
    arr = rf.get("array", {})
    txs = [n for n in m["nodes"] if n["type"] in ("gnb", "tower")]
    if not txs:
        sys.exit("need at least one gNB")

    import mitsuba as mi
    import drjit as dr
    from sionna.rt import PlanarArray, RadioMapSolver, Transmitter, load_scene
    from sionna.rt.rcs import TR38901SensingTarget
    from sionna.rt.rcs.tr38901.parameters import get_target_parameters
    from sionna.rt.utils import rotation_matrix

    fc = float(args.freq_hz or rf.get("freq_hz", 3.48942e9))
    lam = sd.wavelength(fc)
    scene = load_scene(args.scene)
    scene.frequency = fc
    rows = int(args.array_rows or arr.get("rows", 1))
    cols = int(args.array_cols or arr.get("cols", 1))
    pattern = args.array_pattern or arr.get("pattern", "tr38901")
    pol = args.array_pol or arr.get("pol", "V")
    # One element of the panel for the radio map; the panel's beam gain is applied per cell below.
    scene.tx_array = PlanarArray(num_rows=1, num_cols=1, pattern=pattern, polarization=pol)
    scene.rx_array = PlanarArray(num_rows=1, num_cols=1, pattern=args.rx_pattern, polarization=args.rx_pol)
    ort = []
    for t in txs:
        o = rfmod.orientation_rad(t.get("rf", rf))
        ort.append(o)
        scene.add(Transmitter(name=t["name"], position=[float(v) for v in t["enu_m"]], orientation=o, power_dbm=0.0))
    n_mat = rfmod.apply_scattering(scene, args.scattering_coefficient)

    # The grid: on a scene with a ground mesh, a surface at the height above the ground under each
    # cell, measured exactly as a sensing run places its targets (sense.Ground: rays cast down on
    # the scene's mesh-ground); else a plane at the height over flat ground.
    from sense import Ground, MICRO_DOPPLER_NOTE
    ground = Ground(scene, args.scene)
    bb = scene.mi_scene.bbox()
    lo = np.asarray(bb.min, dtype=float).ravel()
    hi = np.asarray(bb.max, dtype=float).ravel()
    scene_lo, scene_hi = lo.copy(), hi.copy()                  # what the traced scene covers (ground and buildings)
    if args.box_scene:
        # Tracing the widened scene (coverage_scene.py): the box is still the designed scene's.
        bb0 = load_scene(args.box_scene).mi_scene.bbox()
        lo = np.asarray(bb0.min, dtype=float).ravel()
        hi = np.asarray(bb0.max, dtype=float).ravel()
    box_lo, box_hi = lo.copy(), hi.copy()                      # the built area; exact mode stays inside it
    beyond = 0.0 if args.exact else max(0.0, float(args.beyond_m))
    if beyond:
        lo = lo - np.array([beyond, beyond, 0.0])
        hi = hi + np.array([beyond, beyond, 0.0])

    def ground_z(xy):
        """Ground height; beyond the traced scene (no ground mesh) the height at the nearest point of its edge."""
        return ground.height(np.clip(xy, scene_lo[:2], scene_hi[:2]))

    plane, grid_shape = {}, None
    if ground.ground is not None:
        import tempfile
        import trimesh
        cs = float(args.cell_size)
        nx = max(1, int((hi[0] - lo[0]) // cs))
        ny = max(1, int((hi[1] - lo[1]) // cs))
        vx = lo[0] + np.arange(nx + 1) * cs
        vy = lo[1] + np.arange(ny + 1) * cs
        X, Y = np.meshgrid(vx, vy)
        xy = np.column_stack([X.ravel(), Y.ravel()])
        V = np.column_stack([xy, ground_z(xy) + args.height_m])
        F = []
        for j_ in range(ny):
            for i_ in range(nx):
                a, b, c, d = (j_ * (nx + 1) + i_, j_ * (nx + 1) + i_ + 1,
                              (j_ + 1) * (nx + 1) + i_ + 1, (j_ + 1) * (nx + 1) + i_)
                F += [[a, b, c], [a, c, d]]
        ply = tempfile.NamedTemporaryFile(suffix=".ply", delete=False).name
        trimesh.Trimesh(V, np.asarray(F), process=False).export(ply)
        plane = {"measurement_surface": mi.load_dict({"type": "ply", "filename": ply})}
        grid_shape = (ny, nx)
        ground_note = f"{args.height_m:g} m above the scene's ground mesh"
    else:
        plane = {"center": [float((lo[0] + hi[0]) / 2), float((lo[1] + hi[1]) / 2), float(args.height_m)],
                 "size": [float(hi[0] - lo[0]), float(hi[1] - lo[1])], "orientation": [0.0, 0.0, 0.0]}
        ground_note = f"{args.height_m:g} m above flat ground"
    print(f"[sense-coverage] {args.cls} at {ground_note}, {len(txs)} gNB(s), carrier {fc / 1e9:.5f} GHz", file=sys.stderr)
    if args.exact:
        return run_exact(args, m, txs, ort, fc, lam, rows, cols, pattern, pol, ground, scene, box_lo, box_hi, n_mat)

    rm = RadioMapSolver()(scene, cell_size=[args.cell_size, args.cell_size], samples_per_tx=args.samples,
                          max_depth=args.max_depth, los=args.los, specular_reflection=args.specular,
                          diffuse_reflection=args.diffuse, refraction=args.refraction,
                          diffraction=args.diffraction, edge_diffraction=args.edge_diffraction,
                          seed=args.seed, **plane)
    pg = np.asarray(rm.path_gain, dtype=float)                       # [tx, ...]
    if grid_shape is not None:
        ny, nx = grid_shape
        cc = np.asarray(rm.cell_centers).T.reshape(ny, nx, 2, 3).mean(axis=2)
        pg = pg.reshape(len(txs), ny, nx, 2).mean(axis=3)               # a cell is its two triangles
    else:
        cc = np.asarray(rm.cell_centers)
        ny, nx = cc.shape[:2]
    pts = cc.reshape(-1, 3)
    pg = pg.reshape(len(txs), -1)
    # The box as the grid without the extension covered it: whole cells from its lower corner (a partial strip at
    # the far edges was never a cell), so the box figures stay what they were before the extension.
    cs_ = float(args.cell_size)
    g_hi = box_lo[:2] + np.floor((box_hi[:2] - box_lo[:2]) / cs_) * cs_
    outside_box = ((pts[:, 0] < box_lo[0]) | (pts[:, 0] > g_hi[0]) | (pts[:, 1] < box_lo[1]) | (pts[:, 1] > g_hi[1]))
    in_box = ~outside_box

    # A target cannot be inside a building: a ray straight up from inside a closed building leaves
    # through its roof from the inside (the face points along the ray).
    o = mi.Point3f(*[mi.Float(pts[:, k] + (0.01 if k == 2 else 0.0)) for k in range(3)])
    si = scene.mi_scene.ray_intersect(mi.Ray3f(o, mi.Vector3f(0.0, 0.0, 1.0)))
    hit = np.asarray(si.is_valid().numpy(), bool)
    nz = np.asarray(si.n.z.numpy(), float)
    inside = hit & (nz > 0.0)

    # The panel's best DFT beam towards each cell (line of sight direction, panel frame).
    tx_pos = np.array([[float(v) for v in t["enu_m"]] for t in txs])
    gain = np.ones((len(txs), pts.shape[0]))
    if rows * cols > 1:
        el = np.asarray(PlanarArray(num_rows=rows, num_cols=cols, pattern=pattern, polarization=pol)
                        .positions(lam).numpy(), float).reshape(3, rows * cols).T   # [n_el, 3] (sense.panel_positions)
        beams = sd.dft_codebook(rows, cols)
        W = np.stack([sd.beam_weights(el, b[None, :], lam) for b in beams], axis=1)   # [n_el, n_beam]
        for i in range(len(txs)):
            mr = rotation_matrix(mi.Point3f(*[float(v) for v in ort[i]]))      # panel frame -> world
            R = np.array([[float(np.asarray(mr[a_][b_]).ravel()[0]) for b_ in range(3)] for a_ in range(3)])
            u = pts - tx_pos[i]
            u /= np.linalg.norm(u, axis=1, keepdims=True)
            u_lcs = u @ R                                               # world -> panel frame
            a = sd.array_response(el, u_lcs, lam)                        # [n_el, n_pts]
            gain[i] = np.max(np.abs(W.conj().T @ a) ** 2, axis=0)        # array gain, <= n_el

    # The target's RCS for this geometry, from Sionna's own TR 38.901 model of the class.
    otype, model = CLASSES[args.cls]
    tscene = load_scene()
    from sense import TARGET_DIMS
    tgt = TR38901SensingTarget("t", otype, model_type=model, position=[0.0, 0.0, 0.0], orientation=[0.0, 0.0, 0.0],
                               **TARGET_DIMS.get(otype, {}))
    tscene.add(tgt)
    spst = tgt.scattering_model.spst
    n_sp = int(mi.Point3f(spst.lcs_positions).x.numpy().size) if hasattr(spst, "lcs_positions") else 1
    params = get_target_parameters(otype, model)
    std = 0.0 if args.no_sigma_s else float(params.sigma_s_db)
    # Compass headings (clockwise from north), as targets.json stores them; Sionna's yaw is
    # 90 deg - heading (sense.py builds its targets the same way).
    heads = (np.array([math.radians(args.heading_deg)]) if args.heading_deg is not None
             else np.radians(np.arange(args.headings) * 360.0 / args.headings))
    yaws = math.pi / 2 - heads
    rng = np.random.default_rng(args.seed)
    mu = -0.05 * math.log(10.0) * std ** 2                             # linear mean 1 (Sionna: -ln10/20 std^2)
    ss_db = np.minimum(rng.normal(mu, std, (heads.size, max(1, args.draws if std else 1))), mu + 3 * std)

    # Each cell's target climbs with the ground and points along its motion, as a run's would.
    climbs = [climb_over_ground(ground, pts[:, :2], h, args.speed_mps) for h in heads]     # [head][pts]

    def rcs(k_i, k_s):
        """Mean-free RCS sigma(k_i, k_s) [m^2] for every heading: [n_head, n_pts]. sigma_S comes later."""
        out = np.zeros((heads.size, k_i.shape[0]))
        for h_i, h in enumerate(heads):
            Rw = rotations(motion_at(climbs[h_i], h, args.speed_mps)[1])    # [pts, 3, 3] body -> world
            ki = np.einsum("nj,njk->nk", k_i, Rw)                           # world -> body: v^T R
            ks = np.einsum("nj,njk->nk", k_s, Rw)
            for p in range(max(1, n_sp)):
                sig = spst.eval_rcs(mi.Vector3f(*[mi.Float(ki[:, k]) for k in range(3)]),
                                    mi.Vector3f(*[mi.Float(ks[:, k]) for k in range(3)]),
                                    mi.Point3f(0.0, 0.0, 0.0), mi.UInt(np.zeros(ki.shape[0], np.uint32)),
                                    mi.UInt(np.full(ki.shape[0], p, np.uint32)), 0)
                out[h_i] += np.asarray(sig.numpy(), float)
        return out

    n_sc = 12 * args.prb
    p_re = 10 ** ((args.tx_epre_dbm - 30.0) / 10.0)
    n0 = K_B * 290.0 * 10 ** (args.noise_figure_db / 10.0) * args.scs
    n_int = args.n_symbols * n_sc * args.re_share
    cf_guard, n_train, n_eff = cfar_cells(args.n_symbols, n_sc)
    w_loss = window_loss(args.n_symbols, n_sc)
    t_sym = (1.0 + 144.0 / 2048.0) / args.scs                            # symbol with normal CP, as sense.py
    cf_nu, cf_gain = clutter_filter_gain(args.n_symbols)
    tab_db = np.arange(-30.0, 60.0, 0.05)
    tab_pd = pd_table(args.pfa, n_eff, tab_db)
    t_cp = 144.0 / 2048.0 / args.scs                                     # normal cyclic prefix
    cp_path_m = sd.C * t_cp                                              # total path length within the CP

    pairs = [(i, i) for i in range(len(txs))]
    if not args.no_bistatic and len(txs) > 1:
        pairs += [(i, j) for i in range(len(txs)) for j in range(len(txs)) if i != j]
    ok = ~inside
    pd_maps, snr_maps, pair_rows = [], [], []
    for (i, j) in pairs:
        to_tx = tx_pos[i] - pts
        to_rx = tx_pos[j] - pts
        r_tx = np.linalg.norm(to_tx, axis=1)
        r_rx = np.linalg.norm(to_rx, axis=1)
        k_i = -to_tx / r_tx[:, None]                                     # travelling from the tx to the target
        k_s = to_rx / r_rx[:, None]                                      # and on to the receiver
        sig = rcs(k_i, k_s)                                              # [head, pts]
        base = p_re * 4 * math.pi / lam ** 2 * pg[i] * pg[j] * gain[i] * gain[j] / n0 * n_int * w_loss
        reached = ok & (pg[i] > 0) & (pg[j] > 0)
        snr_db = np.full(pts.shape[0], -np.inf)
        pd = np.zeros(pts.shape[0])
        # Doppler of the echo for every heading: v . (unit to tx + unit to rx) / lambda, and what
        # the clutter filter leaves of it.
        u_sum = to_tx / r_tx[:, None] + to_rx / r_rx[:, None]
        fd = np.stack([np.einsum("pj,pj->p", motion_at(climbs[h_i], h, args.speed_mps)[0], u_sum)
                       for h_i, h in enumerate(heads)]) / lam                       # [head, pts]
        nu = (fd * t_sym + 0.5) % 1.0 - 0.5
        keep = np.interp(nu, cf_nu, cf_gain)
        with np.errstate(divide="ignore"):
            sdb = 10 * np.log10(np.maximum(base[None, :] * sig * keep, 1e-300))   # [head, pts], sigma_S = 1
        # Average over headings and sigma_S draws: Pd of every (heading, draw) from the table.
        acc = np.zeros(pts.shape[0])
        for h_i in range(heads.size):
            for d_db in ss_db[h_i]:
                acc += np.interp(sdb[h_i] + d_db, tab_db, tab_pd, left=0.0, right=1.0)
        pd = np.where(reached, acc / ss_db.size, np.nan)
        snr_db = np.where(reached, 10 * np.log10(np.maximum(np.mean(10 ** (sdb / 10), axis=0), 1e-300)), np.nan)
        pd_maps.append(pd)
        snr_maps.append(snr_db)
        beyond_cp = (r_tx + r_rx) > cp_path_m
        name = txs[i]["name"] if i == j else f"{txs[i]['name']} -> {txs[j]['name']}"
        valid = np.isfinite(pd) & in_box                                # area figures: the built area
        pair_rows.append({"pair": name, "mode": "monostatic" if i == j else "bistatic",
                          "area_pd_90": float(np.mean(pd[valid] >= 0.9)) if valid.any() else 0.0,
                          "area_pd_50": float(np.mean(pd[valid] >= 0.5)) if valid.any() else 0.0,
                          "cells_beyond_cp": int(np.sum(beyond_cp & valid))})
        print(f"[sense-coverage] {name}: Pd >= 0.9 on {100 * pair_rows[-1]['area_pd_90']:.1f}% of the cells a target "
              f"can be in, >= 0.5 on {100 * pair_rows[-1]['area_pd_50']:.1f}%", file=sys.stderr)

    P = np.stack(pd_maps)
    S = np.stack(snr_maps)
    with np.errstate(invalid="ignore"):
        best_pd = np.where(np.all(np.isnan(P), axis=0), np.nan, np.nanmax(np.where(np.isnan(P), -1, P), axis=0))
        best_snr = np.where(np.all(np.isnan(S), axis=0), np.nan, np.nanmax(np.where(np.isnan(S), -np.inf, S), axis=0))
    best_pair = np.where(np.isnan(best_pd), -1, np.argmax(np.where(np.isnan(P), -1, P), axis=0))
    grid = lambda v: v.reshape(ny, nx)
    tl = fromENU(cc[0, 0, 0], cc[0, 0, 1], lon0, lat0)
    tr = fromENU(cc[0, -1, 0], cc[0, -1, 1], lon0, lat0)
    br = fromENU(cc[-1, -1, 0], cc[-1, -1, 1], lon0, lat0)
    bl = fromENU(cc[-1, 0, 0], cc[-1, 0, 1], lon0, lat0)
    valid = np.isfinite(best_pd) & in_box
    stats = {"cells": int(in_box.sum()), "cells_inside_buildings": int((inside & in_box).sum()),
             "cells_reached": int(valid.sum()),
             "area_pd_90": float(np.mean(best_pd[valid] >= 0.9)) if valid.any() else 0.0,
             "area_pd_50": float(np.mean(best_pd[valid] >= 0.5)) if valid.any() else 0.0}
    if beyond:
        vo = np.isfinite(best_pd) & outside_box
        stats["beyond_box"] = {"margin_m": beyond, "cells": int(outside_box.sum()), "cells_reached": int(vo.sum()),
                               "area_pd_90": float(np.mean(best_pd[vo] >= 0.9)) if vo.any() else 0.0,
                               "area_pd_50": float(np.mean(best_pd[vo] >= 0.5)) if vo.any() else 0.0,
                               "cells_pd_50": int(np.sum(best_pd[vo] >= 0.5)) if vo.any() else 0}
    grid_path = (args.out[:-5] if args.out.endswith(".json") else args.out) + ".npz"
    np.savez_compressed(grid_path, cell_centers=cc, pd=grid(best_pd), snr_db=grid(best_snr),
                        best_pair=grid(best_pair), pd_per_pair=P.reshape(len(pairs), ny, nx),
                        snr_db_per_pair=S.reshape(len(pairs), ny, nx), inside_building=grid(inside),
                        outside_box=grid(outside_box),
                        pairs=np.array([r["pair"] for r in pair_rows]),
                        axes=np.array("cell_centers[y,x,enu]; pd and snr_db [y,x]; *_per_pair [pair,y,x]"))
    out = {"type": "coverage_overlay", "metric": "pd", "mode": "fast",
           "images": {"pd": render(grid(best_pd), 0.0, 1.0, "magma", floor=0.05, pale=grid(outside_box)),
                      "snr": render(grid(best_snr), 0.0, 40.0, floor=0.0, pale=grid(outside_box))},
           "beyond_box_m": beyond,
           "box_coordinates": [fromENU(box_lo[0], box_hi[1], lon0, lat0), fromENU(box_hi[0], box_hi[1], lon0, lat0),
                               fromENU(box_hi[0], box_lo[1], lon0, lat0), fromENU(box_lo[0], box_lo[1], lon0, lat0)],
           "scales": {"pd": [0.0, 1.0], "snr": [0.0, 40.0]}, "units": {"pd": "", "snr": "dB"},
           "image": None, "coordinates": [tl, tr, br, bl], "stats": stats, "pairs": pair_rows,
           "grid": grid_path,
           "inputs": {"cls": args.cls, "object_type": otype, "rcs_model": model, "height_m": args.height_m,
                      "ground": ground_note, "pfa": args.pfa, "n_symbols": args.n_symbols, "prb": args.prb,
                      "scs_hz": args.scs, "re_share": args.re_share, "tx_epre_dbm": args.tx_epre_dbm,
                      "speed_mps": args.speed_mps, "heading_deg": args.heading_deg,
                      "noise_figure_db": args.noise_figure_db, "noise_dbm_per_re": float(sd.w_to_dbm(n0)),
                      "windows": list(WINDOWS), "window_loss_db": round(-10 * math.log10(w_loss), 2),
                      "panel": [rows, cols], "pattern": pattern, "headings": int(heads.size),
                      "carrier_hz": fc, "hypothetical_panel": bool(args.hypothetical_panel), "mode": "fast",
                      "polarisation": ("the target's co-polar response, exactly (eval_rcs equals the TR 38.901 Jones "
                                       "matrix's co-polar element); depolarisation along reflected paths left out - "
                                       "exact mode has full polarisation"),
                      "hypothetical_cell": bool(args.hypothetical_cell),
                      "sigma_s_std_db": std, "sigma_s_draws": int(ss_db.shape[1]),
                      "cfar": {"guard": list(cf_guard), "train": list(CFAR_TRAIN), "n_train": int(n_train),
                               "n_effective": round(float(n_eff), 1)},
                      "scattering_materials": int(n_mat), "samples_per_gnb": args.samples, "cell_m": args.cell_size,
                      "cp_path_length_m": round(cp_path_m, 1)},
           "not_included": [MICRO_DOPPLER_NOTE,
                            f"inter-symbol interference beyond the cyclic prefix (total path > {cp_path_m:.0f} m): "
                            "those cells are counted in cells_beyond_cp",
                            "phase noise and static-scene residue (a sensing run computes them)",
                            "for a multi-element panel: the beam gain is that of the best beam towards the line of "
                            "sight; where the echo arrives over another path, the real best beam can do less",
                            "fusion of several sensing pairs (each pair detects alone; the map shows the best)"]}
    out["image"] = out["images"]["pd"]
    with open(args.out, "w") as f:
        json.dump(out, f)
    print(json.dumps({"ok": True, "out": args.out, "stats": stats, "pairs": pair_rows}))


if __name__ == "__main__":
    sys.exit(main())
