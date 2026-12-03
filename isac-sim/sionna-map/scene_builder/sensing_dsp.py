# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0

"""sensing_dsp.py - the radar half of ISAC, in numpy.

Sionna RT 2.2 traces the echoes (RCSSolver: transmitter -> target -> receiver, with delay,
Doppler and strength). Everything after that is ours: turning paths into an OFDM channel,
the range-Doppler map, removing static clutter, CFAR detection and angle estimation.

Sionna PHY 2.2 has a sionna.phy.isac module, but it is a handful of plain DFTs and a beamscan
on top of PyTorch (5.8 GB of wheels). These are the same operations with windowing, clutter
removal and detection added, and they agree with it to the bin.

Conventions
  - Frequencies in Hz, times in s, distances in m, powers in W unless a name ends in _db/_dbm.
  - A CFR is laid out [slow_time (OFDM symbol), subcarrier].
  - "Path length" is the bistatic range sum Rt + Rr = c * tau. For a monostatic radar the range
    is half of it; every function that returns range takes bistatic= to say which.
  - Radial velocity is positive when the target RECEDES (path length growing). The Doppler of
    a receding target is negative, so v = -f_D * lambda for the path length, and half of that
    (v = -f_D * lambda / 2) for a monostatic range.
"""
from __future__ import annotations

import math
from typing import Optional

import numpy as np

C = 299_792_458.0          # m/s
K_BOLTZMANN = 1.380649e-23  # J/K
T0 = 290.0                  # K, the noise-figure reference


# --------------------------------------------------------------------------- #
# What a configuration can resolve
# --------------------------------------------------------------------------- #
def wavelength(fc_hz: float) -> float:
    return C / fc_hz


def range_resolution(bandwidth_hz: float) -> float:
    """Monostatic range resolution c/(2B)."""
    return C / (2.0 * bandwidth_hz)


def max_unambiguous_range(scs_hz: float, comb: int = 1) -> float:
    """Monostatic range before the delay axis wraps: c / (2 * comb * scs)."""
    return C / (2.0 * comb * scs_hz)


def cp_limited_range(cp_s: float) -> float:
    """Monostatic range whose echo still lands inside the cyclic prefix: c * T_cp / 2."""
    return C * cp_s / 2.0


def velocity_resolution(fc_hz: float, t_obs_s: float) -> float:
    """Monostatic radial-velocity resolution lambda / (2 T_obs)."""
    return wavelength(fc_hz) / (2.0 * t_obs_s)


def max_unambiguous_velocity(fc_hz: float, t_rep_s: float) -> float:
    """Largest monostatic radial speed before Doppler wraps: lambda / (4 T_rep), i.e. +-this."""
    return wavelength(fc_hz) / (4.0 * t_rep_s)


def angular_resolution_deg(n_elements: int) -> float:
    """Approximate broadside resolution of an N-element half-wavelength array, 2/N rad."""
    return math.degrees(2.0 / n_elements)


# --------------------------------------------------------------------------- #
# Link budget
# --------------------------------------------------------------------------- #
def radar_rx_power(pt_w: float, rcs_m2: float, fc_hz: float, r_tx_m: float,
                   r_rx_m: Optional[float] = None, gt: float = 1.0, gr: float = 1.0) -> float:
    """Received echo power, the bistatic radar equation (monostatic when r_rx_m is None):

        Pr = Pt Gt Gr lambda^2 sigma / ((4 pi)^3 Rt^2 Rr^2)

    Gains are linear. This is exactly what RCSSolver reproduces in free space (measured:
    0.00000 dB from 10 m to 5 km on sionna-rt 2.2)."""
    r_rx_m = r_tx_m if r_rx_m is None else r_rx_m
    lam = wavelength(fc_hz)
    return pt_w * gt * gr * lam ** 2 * rcs_m2 / ((4.0 * math.pi) ** 3 * r_tx_m ** 2 * r_rx_m ** 2)


def noise_power_w(bandwidth_hz: float, nf_db: float = 7.0, temp_k: float = T0) -> float:
    """Thermal noise k T B raised by the noise figure: k * T0 * F * B."""
    return K_BOLTZMANN * temp_k * 10.0 ** (nf_db / 10.0) * bandwidth_hz


def dbm_to_w(dbm: float) -> float:
    return 10.0 ** ((dbm - 30.0) / 10.0)


def w_to_dbm(w):
    return 10.0 * np.log10(np.maximum(w, 1e-300)) + 30.0


# --------------------------------------------------------------------------- #
# OFDM channel from paths
# --------------------------------------------------------------------------- #
def subcarrier_freqs(n_sc: int, scs_hz: float) -> np.ndarray:
    """Baseband subcarrier offsets, centred on 0 (n_sc even: -n/2 .. n/2-1)."""
    return (np.arange(n_sc) - n_sc // 2) * scs_hz


def symbol_times(n_sym: int, t_sym_s: float) -> np.ndarray:
    return np.arange(n_sym) * t_sym_s


def cfr_from_paths(a, tau_s, doppler_hz, freqs_hz, times_s) -> np.ndarray:
    """H[t, f] = sum_p a_p exp(-j 2 pi f tau_p) exp(j 2 pi f_D,p t).

    a, tau_s and doppler_hz are 1-D over paths (complex amplitude including carrier phase,
    absolute delay, Doppler). Delays and amplitudes are held fixed over the interval, which is
    what Sionna's cir(num_time_steps=...) does too - fine within ~10 ms (measured drift 0.12 m),
    so callers re-solve between coherent intervals."""
    a = np.asarray(a, complex).ravel()
    tau = np.asarray(tau_s, float).ravel()
    fd = np.asarray(doppler_hz, float).ravel()
    f = np.asarray(freqs_hz, float).ravel()
    t = np.asarray(times_s, float).ravel()
    if not (a.size == tau.size == fd.size):
        raise ValueError("a, tau_s and doppler_hz must have one entry per path")
    delay_phase = np.exp(-2j * np.pi * np.outer(tau, f))          # [path, f]
    doppler_phase = np.exp(2j * np.pi * np.outer(t, fd))          # [t, path]
    return (doppler_phase * a[None, :]) @ delay_phase             # [t, f]


def add_noise(cfr: np.ndarray, noise_power_per_re: float, rng=None) -> np.ndarray:
    """Complex white Gaussian noise of the given power on every resource element."""
    rng = np.random.default_rng() if rng is None else rng
    s = math.sqrt(noise_power_per_re / 2.0)
    return cfr + s * (rng.standard_normal(cfr.shape) + 1j * rng.standard_normal(cfr.shape))


# --------------------------------------------------------------------------- #
# Range-Doppler processing
# --------------------------------------------------------------------------- #
def _window(name: Optional[str], n: int) -> np.ndarray:
    if name in (None, "none", "rect"):
        return np.ones(n)
    if name == "hann":
        return np.hanning(n)
    if name == "hamming":
        return np.hamming(n)
    if name == "blackmanharris":
        k = np.arange(n)
        return (0.35875 - 0.48829 * np.cos(2 * np.pi * k / (n - 1))
                + 0.14128 * np.cos(4 * np.pi * k / (n - 1)) - 0.01168 * np.cos(6 * np.pi * k / (n - 1)))
    raise ValueError(f"unknown window '{name}'")


def remove_static(cfr: np.ndarray) -> np.ndarray:
    """MTI: subtract the slow-time mean on every subcarrier, which removes everything that does
    not move (buildings, ground, the transmitter's own leakage). Perfect on a static simulated
    scene; with real clutter decorrelation and phase noise it leaves residue."""
    return cfr - cfr.mean(axis=0, keepdims=True)


def range_doppler_map(cfr: np.ndarray, scs_hz: float, t_sym_s: float, fc_hz: float, *,
                      window_range: Optional[str] = "hann", window_doppler: Optional[str] = "hann",
                      pad_range: int = 1, pad_doppler: int = 1, bistatic: bool = False) -> dict:
    """Periodogram of a CFR [slow_time, subcarrier].

    Returns {"power": [doppler, range] (|.|^2, Doppler fftshifted, range from 0 upwards),
    "range_m": axis, "velocity_mps": axis, "delay_s": axis, "doppler_hz": axis}.
    range_m is the monostatic range (c tau / 2), or the path length c tau when bistatic=True;
    velocity_mps follows the same choice and is positive for a receding target."""
    cfr = np.asarray(cfr, complex)
    n_sym, n_sc = cfr.shape
    w = _window(window_doppler, n_sym)[:, None] * _window(window_range, n_sc)[None, :]
    x = cfr * w
    n_r, n_d = n_sc * max(1, int(pad_range)), n_sym * max(1, int(pad_doppler))
    # Delay: an IFFT over subcarriers turns exp(-j 2 pi f tau) into a peak at tau.
    # Doppler: an FFT over symbols turns exp(+j 2 pi f_D t) into a peak at f_D.
    rd = np.fft.fft(np.fft.ifft(x, n=n_r, axis=1), n=n_d, axis=0)
    rd = np.fft.fftshift(rd, axes=0)
    delay = np.arange(n_r) / (n_r * scs_hz)
    doppler = np.fft.fftshift(np.fft.fftfreq(n_d, d=t_sym_s))
    lam = wavelength(fc_hz)
    scale = 1.0 if bistatic else 0.5
    return {"power": np.abs(rd) ** 2, "delay_s": delay, "doppler_hz": doppler,
            "range_m": C * delay * scale, "velocity_mps": -doppler * lam * scale}


# --------------------------------------------------------------------------- #
# Detection
# --------------------------------------------------------------------------- #
def ca_cfar_alpha(n_train: int, pfa: float) -> float:
    """Cell-averaging CFAR threshold factor for a square-law detector in exponential noise:
    alpha = N (Pfa^(-1/N) - 1)."""
    return n_train * (pfa ** (-1.0 / n_train) - 1.0)


def _box_sum(x: np.ndarray, half_d: int, half_r: int) -> np.ndarray:
    """Sum over a (2*half_d+1) x (2*half_r+1) window around every cell, wrapping at the edges
    (natural for the Doppler axis, an approximation at the range ends)."""
    p = np.pad(x, ((half_d, half_d), (half_r, half_r)), mode="wrap")
    s = np.cumsum(np.cumsum(p, axis=0), axis=1)
    s = np.pad(s, ((1, 0), (1, 0)))
    h, w = x.shape
    kd, kr = 2 * half_d + 1, 2 * half_r + 1
    return s[kd:kd + h, kr:kr + w] - s[:h, kr:kr + w] - s[kd:kd + h, :w] + s[:h, :w]


def noise_corr_dft(weights, n_fft: int, lags: int) -> np.ndarray:
    """Power correlation |rho_k|^2 between bins k = 0..lags apart of a windowed DFT of length n_fft of white
    noise: rho_k = sum w_n^2 exp(-j 2 pi n k / n_fft) / sum w_n^2. Zero padding (n_fft > len(w)) and the
    window both make neighbouring bins correlated."""
    w2 = np.asarray(weights, float) ** 2
    k = np.arange(int(lags) + 1)
    r = (w2[None, :] * np.exp(-2j * np.pi * np.outer(k, np.arange(w2.size)) / n_fft)).sum(axis=1) / w2.sum()
    return np.abs(r) ** 2


def noise_corr_times(times, step_hz: float, lags: int) -> np.ndarray:
    """The same for a direct DFT at uneven times (unweighted) on a frequency grid of step step_hz."""
    t = np.asarray(times, float)
    k = np.arange(int(lags) + 1)
    return np.abs(np.exp(-2j * np.pi * np.outer(k * step_hz, t)).mean(axis=1)) ** 2


def cfar_effective_cells(corr_d, corr_r, guard, train) -> float:
    """Effective number of independent cells in a CA-CFAR training window whose cells are correlated
    (separable power correlation corr_d[|lag|] x corr_r[|lag|], 0 beyond the arrays): N^2 / sum_ij c(i - j),
    the number of independent exponentials whose mean has the same variance. With it the noise estimate is
    Gamma(N_eff, 1/N_eff) by moment matching, and alpha = N_eff (Pfa^(-1/N_eff) - 1) gives the set Pfa;
    with N, correlated cells (a window, a zero-padded FFT) give a higher Pfa than set."""
    gd, gr = guard
    td, tr = train
    hd, hr = gd + td, gr + tr
    T = np.ones((2 * hd + 1, 2 * hr + 1))
    T[hd - gd:hd + gd + 1, hr - gr:hr + gr + 1] = 0.0
    n = float(T.sum())
    D, R = T.shape
    A = np.real(np.fft.ifft2(np.abs(np.fft.fft2(T, s=(2 * D - 1, 2 * R - 1))) ** 2))   # autocorrelation of T
    lag_d = np.abs(np.rint(np.fft.fftfreq(2 * D - 1) * (2 * D - 1))).astype(int)
    lag_r = np.abs(np.rint(np.fft.fftfreq(2 * R - 1) * (2 * R - 1))).astype(int)
    cd, cr = np.asarray(corr_d, float), np.asarray(corr_r, float)
    vd = np.where(lag_d < cd.size, cd[np.minimum(lag_d, cd.size - 1)], 0.0)
    vr = np.where(lag_r < cr.size, cr[np.minimum(lag_r, cr.size - 1)], 0.0)
    return n * n / float((A * np.outer(vd, vr)).sum())


def ca_cfar_2d(power: np.ndarray, guard=(2, 2), train=(4, 8), pfa: float = 1e-4,
               censor: int = 0, n_eff: Optional[float] = None) -> dict:
    """2-D cell-averaging CFAR over a [doppler, range] power map.

    guard and train are half-widths (doppler, range). Returns {"mask", "threshold", "noise",
    "alpha", "n_train"}; a cell is detected when power > alpha * mean(training cells).

    n_eff: the training window's effective number of independent cells (cfar_effective_cells), when its
    cells are correlated; the factor alpha is set from it so the false-alarm rate is the one asked for.

    censor > 0 repeats the estimate that many times with the cells already detected (grown by
    the guard) replaced by their noise estimate. Plain cell averaging lets a strong neighbour in
    the training window lift the threshold over a weaker target - the multi-target masking it is
    known for; censoring takes the neighbour out of the average.

    The censored cells are filled with the map's global noise level (median / ln 2, the mean of
    exponential noise), never above their own value. Filling them with the local estimate
    instead raised the threshold: next to a strong return that estimate is the inflated one."""
    power = np.asarray(power, float)
    gd, gr = guard
    td, tr = train
    n_train = (2 * (gd + td) + 1) * (2 * (gr + tr) + 1) - (2 * gd + 1) * (2 * gr + 1)
    alpha = ca_cfar_alpha(n_eff if n_eff else n_train, pfa)
    floor = float(np.median(power)) / math.log(2)
    level = power
    for _ in range(1 + max(0, int(censor))):
        noise = (_box_sum(level, gd + td, gr + tr) - _box_sum(level, gd, gr)) / n_train
        thr = alpha * noise
        mask = power > thr
        hot = _box_sum(mask.astype(float), gd, gr) > 0.5
        level = np.where(hot, np.minimum(power, floor), power)
    return {"mask": mask, "threshold": thr, "noise": noise, "alpha": alpha, "n_train": n_train,
            "n_eff": float(n_eff) if n_eff else float(n_train)}


def os_cfar_alpha(n_train: int, k: int, pfa: float) -> float:
    """Ordered-statistic CFAR factor in exponential noise, solving
    Pfa = prod_{i=0}^{k-1} (N - i) / (N - i + alpha) for alpha by bisection."""
    if not 1 <= k <= n_train:
        raise ValueError("k must be 1..n_train")

    def pfa_of(alpha):
        i = np.arange(k)
        return float(np.prod((n_train - i) / (n_train - i + alpha)))

    lo, hi = 0.0, 1.0
    while pfa_of(hi) > pfa:
        hi *= 2.0
        if hi > 1e12:
            raise ValueError("pfa too small for this window")
    for _ in range(200):
        mid = 0.5 * (lo + hi)
        if pfa_of(mid) > pfa:
            lo = mid
        else:
            hi = mid
    return 0.5 * (lo + hi)


def os_cfar_1d(power: np.ndarray, guard: int = 2, train: int = 12, k_frac: float = 0.75,
               pfa: float = 1e-4, axis: int = -1) -> dict:
    """Ordered-statistic CFAR along one axis (range, by default). The k-th smallest training cell
    sets the noise level, so a second strong target in the window does not mask the first -
    the case where cell averaging fails. Edges wrap."""
    x = np.moveaxis(np.asarray(power, float), axis, -1)
    n = x.shape[-1]
    offs = np.concatenate([np.arange(-guard - train, -guard), np.arange(guard + 1, guard + train + 1)])
    idx = (np.arange(n)[:, None] + offs[None, :]) % n                  # [cell, train]
    cells = x[..., idx]                                                # [..., cell, train]
    n_train = offs.size
    k = max(1, min(n_train, int(round(k_frac * n_train))))
    kth = np.partition(cells, k - 1, axis=-1)[..., k - 1]
    alpha = os_cfar_alpha(n_train, k, pfa)
    thr = alpha * kth
    mask = x > thr
    return {"mask": np.moveaxis(mask, -1, axis), "threshold": np.moveaxis(thr, -1, axis),
            "alpha": alpha, "k": k, "n_train": n_train}


def detections(rd: dict, mask: np.ndarray, noise: Optional[np.ndarray] = None,
               max_targets: int = 50) -> list:
    """Local maxima (8-neighbourhood) inside a CFAR mask, strongest first, as dicts with range,
    velocity, power and - when the CFAR noise estimate is given - SNR in dB."""
    p = rd["power"]
    padded = np.pad(p, 1, mode="wrap")
    centre = padded[1:-1, 1:-1]
    is_peak = np.ones_like(p, bool)
    for dd in (-1, 0, 1):
        for dr_ in (-1, 0, 1):
            if dd or dr_:
                is_peak &= centre >= padded[1 + dd:1 + dd + p.shape[0], 1 + dr_:1 + dr_ + p.shape[1]]
    hits = np.argwhere(mask & is_peak)
    out = []
    lp = np.log(np.maximum(p, 1e-300))

    def refine(axis_vals, i, left, mid, right):
        # Parabola through the log-power peak and its neighbours: the target's true position
        # between bin centres, instead of snapping to the nearest bin.
        den = left - 2 * mid + right
        off = 0.0 if den == 0 else float(np.clip(0.5 * (left - right) / den, -0.5, 0.5))
        step = axis_vals[min(i + 1, len(axis_vals) - 1)] - axis_vals[max(i - 1, 0)]
        return float(axis_vals[i] + off * step / 2.0)

    nd, nr = p.shape
    for di, ri in hits:
        rng = refine(rd["range_m"], ri, lp[di, max(ri - 1, 0)], lp[di, ri], lp[di, min(ri + 1, nr - 1)])             if 0 < ri < nr - 1 else float(rd["range_m"][ri])
        vel = refine(rd["velocity_mps"], di, lp[(di - 1) % nd, ri], lp[di, ri], lp[(di + 1) % nd, ri])
        d = {"range_m": rng, "velocity_mps": vel,
             "power": float(p[di, ri]), "doppler_bin": int(di), "range_bin": int(ri)}
        if noise is not None and noise[di, ri] > 0:
            d["snr_db"] = float(10 * np.log10(p[di, ri] / noise[di, ri]))
        out.append(d)
    out.sort(key=lambda d: -d["power"])
    return out[:max_targets]


# --------------------------------------------------------------------------- #
# Angle
# --------------------------------------------------------------------------- #
def ula_steering(n: int, theta_rad, spacing_wl: float = 0.5) -> np.ndarray:
    """Steering vectors [n, len(theta)] of an n-element uniform linear array, angle from broadside."""
    th = np.atleast_1d(np.asarray(theta_rad, float))
    k = np.arange(n)[:, None]
    return np.exp(2j * np.pi * spacing_wl * k * np.sin(th)[None, :])


def beamscan(snapshots: np.ndarray, steering: np.ndarray) -> np.ndarray:
    """Bartlett spectrum P(theta) = a^H R a / (a^H a), snapshots [n_antennas, n_snapshots]."""
    x = np.asarray(snapshots, complex)
    r = x @ x.conj().T / max(1, x.shape[1])
    num = np.einsum("it,ij,jt->t", steering.conj(), r, steering).real
    return num / np.einsum("it,it->t", steering.conj(), steering).real


# --------------------------------------------------------------------------- #
# Planar arrays: steering, beams, direction finding
# --------------------------------------------------------------------------- #
def array_response(pos_m: np.ndarray, dirs: np.ndarray, lam: float) -> np.ndarray:
    """Element responses [n_el, n_dir] to plane waves leaving (or arriving from) unit directions.

    exp(+j 2 pi / lambda * p . u), p the element offsets and u the direction, both in one frame.
    The sign is Sionna's: measured on sionna-rt 2.2 with a 2x4 panel turned 30 deg in yaw and
    10 deg in pitch, its synthetic-array phases matched this to 6e-7 rad, the other sign to 2.6 rad.
    Array response is invariant to rotating both p and u, so a panel's own frame works too."""
    p = np.atleast_2d(np.asarray(pos_m, float))
    u = np.atleast_2d(np.asarray(dirs, float))
    return np.exp(2j * np.pi / lam * (p @ u.T))


def uv_to_dir(u, v) -> np.ndarray:
    """Panel-frame direction from direction cosines: x is boresight, u = y (horizontal, left),
    v = z (up). Only u^2 + v^2 <= 1 is a real direction."""
    u = np.asarray(u, float)
    v = np.asarray(v, float)
    x = np.sqrt(np.clip(1.0 - u ** 2 - v ** 2, 0.0, None))
    return np.stack([x, u, v], axis=-1)


def dft_codebook(rows: int, cols: int) -> np.ndarray:
    """The orthogonal DFT beams of a rows x cols half-wavelength panel, as panel-frame directions.

    Beams sit at u_k = (2k + 1 - cols)/cols and v_m = (2m + 1 - rows)/rows - adjacent beams cross
    at their -3.9 dB points and together tile the visible region. A (u, v) pair outside the unit
    circle points at no real direction (a 4x4 panel's four corners) and is left out. A single
    element has one beam: its own pattern, straight ahead."""
    us = (2 * np.arange(cols) + 1 - cols) / cols
    vs = (2 * np.arange(rows) + 1 - rows) / rows
    beams = [(u, v) for v in vs for u in us if u * u + v * v <= 1.0]
    return uv_to_dir([b[0] for b in beams], [b[1] for b in beams])


def beam_weights(pos_m: np.ndarray, direction: np.ndarray, lam: float) -> np.ndarray:
    """Unit-norm weights that add every element in phase towards `direction` (same frame as pos)."""
    a = array_response(pos_m, direction, lam)[:, 0]
    return a.conj() / math.sqrt(a.size)


def direction_scan(z: np.ndarray, pos_lcs: np.ndarray, lam: float, step: float = 0.005,
                   grid: Optional[float] = None) -> dict:
    """Bartlett direction finding on one snapshot z [n_el], over the panel's visible region.

    Returns {"dir_lcs": unit vector or None, "u": .., "v": .. or None, "peak_db_over_mean": ..}.
    A panel whose elements share one height (a single row) cannot measure v: it measures u
    only, a cone of directions, and "v" and "dir_lcs" come back None - no elevation is made up.
    With grid (a step in u and v), also "spectrum": the same Bartlett spectrum on that coarser grid,
    {"u": [..], "v": [..], "db": [v][u] relative to its peak, None outside the visible region}."""
    z = np.asarray(z, complex).ravel()
    pos = np.asarray(pos_lcs, float)
    one_row = np.ptp(pos[:, 2]) < 1e-9
    one_col = np.ptp(pos[:, 1]) < 1e-9
    if z.size < 2:
        return {"dir_lcs": None, "u": None, "v": None}
    us = np.arange(-1.0, 1.0 + step / 2, step)
    vs = np.array([0.0]) if one_row else np.arange(-1.0, 1.0 + step / 2, step)
    if one_col:
        us = np.array([0.0])
    U, V = np.meshgrid(us, vs)
    ok = U ** 2 + V ** 2 <= 1.0
    d = uv_to_dir(U[ok], V[ok])
    a = array_response(pos, d, lam)                                  # [el, dir]
    spec = np.abs(a.conj().T @ z) ** 2 / z.size
    k = int(np.argmax(spec))
    out = {"u": None if one_col else float(U[ok][k]), "v": None if one_row else float(V[ok][k]),
           "peak_db_over_mean": float(10 * np.log10(spec[k] / max(spec.mean(), 1e-300)))}
    out["dir_lcs"] = None if (one_row or one_col) else d[k]
    if grid:
        gu = np.array([0.0]) if one_col else np.round(np.arange(-1.0, 1.0 + grid / 2, grid), 6)
        gv = np.array([0.0]) if one_row else np.round(np.arange(-1.0, 1.0 + grid / 2, grid), 6)
        GU, GV = np.meshgrid(gu, gv)
        vis = GU ** 2 + GV ** 2 <= 1.0 + 1e-12
        sp = np.full(GU.shape, np.nan)
        sp[vis] = np.abs(array_response(pos, uv_to_dir(GU[vis], GV[vis]), lam).conj().T @ z) ** 2 / z.size
        ref = max(float(np.nanmax(sp)), 1e-300)
        out["spectrum"] = {"u": gu.tolist(), "v": gv.tolist(),
                           "db": [[None if not np.isfinite(x) else round(float(10 * np.log10(max(x, 1e-300) / ref)), 1)
                                   for x in row] for row in sp]}
    return out


def azel_to_dir(az_deg, el_deg) -> np.ndarray:
    """Panel-frame direction from azimuth (from boresight, + left, toward the panel's y) and
    elevation (+ up): [cos el cos az, cos el sin az, sin el]."""
    az = np.radians(np.asarray(az_deg, float))
    el = np.radians(np.asarray(el_deg, float))
    return np.stack([np.cos(el) * np.cos(az), np.cos(el) * np.sin(az), np.sin(el) * np.ones_like(az)], axis=-1)


def dir_to_azel(d) -> tuple:
    """Azimuth and elevation (degrees) of a panel-frame direction; the inverse of azel_to_dir."""
    d = np.asarray(d, float).ravel()
    d = d / max(float(np.linalg.norm(d)), 1e-300)
    return float(np.degrees(np.arctan2(d[1], d[0]))), float(np.degrees(np.arcsin(np.clip(d[2], -1.0, 1.0))))


def _lobe_width(x: np.ndarray, db: np.ndarray, k: int, down: float = 3.0):
    """Width of the lobe around index k where db stays above db[k] - down (linear interpolation at
    both edges); None when the lobe reaches the end of the axis."""
    lvl = db[k] - down
    i = k
    while i > 0 and db[i - 1] > lvl:
        i -= 1
    j = k
    while j < len(db) - 1 and db[j + 1] > lvl:
        j += 1
    if i == 0 or j == len(db) - 1:
        return None
    xl = x[i - 1] + (lvl - db[i - 1]) / (db[i] - db[i - 1]) * (x[i] - x[i - 1])
    xr = x[j] + (lvl - db[j]) / (db[j + 1] - db[j]) * (x[j + 1] - x[j])
    return float(xr - xl)


def angle_cuts(z: np.ndarray, pos_lcs: np.ndarray, lam: float, u0, v0, step_deg: float = 0.5,
               n_peaks: int = 3, floor_db: float = -25.0) -> Optional[dict]:
    """The Bartlett spectrum of one snapshot z as two cuts through its peak (u0, v0) - azimuth at the
    peak's elevation, elevation at the peak's azimuth - and its strongest peaks, all in the panel frame
    (azimuth from boresight, + left; elevation + up), in dB relative to the spectrum at the peak.

    A single row (all elements at one height) measures only u = cos(el) sin(az): its azimuth cut is
    taken at elevation 0 (a target level with the panel) and it has no elevation cut. A single column
    likewise has no azimuth cut. Each cut gives its -3 dB width around the peak (None when the lobe
    runs off the axis). Peaks: local maxima (8-neighbourhood on a 1-degree grid; neighbours on the 1-D
    cut for a single row) at most -floor_db below the strongest, strongest first."""
    z = np.asarray(z, complex).ravel()
    pos = np.asarray(pos_lcs, float)
    if z.size < 2 or (u0 is None and v0 is None):
        return None
    one_row = np.ptp(pos[:, 2]) < 1e-9
    one_col = np.ptp(pos[:, 1]) < 1e-9

    def spec(d):
        return np.abs(array_response(pos, d, lam).conj().T @ z) ** 2 / z.size

    el0 = 0.0 if one_row else float(np.degrees(np.arcsin(np.clip(v0, -1.0, 1.0))))
    c0 = math.cos(math.radians(el0))
    az0 = 0.0 if one_col else float(np.degrees(np.arcsin(np.clip(u0 / max(c0, 1e-9), -1.0, 1.0))))
    ref = max(float(spec(azel_to_dir(np.array([az0]), np.array([el0])))[0]), 1e-300)
    grid = np.round(np.arange(-90.0, 90.0 + step_deg / 2, step_deg), 6)
    out = {"frame": "panel: azimuth from boresight (+ left), elevation (+ up)", "peak_azel": [round(az0, 2), round(el0, 2)],
           "level_assumed": bool(one_row), "azimuth": None, "elevation": None}
    if not one_col:
        a_db = 10 * np.log10(np.maximum(spec(azel_to_dir(grid, np.full_like(grid, el0))), 1e-300) / ref)
        k = int(np.argmin(np.abs(grid - az0)))
        out["azimuth"] = {"deg": grid.tolist(), "db": [round(float(x), 2) for x in np.maximum(a_db, -60.0)],
                          "at_elevation_deg": round(el0, 2), "width_3db_deg": _lobe_width(grid, a_db, k)}
    if not one_row:
        e_db = 10 * np.log10(np.maximum(spec(azel_to_dir(np.full_like(grid, az0), grid)), 1e-300) / ref)
        k = int(np.argmin(np.abs(grid - el0)))
        out["elevation"] = {"deg": grid.tolist(), "db": [round(float(x), 2) for x in np.maximum(e_db, -60.0)],
                            "at_azimuth_deg": round(az0, 2), "width_3db_deg": _lobe_width(grid, e_db, k)}
    # The strongest peaks.
    peaks = []
    if one_row or one_col:
        cut = out["azimuth"] if one_row else out["elevation"]
        db = np.asarray(cut["db"])
        for i in range(len(db)):
            if (i == 0 or db[i] >= db[i - 1]) and (i == len(db) - 1 or db[i] > db[i + 1]) and db[i] >= floor_db:
                peaks.append({"az_deg": float(grid[i]) if one_row else None, "el_deg": None if one_row else float(grid[i]),
                              "db": round(float(db[i]), 2)})
    else:
        g1 = np.arange(-90.0, 91.0, 1.0)
        AZ, EL = np.meshgrid(g1, g1)                                     # [el, az]
        S = 10 * np.log10(np.maximum(spec(azel_to_dir(AZ.ravel(), EL.ravel())).reshape(AZ.shape), 1e-300) / ref)
        P = np.pad(S, 1, mode="constant", constant_values=-np.inf)
        c = P[1:-1, 1:-1]
        is_pk = np.ones_like(S, bool)
        for di in (-1, 0, 1):
            for dj in (-1, 0, 1):
                if di or dj:
                    nb = P[1 + di:1 + di + S.shape[0], 1 + dj:1 + dj + S.shape[1]]
                    is_pk &= c > nb if (di, dj) > (0, 0) else c >= nb
        for i, j in np.argwhere(is_pk & (S >= floor_db)):
            peaks.append({"az_deg": float(g1[j]), "el_deg": float(g1[i]), "db": round(float(S[i, j]), 2)})
    peaks.sort(key=lambda q: -q["db"])
    out["peaks"] = peaks[:n_peaks]
    return out


def angle_errors(true_dir_lcs, peak_uv) -> dict:
    """The estimated direction (the spectrum's peak, u = panel y, v = panel z) against the true one
    (a panel-frame vector toward the target), in degrees. A 2-D panel: the angle between the two
    directions, and the azimuth and elevation differences. A single row measures a cone - the angle
    off the panel's broadside plane, asin(u) - so only that is compared ("cone"); a single column
    likewise compares asin(v)."""
    t = np.asarray(true_dir_lcs, float).ravel()
    t = t / max(float(np.linalg.norm(t)), 1e-300)
    taz, tel = dir_to_azel(t)
    u, v = peak_uv[0], peak_uv[1] if len(peak_uv) > 1 else None
    out = {"truth_azel": [round(taz, 2), round(tel, 2)]}
    if u is not None and v is not None:
        e = uv_to_dir(u, v)
        eaz, eel = dir_to_azel(e)
        out.update(angle_kind="direction", est_azel=[round(eaz, 2), round(eel, 2)],
                   angle_error_deg=round(float(np.degrees(np.arccos(np.clip(float(e @ t), -1.0, 1.0)))), 2),
                   azimuth_error_deg=round((eaz - taz + 180.0) % 360.0 - 180.0, 2),
                   elevation_error_deg=round(eel - tel, 2))
    elif u is not None:
        ec, tc = math.degrees(math.asin(max(-1.0, min(1.0, u)))), math.degrees(math.asin(max(-1.0, min(1.0, t[1]))))
        out.update(angle_kind="cone", est_cone_deg=round(ec, 2), truth_cone_deg=round(tc, 2),
                   angle_error_deg=round(abs(ec - tc), 2), azimuth_error_deg=round(ec - tc, 2))
    elif v is not None:
        ec, tc = math.degrees(math.asin(max(-1.0, min(1.0, v)))), math.degrees(math.asin(max(-1.0, min(1.0, t[2]))))
        out.update(angle_kind="cone", est_cone_deg=round(ec, 2), truth_cone_deg=round(tc, 2),
                   angle_error_deg=round(abs(ec - tc), 2), elevation_error_deg=round(ec - tc, 2))
    return out


def encode_rd_map(maps, n0, range_m, velocity_mps, range_max, v_max, max_d=256, max_r=384,
                  db_lo=-10.0, db_step=0.5, masks=None) -> dict:
    """Range-Doppler maps as data for the browser: cropped to 0..range_max and |v| <= v_max, max-pooled
    in blocks to at most max_d x max_r cells, in dB over the noise of one cell n0, quantised to uint8
    (value = round((dB - db_lo) / db_step), clipped 0..255), base64. maps {name: power [doppler, range]};
    masks {name: bool [doppler, range]}, pooled with any(). decode_rd_map gives back exactly the
    quantised, pooled maps (tests/test_sensing_rd_data.py)."""
    import base64
    rm = np.asarray(range_m, float)
    vm = np.asarray(velocity_mps, float)
    ri = np.where(rm <= range_max)[0]
    di = np.where(np.abs(vm) <= v_max)[0]
    r0, r1 = (int(ri[0]), int(ri[-1]) + 1) if ri.size else (0, 1)
    d0, d1 = (int(di[0]), int(di[-1]) + 1) if di.size else (0, 1)
    nd, nr = d1 - d0, r1 - r0
    bd, br = int(np.ceil(nd / max_d)), int(np.ceil(nr / max_r))
    od, orr = int(np.ceil(nd / bd)), int(np.ceil(nr / br))

    def pool(x, fill, op):
        c = np.full((od * bd, orr * br), fill, dtype=x.dtype)
        c[:nd, :nr] = x[d0:d1, r0:r1]
        return op(op(c.reshape(od, bd, orr, br), axis=3), axis=1)

    out = {"shape": [od, orr], "pool": [bd, br], "crop": {"doppler": [d0, d1], "range": [r0, r1]},
           "range_m": [round(float(np.mean(rm[r0 + j * br:min(r1, r0 + (j + 1) * br)])), 3) for j in range(orr)],
           "velocity_mps": [round(float(np.mean(vm[d0 + i * bd:min(d1, d0 + (i + 1) * bd)])), 4) for i in range(od)],
           "db_lo": db_lo, "db_step": db_step, "maps": {}, "masks": {}}
    for name, p in maps.items():
        pm = pool(np.asarray(p, float), -np.inf, np.max)
        with np.errstate(divide="ignore"):
            db = 10 * np.log10(np.maximum(pm, 0.0) / n0)
        q = np.clip(np.round((db - db_lo) / db_step), 0, 255).astype(np.uint8)
        out["maps"][name] = base64.b64encode(q.tobytes()).decode("ascii")
    for name, m in (masks or {}).items():
        pm = pool(np.asarray(m, bool), False, np.any).astype(np.uint8)
        out["masks"][name] = base64.b64encode(pm.tobytes()).decode("ascii")
    return out


def decode_rd_map(enc: dict, name: str, mask: bool = False) -> np.ndarray:
    """encode_rd_map's map (dB over noise, its quantisation) or mask, back as an array [doppler, range]."""
    import base64
    raw = np.frombuffer(base64.b64decode((enc["masks"] if mask else enc["maps"])[name]), np.uint8).reshape(enc["shape"])
    return raw.astype(bool) if mask else enc["db_lo"] + raw.astype(float) * enc["db_step"]


def bistatic_position(tx_pos, rx_pos, path_length_m: float, u_rx) -> Optional[np.ndarray]:
    """Where a scatterer is, from the path length tx -> target -> rx and its direction seen from
    the receiver: the ray rx + r u meets the ellipsoid |p - tx| + |p - rx| = L at
    r = (L^2 - |d|^2) / (2 (L + d.u)), d = rx - tx. Monostatic (d ~ 0) gives r = L/2."""
    tx = np.asarray(tx_pos, float)
    rx = np.asarray(rx_pos, float)
    u = np.asarray(u_rx, float)
    d = rx - tx
    den = 2.0 * (path_length_m + d @ u)
    if den <= 0:
        return None
    r = (path_length_m ** 2 - d @ d) / den
    return None if r <= 0 else rx + r * u


# --------------------------------------------------------------------------- #
# Phase noise
# --------------------------------------------------------------------------- #
# 3GPP TR 38.803 v14.5.0 clause 6.1.10, phase-noise model example 1 (a 29.55 GHz CMOS oscillator):
#   PSD(f) = PSD0 * prod(1 + (f/fz)^az) / prod(1 + (f/fp)^ap), single-sideband, dBc/Hz.
# Evaluated here: -96.9 dBc/Hz at 100 kHz and -99.4 dBc/Hz at 1 MHz, as the spec's figure shows.
TR38803_EXAMPLE1 = {"psd0": 1585.0, "fc_hz": 29.55e9,
                    "zeros": ((3e3, 2.37), (550e3, 2.7), (280e6, 2.53)),
                    "poles": ((1.0, 3.3), (1.6e6, 3.3), (30e6, 1.0))}


def pn_ssb_psd(f_hz, fc_hz: float, offset_db: float = 0.0, model: dict = TR38803_EXAMPLE1) -> np.ndarray:
    """Single-sideband phase noise L(f) [1/Hz, linear] of `model` moved to carrier fc.

    An oscillator multiplied up by N gains 20 log10 N of phase noise, so the 29.55 GHz model is
    scaled by (fc / 29.55 GHz)^2 - an extrapolation of the 3GPP example, not a 3GPP figure at fc.
    offset_db shifts it as a whole (a worse or better oscillator)."""
    f = np.abs(np.asarray(f_hz, float))
    v = np.full(f.shape, float(model["psd0"]))
    for fz, a in model["zeros"]:
        v = v * (1.0 + (f / fz) ** a)
    for fp, a in model["poles"]:
        v = v / (1.0 + (f / fp) ** a)
    return v * (fc_hz / model["fc_hz"]) ** 2 * 10.0 ** (offset_db / 10.0)


def pn_generate(t_start: float, t_stop: float, dt: float, fc_hz: float, rng, offset_db: float = 0.0,
                model: dict = TR38803_EXAMPLE1):
    """One oscillator's phase phi(t) [rad] on a uniform grid, by spectral synthesis.

    For small angles the two-sided phase spectrum is L(|f|), so the generated phase has variance
    sum_k L(|f_k|) df over the grid's frequencies. The grid spans four times the interval asked
    for, so offsets down to a quarter of 1/(t_stop - t_start) are drawn; slower drift is a constant
    over the interval and changes nothing a coherent interval can see. Returns (t, phi)."""
    span = max(t_stop - t_start, dt)
    n = 1 << int(math.ceil(math.log2(max(16, 4.0 * span / dt))))
    f = np.fft.fftfreq(n, d=dt)
    s = pn_ssb_psd(f, fc_hz, offset_db, model)
    s[0] = 0.0
    df = 1.0 / (n * dt)
    c = (rng.standard_normal(n) + 1j * rng.standard_normal(n)) / math.sqrt(2.0) * np.sqrt(s * df)
    phi = math.sqrt(2.0) * np.real(np.fft.ifft(c) * n)
    t = t_start + np.arange(n) * dt
    return t, phi


def pn_symbol_phase(t_grid: np.ndarray, phi: np.ndarray, t_sym: np.ndarray, t_useful: float,
                    delays=None) -> np.ndarray:
    """Mean of phi(t - tau) over each symbol's useful part [t_n, t_n + T_u]: the common phase an
    OFDM receiver sees on that symbol. Returns [n_delays, n_symbols] (delays default to [0])."""
    delays = np.atleast_1d(np.asarray([0.0] if delays is None else delays, float))
    dt = t_grid[1] - t_grid[0]
    cum = np.concatenate([[0.0], np.cumsum(0.5 * (phi[1:] + phi[:-1])) * dt])   # trapezoid, at t_grid
    tc = t_grid
    s = np.asarray(t_sym, float)[None, :] - delays[:, None]
    return (np.interp(s + t_useful, tc, cum) - np.interp(s, tc, cum)) / t_useful


def pn_ici_fraction(fc_hz: float, t_useful: float, bandwidth_hz: float, offset_db: float = 0.0, tau=None,
                    independent: bool = False, model: dict = TR38803_EXAMPLE1) -> np.ndarray:
    """Power that phase noise moves off a subcarrier into the others, as a fraction of it.

    That is the variance of the phase left inside one symbol once its mean (the common phase,
    which a receiver can remove) is taken out: integral of S(f) (1 - sinc^2(f T_u)) df.
      independent=True   two free oscillators (bistatic gNBs): S = 2 L(f)
      tau given          one oscillator, echo delayed by tau (monostatic): S = 4 sin^2(pi f tau) L(f),
                         the range correlation - phi(t - tau) - phi(t) is what is left
    Offsets beyond half the occupied bandwidth land outside the received band (the channel filter
    takes them), so the integral stops there. Small-angle; one value per tau."""
    f = np.logspace(0, math.log10(bandwidth_hz / 2.0), 4000)
    L = pn_ssb_psd(f, fc_hz, offset_db, model)
    ici = 1.0 - np.sinc(f * t_useful) ** 2
    if independent or tau is None:
        g = 2.0 * L * ici if independent else L * ici
        return np.atleast_1d(2.0 * np.trapezoid(g, f))                # two-sided
    taus = np.atleast_1d(np.asarray(tau, float))
    out = np.empty(taus.size)
    for i, tt in enumerate(taus):
        out[i] = 2.0 * np.trapezoid(4.0 * np.sin(np.pi * f * tt) ** 2 * L * ici, f)
    return out


# --------------------------------------------------------------------------- #
# Scoring
# --------------------------------------------------------------------------- #
def frame_motion(v_radial_mps: float, speed_mps: float, turn_dps: float, frame_s: float,
                 range_bin_m: float, velocity_bin_mps: float) -> dict:
    """Whether holding a target's delay fixed within one frame (as the channel model does - Sionna's
    cir(num_time_steps) too) costs it: the range it moves in the frame, and the change of its
    velocity from turning, against the processing's own bins. Measured (tests/test_sensing_dsp.py,
    Hann over subcarriers and Blackman-Harris over symbols, as sense.py): the peak loses <= 1 dB up
    to 3 range bins of motion (0.80 dB; 4 bins: 2.25 dB) and up to 4 velocity bins of change
    (0.94 dB; 5 bins: 1.41 dB). Beyond either it smears."""
    walk = abs(float(v_radial_mps)) * float(frame_s)
    dv = float(speed_mps) * abs(math.radians(float(turn_dps))) * float(frame_s)
    return {"range_walk_m": round(walk, 3), "range_bin_m": round(float(range_bin_m), 3),
            "velocity_change_mps": round(dv, 3), "velocity_bin_mps": round(float(velocity_bin_mps), 3),
            "ok": bool(walk <= 3.0 * range_bin_m and dv <= 4.0 * velocity_bin_mps),
            "limits": "3 range bins, 4 velocity bins (peak loss <= 1 dB, measured)"}


def wilson_interval(k: int, n: int, z: float = 1.96) -> tuple:
    """95 % Wilson score interval of a detection rate k/n - honest at 0/n and n/n, unlike k/n +- ."""
    if n <= 0:
        return (float("nan"), float("nan"))
    p = k / n
    den = 1.0 + z * z / n
    c = (p + z * z / (2 * n)) / den
    h = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / den
    return (max(0.0, c - h), min(1.0, c + h))


def _hungarian(c: np.ndarray) -> list:
    """Minimum-cost assignment of every row of c [n, m], n <= m (Kuhn-Munkres with potentials,
    O(n^2 m)). Returns the column of each row."""
    n, m = c.shape
    INF = float("inf")
    u, v = np.zeros(n + 1), np.zeros(m + 1)
    p = np.zeros(m + 1, int)                  # p[j]: row matched to column j (1-based, 0 = none)
    way = np.zeros(m + 1, int)
    for i in range(1, n + 1):
        p[0] = i
        j0 = 0
        minv = np.full(m + 1, INF)
        used = np.zeros(m + 1, bool)
        while True:
            used[j0] = True
            i0 = p[j0]
            delta, j1 = INF, 0
            for j in range(1, m + 1):
                if not used[j]:
                    cur = c[i0 - 1, j - 1] - u[i0] - v[j]
                    if cur < minv[j]:
                        minv[j], way[j] = cur, j0
                    if minv[j] < delta:
                        delta, j1 = minv[j], j
            for j in range(m + 1):
                if used[j]:
                    u[p[j]] += delta
                    v[j] -= delta
                else:
                    minv[j] -= delta
            j0 = j1
            if p[j0] == 0:
                break
        while True:
            j1 = way[j0]
            p[j0] = p[j1]
            j0 = j1
            if j0 == 0:
                break
    col = [-1] * n
    for j in range(1, m + 1):
        if p[j]:
            col[p[j] - 1] = j - 1
    return col


def assign(cost: np.ndarray, allowed: np.ndarray) -> list:
    """Optimal one-to-one matching of rows to columns (minimum total cost), only where allowed.
    Returns [(row, col)]. Replaces first-come greedy matching, which lets an early row take a
    column a later row needed. Disallowed pairs cost more than any allowed set can, so they are
    used only when a row has nothing else, and are then dropped."""
    cost = np.asarray(cost, float)
    allowed = np.asarray(allowed, bool)
    if cost.size == 0:
        return []
    big = 1.0 + 2.0 * float(np.abs(np.where(allowed, cost, 0.0)).sum()) * max(cost.shape)
    c = np.where(allowed, cost, big)
    flip = c.shape[0] > c.shape[1]
    cols = _hungarian(c.T if flip else c)
    pairs = [(j, i) if flip else (i, j) for i, j in enumerate(cols) if j >= 0]
    return sorted((int(i), int(j)) for i, j in pairs if allowed[i, j])


def first_null_halfwidth(profile: np.ndarray) -> int:
    """Main-lobe half-width in samples of a point response: from its peak to the first local
    minimum, the narrower side. Two returns closer than this merge into one peak (Rayleigh).
    Pass an oversampled response: sampled on the bin grid a window's null falls between samples."""
    p = np.asarray(profile, float)
    k = int(np.argmax(p))
    n = p.size
    widths = []
    for step in (1, -1):
        i, w = k, 0
        while w < n // 2:
            j = (i + step) % n
            if p[j] >= p[i]:
                break
            i, w = j, w + 1
        widths.append(w)
    return max(1, min(widths))


# --------------------------------------------------------------------------- #
# Tracking
# --------------------------------------------------------------------------- #
CHI2_99 = {1: 6.635, 2: 9.210, 3: 11.345, 4: 13.277}


class Tracker:
    """Constant-velocity Kalman tracks with global-nearest-neighbour association.

    measure="range_rate": z = [range, radial velocity] (a single antenna measures nothing else);
    state [r, r'] and both are measured. measure="position": z = [x, y, z] (needs a 2-D panel);
    state [x, y, z, vx, vy, vz]. Association: Hungarian on the Mahalanobis distance, gated at the
    99 % chi-square point. A track is confirmed after m hits in its last n frames and dropped
    after `max_miss` misses in a row. sigma_acc is the white-acceleration process noise."""

    def __init__(self, measure: str, dt: float, meas_sigma, sigma_acc: float = 3.0,
                 confirm=(3, 5), max_miss: int = 3, max_speed=None):
        self.measure, self.dt = measure, float(dt)
        # Speed gate: a measurement joins a track only if reaching it from the track's last
        # measurement needs no more than max_speed (m/s). Without it, frames far apart give gates
        # hundreds of metres wide and noise peaks chain into a 'track' moving at 100+ m/s.
        self.max_speed = max_speed
        self.m, self.n = confirm
        self.max_miss = max_miss
        d = 2 if measure == "range_rate" else 3
        self.d = d
        self.R = np.diag(np.asarray(meas_sigma, float) ** 2)
        q = sigma_acc ** 2
        dt_ = self.dt
        if measure == "range_rate":
            self.F = np.array([[1, dt_], [0, 1]], float)
            self.H = np.eye(2)
            self.Q = q * np.array([[dt_ ** 4 / 4, dt_ ** 3 / 2], [dt_ ** 3 / 2, dt_ ** 2]])
        else:
            I3 = np.eye(3)
            self.F = np.block([[I3, dt_ * I3], [0 * I3, I3]])
            self.H = np.hstack([I3, 0 * I3])
            self.Q = q * np.block([[dt_ ** 4 / 4 * I3, dt_ ** 3 / 2 * I3], [dt_ ** 3 / 2 * I3, dt_ ** 2 * I3]])
        self.tracks, self.next_id = [], 1

    def _new(self, z, frame, ref):
        if self.measure == "range_rate":
            x = np.array(z, float)
            P = self.R.copy()
        else:
            x = np.concatenate([z, [0.0, 0.0, 0.0]])
            P = np.block([[self.R, np.zeros((3, 3))], [np.zeros((3, 3)), np.eye(3) * 30.0 ** 2]])
        t = {"id": self.next_id, "x": x, "P": P, "hits": [frame], "miss": 0,
             "confirmed": False, "confirmed_at": None, "history": [(frame, x.copy(), ref)],
             "hit_refs": [ref], "last_z": np.asarray(z, float), "last_frame": frame}
        self.next_id += 1
        self.tracks.append(t)

    def step(self, frame: int, zs: list, refs: list) -> None:
        """One frame: predict every live track, associate zs (refs label each z), update."""
        live = [t for t in self.tracks if t["miss"] < self.max_miss]
        for t in live:
            t["x"] = self.F @ t["x"]
            t["P"] = self.F @ t["P"] @ self.F.T + self.Q
        pairs = []
        if live and zs:
            cost = np.zeros((len(live), len(zs)))
            for i, t in enumerate(live):
                S = self.H @ t["P"] @ self.H.T + self.R
                Si = np.linalg.inv(S)
                for j, z in enumerate(zs):
                    nu = np.asarray(z, float) - self.H @ t["x"]
                    cost[i, j] = float(nu @ Si @ nu)
            ok = cost <= CHI2_99[self.d]
            if self.max_speed is not None and self.dt > 0:
                for i, t in enumerate(live):
                    gap = max(1, frame - t["last_frame"]) * self.dt
                    for j, z in enumerate(zs):
                        dz = np.asarray(z, float) - t["last_z"]
                        step = abs(dz[0]) if self.measure == "range_rate" else float(np.linalg.norm(dz[:3]))
                        if step > self.max_speed * gap:
                            ok[i, j] = False
            pairs = assign(cost, ok)
        used = set()
        hit = set()
        for i, j in pairs:
            t, z = live[i], np.asarray(zs[j], float)
            S = self.H @ t["P"] @ self.H.T + self.R
            K = t["P"] @ self.H.T @ np.linalg.inv(S)
            t["x"] = t["x"] + K @ (z - self.H @ t["x"])
            t["P"] = (np.eye(t["x"].size) - K @ self.H) @ t["P"]
            t["hits"].append(frame)
            t["hit_refs"].append(refs[j])
            t["last_z"], t["last_frame"] = z, frame
            t["miss"] = 0
            t["history"].append((frame, t["x"].copy(), refs[j]))
            used.add(j)
            hit.add(id(t))
        if self.max_speed is not None:
            # The speed gate holds for the track itself too: one noise hit beside the target must not
            # give it a velocity no target in the run has (its predictions then leap hundreds of metres).
            for t in live:
                v = t["x"][1:2] if self.measure == "range_rate" else t["x"][3:6]
                sp = float(np.linalg.norm(v))
                if sp > self.max_speed:
                    v *= self.max_speed / sp
        for t in live:
            if id(t) in hit:
                continue
            t["miss"] += 1
            t["history"].append((frame, t["x"].copy(), None))
        for t in live:
            recent = [h for h in t["hits"] if h > frame - self.n]
            if not t["confirmed"] and len(recent) >= self.m:
                t["confirmed"], t["confirmed_at"] = True, frame
        for j, z in enumerate(zs):
            if j not in used:
                self._new(np.asarray(z, float), frame, refs[j])
