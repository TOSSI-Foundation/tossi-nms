# SPDX-FileCopyrightText: 2026 coRAN LABS Private Limited
# SPDX-License-Identifier: Apache-2.0
                      
"""Live range-Doppler map from the nrUE ISAC sensing tap.

The nrUE streams one per-RB CSI-RS channel estimate vector per CSI-RS occasion
(see openair1/PHY/NR_UE_TRANSPORT/nr_ue_isac.c). This tool assembles those
snapshots into a fast-time/slow-time matrix and renders a range-Doppler map.

Geometry: the UE and the gNB RU sit on the same mast, so a target at range R
adds a two-way path of 2R. Range and velocity therefore use the monostatic
relations R = c*tau/2 and v = lambda*f_d/2.

Usage:
    ./isac_range_doppler.py                     # listen on 0.0.0.0:5556
    ./isac_range_doppler.py --port 5556 --cpi 128 --max-range 40
    ./isac_range_doppler.py --record run.npz    # also dump raw snapshots
"""

import argparse
import fcntl
import socket
import struct
import sys
import termios
import time

import numpy as np

C = 299_792_458.0
NR_ISAC_MAGIC = 0x43415349
HDR_FMT = "<IHHHHHHHHHHHHHIQ"                      
HDR_LEN = struct.calcsize(HDR_FMT)

UNFOLD_MAX_MPS = 2.5                                                     

def velocity_axis(v_max, n_dop):
    return np.linspace(-v_max, v_max, n_dop)

def range_axis(n_fft, sc_spacing_hz):
    return np.arange(n_fft) * (C / (2.0 * sc_spacing_hz) / n_fft)

def range_from_power(mag_rel, rcs_m2, separation_m, gain_ratio_db=0.0):
    mag_rel = np.asarray(mag_rel, dtype=np.float64)
    gain_ratio = 10.0 ** (gain_ratio_db / 10.0)
    num = rcs_m2 * separation_m**2 * gain_ratio
    den = 4.0 * np.pi * np.maximum(mag_rel, 1e-30) ** 2
    return (num / den) ** 0.25

def blackmanharris(n):
    a = (0.35875, 0.48829, 0.14128, 0.01168)
    k = np.arange(n) / (n - 1)
    return (a[0] - a[1] * np.cos(2 * np.pi * k) + a[2] * np.cos(4 * np.pi * k) - a[3] * np.cos(6 * np.pi * k))

def hann(n):
    return 0.5 - 0.5 * np.cos(2 * np.pi * np.arange(n) / (n - 1))

def rect(n):
    return np.ones(n)

WINDOWS = {"hann": (hann, 2.0), "blackman-harris": (blackmanharris, 4.0), "rect": (rect, 1.0)}

class Snapshot:

    __slots__ = ("h", "t", "seq", "start_rb", "rb_step", "scs_khz", "dl_freq_hz",
                 "slots_per_frame", "num_rx", "wrap", "frame", "slot", "nid_cell",
                 "version", "csi_type", "tx_port")

    def __init__(self, hdr, payload):
        (
            _magic,
            self.version,
            _hdr_len,
            num_rb,
            self.start_rb,
            self.rb_step,
            self.frame,
            self.slot,
            slots_per_frame,
            self.scs_khz,
            self.nid_cell,
            self.num_rx,
            _tx_port,
            self.csi_type,
            self.seq,
            self.dl_freq_hz,
        ) = hdr
        n = self.num_rx * num_rb
        iq = np.frombuffer(payload, dtype=np.int16, count=2 * n).astype(np.float32)
                                                                       
        self.h = (iq[0::2] + 1j * iq[1::2]).reshape(self.num_rx, num_rb)
                                                                                
        self.t = self.frame * slots_per_frame + self.slot
        self.wrap = 1024 * slots_per_frame
        self.slots_per_frame = slots_per_frame

def parse(datagram):
    if len(datagram) < HDR_LEN:
        return None
    hdr = struct.unpack_from(HDR_FMT, datagram, 0)
    if hdr[0] != NR_ISAC_MAGIC:
        return None
    hdr_len = hdr[2]
    return Snapshot(hdr, datagram[hdr_len:])

def align_direct_path(h, nfft, prev_taus=None, search_bins=16):
    h = np.atleast_2d(np.asarray(h, dtype=np.complex64))
    n = h.shape[-1]
    out = np.empty_like(h)
    taus = []
    for a in range(h.shape[0]):
        mag = np.abs(np.fft.ifft(h[a], n=nfft))
                                                                                 
        k = int(np.argmax(mag))
        if prev_taus is not None and a < len(prev_taus) and np.isfinite(prev_taus[a]):
            c = int(round(prev_taus[a])) % nfft
            near = (c + np.arange(-search_bins, search_bins + 1)) % nfft
            k_near = int(near[np.argmax(mag[near])])
                                                                                 
            if mag[k_near] >= 0.5 * mag[k]:
                k = k_near
                                                                             
        y0, y1, y2 = mag[(k - 1) % nfft], mag[k], mag[(k + 1) % nfft]
        den = y0 - 2 * y1 + y2
        delta = float(np.clip(0.5 * (y0 - y2) / den if abs(den) > 1e-12 else 0.0, -0.5, 0.5))
        tau = k + delta
        taus.append(tau)
        row = h[a] * np.exp(2j * np.pi * tau * np.arange(n) / nfft)
        gain = row.sum()
        if abs(gain) > 1e-12:
                                                                                
            row = row * (np.conj(gain) / (abs(gain) ** 2)) * n
        out[a] = row
                                                                              
    ang = np.angle(np.mean(np.exp(2j * np.pi * np.asarray(taus) / nfft)))
    return out, float((ang * nfft / (2 * np.pi)) % nfft), taus

def udp_source(bind, port, backlog=None):
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, 4 << 20)
    sock.bind((bind, port))
    print(f"listening on {bind}:{port} -- waiting for the first CSI-RS snapshot.", file=sys.stderr)
    print("If nothing arrives: check the UE was started with --isac-udp pointing here,", file=sys.stderr)
    print("and that it is RRC_CONNECTED (CSI-RS is only sent to a connected UE).", file=sys.stderr)
    while True:
        data = sock.recv(65536)
        if backlog is not None:
            backlog["bytes"] = struct.unpack("i", fcntl.ioctl(
                sock, termios.FIONREAD, struct.pack("i", 0)))[0]
        snap = parse(data)
        if snap is not None:
            backlog and backlog.__setitem__("pkt_bytes", len(data))
            yield snap

def replay_source(path):
    d = np.load(path)
    h = d["h"]
    if h.ndim == 2:                                              
        h = h[:, None, :]
    spf = int(d["slots_per_frame"])
    sc = float(d["sc_spacing_hz"])
    scs_khz = 15 << int(round(np.log2(spf / 10.0)))
    rb_step = max(1, int(round(sc / (12 * scs_khz * 1e3))))
    slot_idx = d["slot_idx"].astype(np.int64)
    print(f"replaying {len(h)} snapshots from {path}", file=sys.stderr)
    for i in range(len(h)):
        s = Snapshot.__new__(Snapshot)
        s.h = np.asarray(h[i], dtype=np.complex64)
        s.num_rx = s.h.shape[0]
                                                                              
        s.t, s.wrap = int(slot_idx[i]), 1 << 40
                                                                          
        s.seq = i & 0xFFFFFFFF
        s.version, s.csi_type, s.tx_port = 3, 0, 0
        s.frame, s.slot = (s.t // spf) % 1024, s.t % spf
        s.slots_per_frame, s.scs_khz = spf, scs_khz
        s.start_rb, s.rb_step, s.nid_cell = 0, rb_step, 0
        s.dl_freq_hz = float(d["dl_freq_hz"])
        yield s

class RangeTime:

    def __init__(self, range_fft, history, clutter_tc, window=hann):
        self.win = window
        self.range_fft = range_fft
        self.history = history
        self.alpha = 1.0 / max(clutter_tc, 1)                                    
        self.cols = []
        self.ref = None

    def add(self, snap):
        h, _, self._rt_taus = align_direct_path(snap.h, self.range_fft, getattr(self, '_rt_taus', None))
        n = h.shape[-1]
        rp = np.fft.ifft(h * self.win(n)[None, :], n=self.range_fft, axis=-1)
                                                                                
        if self.ref is None:
            self.ref = rp.copy()
        else:
            self.ref += self.alpha * (rp - self.ref)
        resid = np.sqrt((np.abs(rp - self.ref) ** 2).sum(axis=0))
        self.cols.append(resid)
        if len(self.cols) > self.history:
            self.cols.pop(0)

    def ready(self):
        return len(self.cols) > 8

    def image(self):
        return np.asarray(self.cols).T                 

class RangeDoppler:

    MAX_GAP_FACTOR = 200.0

    lam = 299_792_458.0 / 3.45072e9                                        
    unfold = False
    pair_vel = None

    def __init__(self, cpi, range_fft, clutter, ref_bin_comp, clutter_rank=0,
                 clutter_floor_db=40.0, tvg=False, tvg_power=4.0, tvg_floor_m=None,
                 range_per_bin=None, window=hann, mti_window=0, notch_hz=None):
        self.win = window
        self.mti_window = mti_window
        self.range_per_bin = range_per_bin or 1.0
        self.notch_hz = notch_hz                                                    
        self.notch_used_hz = None
        self.cpi = cpi
        self.range_fft = range_fft
        self.clutter = clutter
        self.ref_comp = ref_bin_comp
        self.clutter_rank = clutter_rank                    
        self.clutter_floor_db = clutter_floor_db
        self.rank_used = None
        self.cancel_db = None
        self.discontinuities = 0
        self.duplicates = 0
        self.buf = []
        self.times = []
        self.ref_delay = []                                                     
        self._t_prev = None
        self._t_base = 0
        self._prev_taus = None
                                                                               
        self.tvg = tvg
        self.tvg_power = tvg_power
        self.tvg_floor_m = tvg_floor_m if tvg_floor_m else (range_per_bin or 1.0)
        self._tvg_gain = None
        if tvg and range_per_bin:
            r = np.arange(range_fft) * range_per_bin
            self._tvg_gain = np.maximum(r, self.tvg_floor_m) ** (tvg_power / 2.0)
            self._tvg_gain = (self._tvg_gain / self._tvg_gain[0]).astype(np.float32)

    def add(self, snap, slot_us):
        h = np.asarray(snap.h, dtype=np.complex64)
        tau_bins = np.nan
        if self.ref_comp:
            h, tau_bins = self._align_to_direct_path(h)
                                         
        if self._t_prev is not None and snap.t < self._t_prev - snap.wrap // 2:
            self._t_base += snap.wrap
        self._t_prev = snap.t
        t = (snap.t + self._t_base) * slot_us * 1e-6

        if self.times:
            dt = t - self.times[-1]
            med = self._median_dt()
            if dt == 0:
                self.duplicates += 1
                return
            if dt < 0 or (med is not None and dt > self.MAX_GAP_FACTOR * med):
                self.discontinuities += 1
                self.buf.clear()
                self.ref_delay.clear()
                self.times.clear()

        self.buf.append(h)
        self.ref_delay.append(tau_bins)
        self.times.append(t)
        if len(self.buf) > self.cpi:
            self.buf.pop(0)
            self.ref_delay.pop(0)
            self.times.pop(0)

    def _median_dt(self):
        if len(self.times) < 4:
            return None
        dt = np.diff(np.asarray(self.times))
        dt = dt[dt > 0]
        return float(np.median(dt)) if dt.size else None

    def _align_to_direct_path(self, h):
        out, tau, self._prev_taus = align_direct_path(h, self.range_fft, self._prev_taus)
        return out, tau

    def ready(self):
        return len(self.buf) == self.cpi

    def drift_stats(self, range_per_bin):
        d = np.asarray(self.ref_delay, dtype=float)
        d = d[np.isfinite(d)]
        if d.size < 2:
            return None
        ang = np.unwrap(2 * np.pi * d / self.range_fft)
        d = ang * self.range_fft / (2 * np.pi) * range_per_bin
        return d.max() - d.min(), d.std()

    def compute(self, f_max=None, freqs=None):
                         
        h = np.asarray(self.buf, dtype=np.complex64)
        n_slow, n_rx, n_rb = h.shape

        if self.clutter:
            h = self._cancel_clutter(h)
        if self.notch_hz is not None:
                                                                                    
            tt = np.asarray(self.times, dtype=float)
            tt = tt - tt[0]
            fl = h.reshape(n_slow, n_rx * n_rb)
            fmax = f_max if f_max else 0.5 / max(np.median(np.diff(tt)), 1e-9)
            h = self._notch(fl, tt, fmax).reshape(n_slow, n_rx, n_rb)

        win_f = self.win(n_rb)[None, None, :]
        rp = np.fft.ifft(h * win_f, n=self.range_fft, axis=2)

        if self._tvg_gain is not None:
            rp = rp * self._tvg_gain[None, None, :]

        t = np.asarray(self.times, dtype=float)
        t = t - t[0]
        win_s = self._time_window(t)[:, None, None]
        rd = self._nudft(rp * win_s, t, n_slow, f_max, freqs)

        mag = np.sqrt((np.abs(rd) ** 2).sum(axis=1))
        self.pair_vel = self._pulse_pair_velocity(rp, t) if self.unfold else None
        return mag

    def _pulse_pair_velocity(self, rp, t):
        dt = np.diff(t)
        short = np.median(dt[dt < np.median(dt)]) if (dt < np.median(dt)).any() else 0.0
        if short <= 0 or short > 0.25 * np.median(dt):
            return None
        idx = np.nonzero(np.abs(dt - short) < 0.25 * short)[0]
        if len(idx) < 4:
            return None
                                                                               
        z = (np.conj(rp[idx]) * rp[idx + 1]).sum(axis=(0, 1))
        return self.lam * np.angle(z) / (4 * np.pi * short)

    def _choose_rank(self, sv, kmax):
        if self.clutter_rank > 0:
            return min(self.clutter_rank, kmax)
        keep = sv >= sv[0] * 10 ** (-self.clutter_floor_db / 20.0)
        return int(max(1, min(np.count_nonzero(keep), kmax, 8)))

    def _time_window(self, t):
        span = t[-1] - t[0]
        if span <= 0:
            return np.ones_like(t)
        w = self.win(1024)
        return np.interp((t - t[0]) / span, np.linspace(0.0, 1.0, 1024), w)

    def _nudft(self, x, t, n_dop, f_max=None, freqs=None):
        if freqs is None:
            if f_max is None:
                dt = np.diff(t)
                dt = dt[dt > 0]
                f_max = 0.5 / np.median(dt) if dt.size else 0.5
            freqs = np.linspace(-f_max, f_max, n_dop)
        kernel = np.exp(2j * np.pi * np.outer(freqs, t)) / len(t)                   
        return np.tensordot(kernel, x, axes=([1], [0]))

    def span(self):
        if len(self.times) < 2:
            return None
        return self.times[-1] - self.times[0]

    def _cancel_clutter(self, h):
        n_slow, n_rx, n_rb = h.shape
        flat = h.reshape(n_slow, n_rx * n_rb)
        before = np.linalg.norm(flat)
        if self.clutter_rank < 0:
                                                                                  
            flat = flat - self._moving_mean(flat)
            self.rank_used = 0
        else:
            u, sv, vh = np.linalg.svd(flat, full_matrices=False)
            k = self._choose_rank(sv, min(flat.shape) - 1)
            self.rank_used = k
            sv = sv.copy()
            sv[:k] = 0.0
            flat = (u * sv) @ vh
        after = np.linalg.norm(flat)
        self.cancel_db = 20 * np.log10(before / after) if after > 0 else None
        return flat.reshape(n_slow, n_rx, n_rb).astype(np.complex64)

    def _find_interferer_hz(self, flat, t, f_max, guard_hz=1.5):
        freqs = np.linspace(-f_max, f_max, 512)
        keep = np.abs(freqs) > guard_hz                                               
        if not keep.any():
            return None
                                                                              
        n_slow = len(t)
        rp = np.fft.ifft(flat.reshape(n_slow, -1), n=self.range_fft, axis=1)
        lo = max(int(round(2.0 / max(self.range_per_bin, 1e-9))), 2)
        y = rp[:, lo:lo + 256]
                                                      
        pr = np.abs(np.exp(-2j * np.pi * np.outer(freqs[keep], t)) @ y) ** 2

        tot = pr.sum(axis=1)
        flatness = tot**2 / (pr.shape[1] * (pr**2).sum(axis=1) + 1e-30)
        score = tot * flatness
        return float(freqs[keep][int(np.argmax(score))])

    def _notch(self, flat, t, f_max):
        f0 = self.notch_hz
        self.notch_used_hz = f0
        t = np.asarray(t, dtype=float)
                                                                                 
        out = flat
        for f in (f0, -f0):
            s = np.exp(2j * np.pi * f * t)
            a = (np.conj(s) @ out) / float(np.vdot(s, s).real)
            out = out - np.outer(s, a)
        return out.astype(np.complex64)

    def _moving_mean(self, flat):
        n, w = flat.shape[0], self.mti_window
        if w <= 0 or w >= n:
            return flat.mean(axis=0, keepdims=True)
        lead = w // 2
        pad = np.concatenate([np.repeat(flat[:1], lead, axis=0), flat,
                              np.repeat(flat[-1:], w - 1 - lead, axis=0)])
        cs = np.cumsum(np.concatenate([np.zeros_like(flat[:1]), pad]), axis=0)
        return (cs[w:] - cs[:-w])[:n] / w

    def prf(self):
        dt = self.repetition_dt()
        return 1.0 / dt if dt else None

    def sampling_stats(self):
        if len(self.times) < 4:
            return None
        dt = np.diff(np.asarray(self.times))
        dt = dt[dt > 0]
        if dt.size == 0:
            return None
        nominal = np.median(dt)
        on_grid = np.abs(dt - nominal) < 0.25 * nominal
        return nominal, on_grid.mean(), dt.max() / nominal

    def repetition_dt(self):
        if len(self.times) < 4:
            return None
        dt = np.diff(np.asarray(self.times))
        dt = dt[dt > 0]
        if dt.size == 0:
            return None
                                                                              
        long = dt[dt > 3.0 * np.percentile(dt, 10)]
        return float(np.median(long)) if long.size else float(np.median(dt))

def ca_cfar_2d(power, guard, train, threshold_db):
    n_dop, n_range = power.shape
    gd, gr = guard
    td, tr = train
    power = power.astype(np.float64)

    def prefix_sum(x):
        s = np.zeros((n_dop + 1, n_range + 1), dtype=np.float64)
        s[1:, 1:] = np.cumsum(np.cumsum(x, axis=0), axis=1)
        return s

    ii_pow = prefix_sum(power)
    ii_cnt = prefix_sum(np.ones_like(power))

    d_idx = np.arange(n_dop)[:, None]
    r_idx = np.arange(n_range)[None, :]

    def rect(ii, d0, d1, r0, r1):
        d0 = np.clip(d0, 0, n_dop)
        d1 = np.clip(d1, 0, n_dop)
        r0 = np.clip(r0, 0, n_range)
        r1 = np.clip(r1, 0, n_range)
        return ii[d1, r1] - ii[d0, r1] - ii[d1, r0] + ii[d0, r0]

    outer_sum = rect(ii_pow, d_idx - gd - td, d_idx + gd + td + 1, r_idx - gr - tr, r_idx + gr + tr + 1)
    inner_sum = rect(ii_pow, d_idx - gd, d_idx + gd + 1, r_idx - gr, r_idx + gr + 1)
    outer_cnt = rect(ii_cnt, d_idx - gd - td, d_idx + gd + td + 1, r_idx - gr - tr, r_idx + gr + tr + 1)
    inner_cnt = rect(ii_cnt, d_idx - gd, d_idx + gd + 1, r_idx - gr, r_idx + gr + 1)

    train_sum = outer_sum - inner_sum
    train_cnt = np.maximum(outer_cnt - inner_cnt, 1)
    noise = train_sum / train_cnt
    snr_db = 10.0 * np.log10(power / np.maximum(noise, 1e-30))
    mask = snr_db > threshold_db
    return mask, snr_db

def _local_max_mask(power, radius):
    n_dop, n_range = power.shape
    padded = np.pad(power, radius, mode="constant", constant_values=-np.inf)
    is_max = np.ones_like(power, dtype=bool)
    for dd in range(-radius, radius + 1):
        for dr in range(-radius, radius + 1):
            if dd == 0 and dr == 0:
                continue
            neighbor = padded[radius + dd:radius + dd + n_dop, radius + dr:radius + dr + n_range]
            is_max &= power >= neighbor
    return is_max

class Tracker:

    def __init__(self, gate_range_m=3.0, gate_vel_mps=0.5, confirm_m=3, confirm_n=5, max_coast=5):
        self.gate_range = gate_range_m
        self.gate_vel = gate_vel_mps
        self.confirm_m = confirm_m
        self.confirm_n = confirm_n
        self.max_coast = max_coast
        self.tracks = []
        self._next_id = 1

    def update(self, detections):
        used = [False] * len(detections)
        for tr in self.tracks:
            best_i, best_d = None, None
            for i, (r, v, snr) in enumerate(detections):
                if used[i]:
                    continue
                dr = abs(r - tr["range"])
                dv = abs(v - tr["vel"])
                if dr <= self.gate_range and dv <= self.gate_vel:
                    d = (dr / self.gate_range) ** 2 + (dv / max(self.gate_vel, 1e-9)) ** 2
                    if best_d is None or d < best_d:
                        best_i, best_d = i, d
            if best_i is not None:
                r, v, snr = detections[best_i]
                used[best_i] = True
                tr["range"], tr["vel"], tr["snr"] = r, v, snr
                tr["hits"].append(1)
                tr["coast"] = 0
            else:
                tr["hits"].append(0)
                tr["coast"] += 1
            tr["hits"] = tr["hits"][-self.confirm_n:]
            tr["confirmed"] = sum(tr["hits"]) >= self.confirm_m

        self.tracks = [t for t in self.tracks if t["coast"] <= self.max_coast]

        for i, (r, v, snr) in enumerate(detections):
            if not used[i]:
                self.tracks.append({
                    "id": self._next_id, "range": r, "vel": v, "snr": snr,
                    "hits": [1], "coast": 0, "confirmed": False,
                })
                self._next_id += 1

        return [t for t in self.tracks if t["confirmed"]]

def detect(mag, ranges, vels, args, range_res, min_vel_for_detection=None):
    if min_vel_for_detection is None:
        min_vel_for_detection = doppler_notch(vels)
    keep = ranges <= args.max_range
    power = (mag[:, keep].astype(np.float64)) ** 2
    range_per_bin = ranges[1] - ranges[0]
    bins_per_res = max(range_res / range_per_bin, 1.0)
    guard_range_bins = max(1, int(round(args.cfar_guard_range * bins_per_res)))
    train_range_bins = max(guard_range_bins + 1, int(round(args.cfar_train_range * bins_per_res)))
    mask, snr_db = ca_cfar_2d(power, (args.cfar_guard_dop, guard_range_bins),
                              (args.cfar_train_dop, train_range_bins), args.cfar_threshold)
    mask &= _local_max_mask(power, radius=2)
    ranges_kept = ranges[keep]
    mask[:, ranges_kept < args.min_range] = False
    mask[np.abs(vels) < min_vel_for_detection, :] = False
    dop_idx, range_idx = np.nonzero(mask)
    dets = [(float(ranges_kept[ri]), float(vels[di]), float(snr_db[di, ri]))
            for di, ri in zip(dop_idx, range_idx)]
                                                                                  
    if getattr(args, "target_pick", "strongest") == "first":
        dets.sort(key=lambda d: d[0])
    else:
        dets.sort(key=lambda d: -d[2])
    return dets[:32]                                                                         

def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--bind", default="0.0.0.0", help="listen address (default 0.0.0.0)")
    ap.add_argument("--port", type=int, default=5556, help="listen port (default 5556)")
    ap.add_argument("--cpi", type=int, default=128, help="snapshots per coherent processing interval")
    ap.add_argument("--range-fft", type=int, default=2048, help="range FFT size (zero padded)")
    ap.add_argument("--max-range", type=float, default=25.0, help="range axis limit in m")
    ap.add_argument("--max-velocity", type=float, default=0.0,
                    help="velocity axis half-width in m/s; 0 (default) uses the unambiguous "
                         "limit lambda*rate/4 computed from the measured snapshot rate. "
                         "Setting it wider only plots aliases of the static clutter.")
    ap.add_argument("--mode", choices=("range-doppler", "range-time"), default="range-doppler",
                    help="range-time draws a moving target as a track and needs no uniform "
                         "sampling, no CPI and no unaliased velocity - try it first")
    ap.add_argument("--history", type=int, default=300, help="range-time: columns of history")
    ap.add_argument("--clutter-tc", type=float, default=40,
                    help="range-time: static-scene averaging length, in snapshots")
    ap.add_argument("--rx", default="all",
                    help="which RX antennas to use for sensing, 0-based, comma-separated "
                         "(e.g. '1' for antenna 2 only, '0,1' for both). Default all. Use this "
                         "to drop an antenna that is a different element at a different location "
                         "(e.g. the omni carrying the uplink) so it does not pollute the map.")
    ap.add_argument("--csi-type", choices=("auto", "all", "trs", "csirs"), default="auto",
                    help="which CSI-RS resource type to use. 'auto' (default) locks onto "
                         "whichever dominates and discards the other - they measure different "
                         "resource elements, so mixing them is not sound. 'all' mixes anyway.")
    ap.add_argument("--dyn-range", type=float, default=40.0,
                    help="colour scale depth in dB: top = floor + this. It only recolours "
                         "the map, it changes nothing in the data")
    ap.add_argument("--calibrate", type=float, default=0.0, metavar="SECONDS",
                    help="learn the empty-room background for this many seconds, then "
                         "reference every velocity/range cell to it. Keep the scene STILL "
                         "while it learns. Measured on a known walk/stand session this "
                         "separates walking from standing by +11.8 dB where the default "
                         "reference overlaps by -2.4 dB, and it removes fixed interference "
                         "lines (a vibrating fixture) for free")
    ap.add_argument("--scale", choices=("noise", "peak"), default="noise",
                    help="'noise' (default) shows dB above the map's own noise floor, so a "
                         "static scene stays dark; 'peak' normalises to the frame maximum, "
                         "which paints noise red when nothing is moving")
    ap.add_argument("--unfold", action="store_true",
                    help="resolve Doppler aliasing using the 0.5 ms baseline inside each "
                         "TRS burst. The map is built on the 19.5 ms repetition and is "
                         "unambiguous only to +/-1.11 m/s, which is BELOW walking pace, so "
                         "limbs fold back at the wrong velocity - measured on this rig, 20%% "
                         "of a walker's energy and 34%% of confident detections. The short "
                         "baseline inside every burst is unambiguous to +/-43 m/s and was "
                         "being discarded as a sampling defect. Widens the velocity axis to "
                         "--max-velocity (default 2.5 m/s, just past a walker's measured 2.26 "
                         "m/s 99th percentile) and puts each range cell's return in its true "
                         "fold.")
    ap.add_argument("--readout", action="store_true",
                    help="print one live line - range, direction, speed - instead of the "
                         "verbose peak report. For filming, and for rooms too small for the "
                         "heat map to read well")
    ap.add_argument("--range-check", action="store_true",
                    help="score whether the RANGE axis is actually tracking the target. The "
                         "range rate dR/dt and the Doppler velocity are independent "
                         "measurements of the same motion, so their correlation must approach "
                         "+1. Measured on this rig it is +0.01 - the range peak does not follow "
                         "the walker at all, because the target is seen as a modulation of the "
                         "direct-path leakage, which sits at delay 0 wherever the target stands. "
                         "Use it to score a physical change (isolation, polarisation, tilt) in "
                         "one minute instead of arguing about the picture.")
    ap.add_argument("--detect-threshold", type=float, default=15.0,
                    help="dB above the noise floor before a peak is reported as a target")
    ap.add_argument("--no-clutter-removal", action="store_true", help="keep static returns")
    ap.add_argument(
        "--clutter-rank", type=int, default=0,
        help="static subspace components to null; 0 (default) picks the rank adaptively, "
             "-1 falls back to plain mean subtraction")
    ap.add_argument(
        "--clutter-floor", type=float, default=40.0,
        help="adaptive rank: null components within this many dB of the strongest")
    ap.add_argument(
        "--mti-window", type=int, default=0,
        help="with --clutter-rank -1, subtract a RUNNING slow-time mean over this "
             "many snapshots instead of the whole-block mean. A finite window also "
             "removes clutter that drifts rather than only what is exactly static")
    ap.add_argument(
        "--fast-window", choices=tuple(WINDOWS), default="hann",
        help="fast-time (and slow-time) window. 'hann' (default, as in the demo) has "
             "a 2-cell mainlobe half-width; 'blackman-harris' trades 2x that - and "
             "so 2x the direct-path dead zone - for -92 dB sidelobes; 'rect' halves "
             "it, giving a 1.22 m blob against Hann's 2.03 m at 3 dB down, at the "
             "price of -13 dB sidelobes that stay under the display cut in a small "
             "room. Use rect with a short --max-range")
    ap.add_argument(
        "--update-every", type=int, default=25,
        help="redraw every N snapshots. This is the frame-rate knob and it is the "
             "only one that matters: a redraw costs ~38 ms whatever it contains "
             "(set_data itself is free), so at ~150 snapshot/s, 25 asks for 6 fps "
             "and 5 asks for 30 fps - which no VNC session sustains. Falling "
             "behind does not drop packets, it queues them, so the map silently "
             "shows the past; watch for LAG in the [link] line")
    ap.add_argument("--no-ref-comp", action="store_true", help="skip direct-path phase compensation")
    ap.add_argument("--record", metavar="FILE.npz", help="also save raw snapshots on exit")
    ap.add_argument("--replay", metavar="FILE.npz",
                    help="re-run a --record file through this pipeline instead of "
                         "listening on UDP, so a setting can be changed and measured "
                         "on a recording rather than argued about on the live rig")
    ap.add_argument("--headless", action="store_true", help="print peak target instead of plotting")
    ap.add_argument("-v", "--verbose", action="store_true", help="log every snapshot as it arrives")
    ap.add_argument("--stats-every", type=float, default=5.0,
                    help="seconds between link-health lines (0 disables)")
    ap.add_argument(
        "--min-range", type=float, default=0.0,
        help="blank this many m around the direct path. 0 (default) auto-picks "
             "~1.9x the range resolution, the Blackman-Harris windowed mainlobe "
             "half-width - anything closer than that is mathematically inside the "
             "direct path's own skirt, not a separable target, whatever the "
             "clutter cancellation does.")
    ap.add_argument("--notch", default="off", metavar="off|M_PER_S",
                    help="remove one narrowband common-mode line from slow time. This rig "
                         "carries a frame-locked interferer holding ~76%% of the residual at an "
                         "exact submultiple of the 100 Hz frame rate (12.5 Hz in one setup, "
                         "+/-0.54 and +/-0.72 m/s respectively). Give the VELOCITY as read off "
                         "the map; both signs are notched. Set it explicitly - the tool prints a "
                         "suggestion but will not choose for you, because an auto-detector that "
                         "picks the strongest line locks onto a strong target instead. Costs the "
                         "velocity bin at that frequency, so a target moving at exactly that "
                         "speed goes with it")
    ap.add_argument("--target-pick", choices=("strongest", "first"), default="strongest",
                    help="which CFAR detection to report as the target. 'strongest' (default) "
                         "takes the loudest; 'first' takes the earliest arrival, which is the "
                         "physically correct choice indoors - the loudest echo is often a wall "
                         "bounce that arrives LATER than the target and so reads too far away")
    ap.add_argument("--range-mode", choices=("delay", "power", "both"), default="delay",
                    help="how to report a detection's range. 'delay' (default) is time of "
                         "flight, what every radar measures. 'power' inverts the radar "
                         "equation on the echo strength - needs --rcs and is only as good as "
                         "that guess. 'both' prints the two and their ratio, which is a "
                         "multipath test: power much shorter than delay means the delay is "
                         "measuring a bounce path, not the direct one")
    ap.add_argument("--antenna-separation", type=float, default=0.0, metavar="M",
                    help="distance in m between the gNB Tx antenna and this Rx antenna. Sets "
                         "the delay-range offset (a target at true range R reads as "
                         "R - separation/2) and is required by --range-mode power")
    ap.add_argument("--rcs", type=float, default=1.0, metavar="M2",
                    help="assumed target radar cross-section in m^2 for --range-mode power "
                         "(a walking adult is ~0.5-2 m^2 and varies 10-20 dB with aspect)")
    ap.add_argument("--gain-ratio-db", type=float, default=0.0,
                    help="(Gt*Gr)/(Gt'*Gr') in dB for --range-mode power: how much more gain "
                         "the antennas have towards the target than towards each other. 0 "
                         "means they see each other as well as the target, which is the "
                         "pessimistic case and roughly right for a co-mast rig with no "
                         "pattern isolation")
    ap.add_argument("--tvg", action="store_true",
                    help="range/TVG compensation. MEASURED TO DO NOTHING in the default "
                         "--scale noise: each range cell is referenced to its own level, so a "
                         "range-dependent gain cancels exactly. Two injected walkers of equal "
                         "RCS at 2.8 m and 5.8 m - 12.7 dB apart by geometry - come out 0.2 dB "
                         "apart, identically at tvg power 0, 2 and 4. Only useful with "
                         "--scale peak.")
    ap.add_argument("--tvg-power", type=float, default=4.0,
                    help="assumed power-law falloff exponent (4 = monostatic radar equation)")
    ap.add_argument("--tvg-floor-m", type=float, default=0.0,
                    help="range below which TVG gain is clamped flat (default: one range bin)")
    ap.add_argument("--no-cfar", action="store_true",
                    help="skip CA-CFAR detection and tracking; show only the raw heatmap")
    ap.add_argument("--cfar-threshold", type=float, default=13.0,
                    help="dB a cell must exceed its local CFAR noise estimate to be a detection")
    ap.add_argument("--cfar-guard-dop", type=int, default=2,
                    help="CFAR guard half-width, Doppler bins (the Doppler axis is not "
                         "zero-padded, so raw bins are already resolution cells)")
    ap.add_argument("--cfar-guard-range", type=float, default=1.0,
                    help="CFAR guard half-width, in range-RESOLUTION cells, not raw bins - "
                         "the range axis is zero-padded (--range-fft vs ~273 real RBs), so a "
                         "raw-bin guard would sit inside the target's own mainlobe")
    ap.add_argument("--cfar-train-dop", type=int, default=8, help="CFAR training half-width, Doppler bins")
    ap.add_argument("--cfar-train-range", type=float, default=4.0,
                    help="CFAR training half-width, in range-resolution cells")
    ap.add_argument("--track-gate-range", type=float, default=3.0,
                    help="max range jump (m) between updates for a detection to match a track")
    ap.add_argument("--track-gate-vel", type=float, default=0.5,
                    help="max velocity jump (m/s) between updates for a detection to match a track")
    ap.add_argument("--confirm-m", type=int, default=3, help="hits needed within --confirm-n updates to confirm a track")
    ap.add_argument("--confirm-n", type=int, default=5, help="window (updates) the M-of-N confirmation is evaluated over")
    ap.add_argument("--max-coast", type=int, default=5, help="updates a track may go without a hit before it is dropped")
    args = ap.parse_args()

    backlog = {"bytes": 0, "pkt_bytes": 0}
    src = replay_source(args.replay) if args.replay else udp_source(args.bind, args.port, backlog)

    recorded, rec_t, rec_seq = [], [], []
                                                                               
    rec_wrap_base, rec_t_prev = 0, None

    first = next(src)
    slot_us = 1000.0 / (first.slots_per_frame / 10.0)                       
    sc_spacing_hz = first.rb_step * 12 * first.scs_khz * 1e3
    lam = C / first.dl_freq_hz
    max_range = C / (2.0 * sc_spacing_hz)
    n_rb_first = first.h.shape[1]
    range_res = C / (2.0 * n_rb_first * sc_spacing_hz)
                                                                                   
    ranges = range_axis(args.range_fft, sc_spacing_hz) + args.antenna_separation / 2.0
    range_per_bin = max_range / args.range_fft

    window_fn, mainlobe_cells = WINDOWS[args.fast_window]
    mainlobe_half_m = mainlobe_cells * range_res
    if args.min_range <= 0:
        args.min_range = round(mainlobe_half_m, 2)
        print(f"--min-range not set: using {args.min_range:.2f} m "
              f"({mainlobe_cells:g}x the {range_res:.2f} m range resolution, the "
              f"{args.fast_window} direct-path mainlobe half-width)", file=sys.stderr)
    elif args.min_range < mainlobe_half_m:
        print(f"NOTE: --min-range {args.min_range:.2f} m is inside the windowed "
              f"direct-path mainlobe (~{mainlobe_half_m:.2f} m half-width), so a "
              f"target there is not separable from the leakage *in range*. It is "
              f"still separable in Doppler: the direct path sits at zero velocity "
              f"and MTI removes it, which is why a walker has been detected at "
              f"1.63 m here. Use --clutter-rank -1 - the adaptive subspace "
              f"canceller nulls targets this close.", file=sys.stderr)

    if args.clutter_rank == 0 and args.max_range <= 6.0:
        print(f"NOTE: --max-range {args.max_range:g} m is close range; the adaptive clutter "
              f"canceller tends to null targets that share the direct path's subspace. "
              f"Use --clutter-rank -1 if targets vanish.", file=sys.stderr)

    proc = RangeDoppler(
        args.cpi, args.range_fft, not args.no_clutter_removal, not args.no_ref_comp,
        args.clutter_rank, args.clutter_floor, tvg=args.tvg, tvg_power=args.tvg_power,
        tvg_floor_m=args.tvg_floor_m or None, range_per_bin=range_per_bin,
        window=window_fn, mti_window=args.mti_window,
        notch_hz=(None if args.notch == 'off' else 2.0 * float(args.notch) / lam))
    tracker = Tracker(args.track_gate_range, args.track_gate_vel, args.confirm_m,
                       args.confirm_n, args.max_coast) if not args.no_cfar else None
    proc.lam = lam
    proc.unfold = args.unfold

    if args.rx.strip().lower() in ("all", ""):
        rx_sel = list(range(first.num_rx))
    else:
        rx_sel = sorted({int(x) for x in args.rx.split(",")})
        bad = [i for i in rx_sel if i < 0 or i >= first.num_rx]
        if bad:
            print(f"error: --rx {args.rx} but only {first.num_rx} antenna(s) present (0..{first.num_rx-1})",
                  file=sys.stderr)
            sys.exit(2)

    mag = np.abs(first.h)
    print(f"""
first snapshot received -- decoding OK
  wire format v{first.version}, seq {first.seq}, frame {first.frame} slot {first.slot}
  PCI {first.nid_cell}, DL {first.dl_freq_hz/1e6:.2f} MHz, {first.scs_khz} kHz SCS
  {n_rb_first} RB samples x {first.num_rx} RX antenna(s), start RB {first.start_rb}, step {first.rb_step}
  unambiguous range {max_range:.0f} m, range resolution {range_res:.2f} m""",
          file=sys.stderr)
                                                                               
    for a in range(first.num_rx):
        used = "  <- using" if a in rx_sel else "  (ignored)"
        print(f"  antenna {a}: |H| median {np.median(np.abs(first.h[a])):7.0f}{used}", file=sys.stderr)
    if len(rx_sel) < first.num_rx:
        print(f"  sensing on antenna(s) {rx_sel} only", file=sys.stderr)
    mag = np.abs(first.h[rx_sel])
    if np.median(mag) < 1.0:
        print("  !! channel estimates are essentially zero -- is the UE actually receiving CSI-RS?",
              file=sys.stderr)
    elif np.median(mag) > 20000:
        print("  !! channel estimates near int16 full scale -- receiver may be saturating,"
              " lower --ue-rxgain", file=sys.stderr)
    print(file=sys.stderr)

    rt = RangeTime(args.range_fft, args.history, args.clutter_tc, window=window_fn)
    plotter = rt_plot = None
    if not args.headless:
        if args.mode == "range-time":
            rt_plot = make_rt_plotter(args, ranges)
        else:
            plotter = make_plotter(args, ranges)

    last_seq = None
    drops = 0
    n_since = 0
    n_rx_pkts = 0
    t_stats = time.time()
    warned = {"migration": False, "gaps": False, "alias": False, "resync": False, "rate": False, "lag": False}
    rates = []
    bg = {"frames": [], "ref": None, "t0": 0.0} if args.calibrate > 0 else None
    rk = []
    first_seq = first.seq
    type_count = {}
    want_type = {"all": "ALL", "trs": 0, "csirs": 1}.get(args.csi_type)
    if want_type == "ALL":
        want_type = None
        type_count = None
    t_last = time.time()
    try:
        for snap in src:
                                                                           
            if len(rx_sel) < snap.num_rx:
                snap.h = snap.h[rx_sel]
                snap.num_rx = len(rx_sel)
            if last_seq is not None and snap.seq != (last_seq + 1) & 0xFFFFFFFF:
                lost = (snap.seq - last_seq - 1) & 0xFFFFFFFF
                if snap.seq < last_seq and lost > 0x7FFFFFFF:
                                                                              
                    print(f"  ! UE restarted (seq {last_seq} -> {snap.seq}); resetting", file=sys.stderr)
                    proc.buf.clear(); proc.times.clear(); proc.ref_delay.clear()
                    proc._t_prev = None; proc._t_base = 0
                    first_seq = snap.seq
                    drops = 0
                else:
                    drops += lost
                    print(f"  ! {lost} snapshot(s) lost before seq {snap.seq}", file=sys.stderr)
            last_seq = snap.seq
            n_rx_pkts += 1

            if type_count is None:                                      
                pass
            else:
                type_count[snap.csi_type] = type_count.get(snap.csi_type, 0) + 1
            if type_count is not None and want_type is None:
                if sum(type_count.values()) < 32:
                    continue                                               
                want_type = max(type_count, key=type_count.get)
                names = {0: "TRS", 1: "CQI CSI-RS"}
                seen = ", ".join(f"{names.get(t, t)} x{c}" for t, c in sorted(type_count.items()))
                print(f"locked onto {names.get(want_type, want_type)} ({seen})", file=sys.stderr)
                if len(type_count) > 1:
                    print("  both resource types are present; discarding the other one, as they",
                          file=sys.stderr)
                    print("  sample different REs and mixing them raises the false-alarm floor.",
                          file=sys.stderr)
                    print("  Override with --csi-type trs|csirs|all.", file=sys.stderr)
            if type_count is not None and want_type is not None and snap.csi_type != want_type:
                continue
            if args.verbose:
                m = np.abs(snap.h)
                print(f"  seq {snap.seq:6d}  frame {snap.frame:4d} slot {snap.slot:2d}  "
                      f"{snap.num_rx}x{snap.h.shape[1]} RB  |H| med {np.median(m):7.1f} "
                      f"max {m.max():7.1f}", file=sys.stderr)
            if args.stats_every > 0 and time.time() - t_stats >= args.stats_every:
                dt_stats = time.time() - t_stats
                m = np.abs(snap.h)
                st = proc.sampling_stats()
                reg = ""
                if st:
                    reg = f"  on-grid {100*st[1]:.0f}%  worst gap {st[2]:.0f}x"
                                                                                  
                rsy = f"  resyncs {proc.discontinuities}" if proc.discontinuities else ""
                                                                                
                lag = ""
                if backlog["pkt_bytes"] and n_rx_pkts:
                    behind = backlog["bytes"] / backlog["pkt_bytes"] / (n_rx_pkts / dt_stats)
                    if behind > 0.3:
                        lag = f"  LAG {behind:.1f}s"
                print(f"[link] {n_rx_pkts/dt_stats:5.1f} snapshot/s  "
                      f"total {snap.seq - first_seq + 1}  lost {drops}  "
                      f"|H| median {np.median(m):.0f}{reg}{rsy}{lag}", file=sys.stderr)
                if lag and not warned["lag"]:
                    warned["lag"] = True
                    print("  !! the receiver is behind real time - the map is showing the past.",
                          file=sys.stderr)
                    print("     Every packet must be processed (the CPI needs a contiguous record),",
                          file=sys.stderr)
                    print("     so falling behind queues rather than drops, and 'lost' stays 0.",
                          file=sys.stderr)
                    print("     Raise --update-every, shrink --max-range, or plot on the local",
                          file=sys.stderr)
                    print("     display instead of over VNC.", file=sys.stderr)
                if proc.discontinuities and not warned["resync"]:
                    warned["resync"] = True
                    print(f"  !! {proc.discontinuities} timing discontinuity(ies): the UE frame counter "
                          f"jumped, so the window was restarted.", file=sys.stderr)
                    print("     Coherent integration cannot span a resync. If this keeps climbing the",
                          file=sys.stderr)
                    print("     link is unstable and no map will accumulate - fix that first.",
                          file=sys.stderr)
                                                                                 
                if args.range_check and len(rk) > 20:
                    a = np.asarray(rk)
                    keep_dt = np.diff(a[:, 0]) < 1.0
                    if keep_dt.sum() > 15:
                        dR = np.diff(a[:, 1])[keep_dt] / np.diff(a[:, 0])[keep_dt]
                        vv = a[:-1, 2][keep_dt]
                        cc = float(np.corrcoef(vv, dR)[0, 1]) if np.std(dR) > 0 else 0.0
                        verdict = ("range IS tracking" if cc > 0.5 else
                                   "weak" if cc > 0.2 else "range is NOT tracking")
                        print(f"[range-check] corr(v, dR/dt) = {cc:+.3f} over "
                              f"{int(keep_dt.sum())} detections -- {verdict}", file=sys.stderr)
                rates.append(n_rx_pkts / dt_stats)
                if len(rates) >= 4 and not warned["rate"]:
                    lo, hi = min(rates[-4:]), max(rates[-4:])
                    if hi > 1.5 * lo:
                        warned["rate"] = True
                        print(f"  !! snapshot rate is swinging ({lo:.0f}-{hi:.0f}/s). The velocity "
                              f"axis is computed from this rate,", file=sys.stderr)
                        print("     so it is wrong by the same factor whenever it dips, and a CPI "
                              "that spans a stall", file=sys.stderr)
                        print("     loses coherence entirely. This is host CPU scheduling, not RF - "
                              "check the UE is not", file=sys.stderr)
                        print("     sharing cores with the gNB.", file=sys.stderr)
                if st and st[1] < 0.9 and not warned["gaps"]:
                    warned["gaps"] = True
                    print(f"  !! only {100*st[1]:.0f}% of snapshots follow the nominal "
                          f"{st[0]*1e3:.0f} ms interval.", file=sys.stderr)
                    print("     The UE is not delivering a CSI-RS estimate every occasion, so the",
                          file=sys.stderr)
                    print("     slow-time record is gapped. Doppler is computed against the real",
                          file=sys.stderr)
                    print("     timestamps to cope, but gaps still raise the sidelobe floor -",
                          file=sys.stderr)
                    print("     see 'Gapped slow-time sampling' in the README.", file=sys.stderr)
                n_rx_pkts = 0
                t_stats = time.time()
            if args.record:
                if rec_t_prev is not None and snap.t < rec_t_prev - snap.wrap // 2:
                    rec_wrap_base += snap.wrap
                rec_t_prev = snap.t
                recorded.append(snap.h)
                rec_t.append(snap.t + rec_wrap_base)
                rec_seq.append(snap.seq)
            if args.mode == "range-time":
                rt.add(snap)
                n_since += 1
                if not rt.ready() or n_since < args.update_every:
                    continue
                n_since = 0
                img = rt.image()
                img_db = 20 * np.log10(img + 1e-12)
                img_db -= img_db.max()
                img_db[ranges < args.min_range, :] = -999
                if rt_plot is not None:
                    if not rt_plot(img_db):
                        break
                elif args.replay or time.time() - t_last > 1.0:
                    t_last = time.time()
                    keep = ranges <= args.max_range
                    sub = img_db[keep, :]
                    idx = np.unravel_index(np.argmax(sub), sub.shape)
                    print(f"range-time: strongest moving return at {ranges[keep][idx[0]]:5.1f} m "
                          f"({sub[idx]:5.1f} dB), {len(rt.cols)} columns", flush=True)
                continue

            proc.add(snap, slot_us)
            if not proc.ready():
                continue
            n_since += 1
            if n_since < args.update_every:
                continue
            n_since = 0

            prf = proc.prf()
            cpi_s = proc.span()
            if prf is None or not cpi_s:
                continue
                                                                                  
            rate_avg = (args.cpi - 1) / cpi_s
            rep_dt = proc.repetition_dt()
            rate_unamb = (1.0 / rep_dt) if rep_dt else rate_avg
            v_unamb = lam * rate_unamb / 4.0
                                                                               
            v_max = v_unamb if args.unfold else (
                min(args.max_velocity, v_unamb) if args.max_velocity > 0 else v_unamb)
            v_disp = (args.max_velocity if args.max_velocity > 0 else UNFOLD_MAX_MPS)\
                if args.unfold else v_max
            if args.max_velocity > v_unamb * 1.05 and not args.unfold and not warned["alias"]:
                print(f"NOTE: --max-velocity {args.max_velocity:.2f} m/s exceeds the "
                      f"unambiguous limit; clamped to +/-{v_unamb:.2f} m/s. Anything "
                      f"beyond it is an alias of something inside it, not a new target.",
                      file=sys.stderr)
            if not warned["alias"]:
                warned["alias"] = True
                print(f"unambiguous velocity +/-{v_unamb:.2f} m/s "
                      f"(lambda x {rate_unamb:.0f} snapshot/s / 4)", file=sys.stderr)
                if rate_avg > rate_unamb * 1.3:
                    print(f"  NOTE: snapshots arrive in bursts - {rate_avg:.0f}/s on average but the",
                          file=sys.stderr)
                    print(f"  pattern repeats only {rate_unamb:.0f} times/s, which is what sets the limit.",
                          file=sys.stderr)
                    print("  (a TRS resource set sends 2-4 snapshots in adjacent slots, then waits)",
                          file=sys.stderr)
                print(f"  A target faster than {v_unamb:.2f} m/s folds back and reads with the "
                      f"wrong sign - walking is 1.2-1.4 m/s, so walk slowly when testing.",
                      file=sys.stderr)
            vels = velocity_axis(v_max, args.cpi)
            dopp_freqs = 2.0 * vels / lam                                              
            f_max = 2.0 * v_max / lam
            if not warned["migration"]:
                warned["migration"] = True
                v_walk = range_res / cpi_s
                rate = args.cpi / cpi_s
                print(
                    f"CPI {args.cpi} snapshots spans {cpi_s:.2f} s "
                    f"({rate:.1f} snapshot/s effective); velocity axis +/-{v_max:.1f} m/s, "
                    f"resolution {lam/(2*cpi_s):.3f} m/s",
                    file=sys.stderr,
                )
                if v_walk < 1.5:
                    print(
                        f"WARNING: a target faster than {v_walk:.2f} m/s crosses a range cell "
                        f"within this CPI and will smear. Walking is ~1.2 m/s - "
                        f"use --cpi {max(8, int(rate * range_res / 1.2))} or less.",
                        file=sys.stderr,
                    )
            mag = proc.compute(f_max, dopp_freqs)
            if args.unfold and proc.pair_vel is not None:
                mag, vels_disp = unfold_folds(mag, vels, proc.pair_vel, v_max, v_disp)
            else:
                vels_disp = vels
            mag_db = 20 * np.log10(mag + 1e-12)
            if bg is not None:
                                                                                
                if bg["ref"] is None:
                    bg["frames"].append(mag_db)
                                                                                 
                    bg["t0"] += args.update_every * cpi_s / max(args.cpi - 1, 1)
                    if bg["t0"] >= args.calibrate:
                        bg["ref"] = np.median(np.asarray(bg["frames"]), axis=0)
                        bg["frames"] = []
                        print(f"background learned from {args.calibrate:.0f} s "
                              f"- keep the scene empty no longer", file=sys.stderr)
                    mag_db = mag_db - np.median(mag_db, axis=0, keepdims=True)
                else:
                    mag_db = mag_db - bg["ref"]
                                                                                  
                    mag_db = mag_db - np.median(mag_db)
            elif args.scale == "noise":
                                                                               
                mag_db -= np.median(mag_db, axis=0, keepdims=True)
            else:
                                                                                  
                ref_band = (ranges >= args.min_range) & (ranges <= args.max_range)
                moving = np.abs(vels_disp) > doppler_notch(vels_disp)
                if ref_band.any() and moving.any():
                    mag_db -= mag_db[np.ix_(moving, ref_band)].max()
                else:
                    mag_db -= mag_db.max()

            mag_db[:, ranges < args.min_range] = -999 if args.scale == "peak" else 0.0
            drift = proc.drift_stats(max_range / args.range_fft)

            if args.range_check:
                sub = mag_db[:, (ranges >= args.min_range) & (ranges <= args.max_range)]
                mv = np.abs(vels_disp) > doppler_notch(vels_disp)
                if mv.any():
                    sv = sub[mv]
                    iy, ix = np.unravel_index(np.argmax(sv), sv.shape)
                    if sv[iy, ix] >= args.detect_threshold:
                        rk.append((time.time(),
                                   float(ranges[(ranges >= args.min_range)
                                                & (ranges <= args.max_range)][ix]),
                                   float(vels_disp[mv][iy])))
                        if len(rk) > 400:
                            del rk[:200]

            confirmed = []
            if tracker is not None:
                dets = detect(mag, ranges, vels_disp, args, range_res)
                confirmed = tracker.update(dets)

            if args.readout and (args.replay or time.time() - t_last > 0.25):
                t_last = time.time()
                report_readout(mag_db, ranges, vels_disp, args, mag, args.max_range)
            if plotter is not None:
                st_now = proc.sampling_stats()
                if not plotter(mag_db, float(np.max(np.abs(vels_disp))), prf, drops, drift, proc.cancel_db,
                               st_now[1] if st_now else None, confirmed):
                    break
            elif not args.readout and (args.replay or time.time() - t_last > 1.0):
                t_last = time.time()
                report_peak(mag_db, ranges, vels_disp, args, prf, drops, drift, proc.cancel_db, mag)
                if tracker is not None:
                    if confirmed:
                        for t in sorted(confirmed, key=lambda t: t["id"]):
                            print(f"  confirmed track #{t['id']}: range {t['range']:5.1f} m  "
                                  f"velocity {t['vel']:+5.2f} m/s  ({t['snr']:4.1f} dB, "
                                  f"{sum(t['hits'])}/{len(t['hits'])} hits)", flush=True)
                    else:
                        print("  no confirmed track", flush=True)
    except KeyboardInterrupt:
        pass
    finally:
        if args.record and recorded:
            np.savez_compressed(
                args.record,
                h=np.asarray(recorded),
                slot_idx=np.asarray(rec_t),
                seq=np.asarray(rec_seq),
                slots_per_frame=first.slots_per_frame,
                slot_us=slot_us,
                sc_spacing_hz=sc_spacing_hz,
                dl_freq_hz=first.dl_freq_hz,
            )
            print(f"\nsaved {len(recorded)} snapshots to {args.record}", file=sys.stderr)

def unfold_folds(mag, vels, pair_vel, v_max, v_disp):
    fold = 2.0 * v_max
    n_dop, n_rng = mag.shape
    peak = mag.max(axis=0)
                                                                             
    gate = np.median(mag) * 10 ** (noise_ceiling_db(n_dop) / 20.0)
    k = np.zeros(n_rng, dtype=int)
    live = peak > gate
    if live.any():
        v_fine = vels[np.argmax(mag, axis=0)]
        k[live] = np.round((pair_vel[live] - v_fine[live]) / fold).astype(int)
                                                                              
    kmax = min(int(np.abs(k).max()),
               max(0, int(np.ceil((v_disp - v_max) / fold))))
    if kmax == 0:
        return mag, vels
    k = np.clip(k, -kmax, kmax)
    dv = vels[1] - vels[0] if len(vels) > 1 else 0.0
    per = int(round(fold / dv)) if dv else n_dop
                                                                           
    out = np.repeat(np.median(mag, axis=0, keepdims=True),
                    n_dop + 2 * kmax * per, axis=0).astype(mag.dtype)
    base = kmax * per
    for j in range(n_rng):
        lo = base + k[j] * per
        out[lo:lo + n_dop, j] = mag[:, j]
    vfull = (np.arange(out.shape[0]) - base) * dv + vels[0]
    keep = np.abs(vfull) <= v_disp
    return out[keep], vfull[keep]

def noise_ceiling_db(n_cells):
    return 10.0 * np.log10(np.log(max(n_cells, 2)) / np.log(2.0))

def doppler_notch(vels, floor=0.05):
    dv = float(vels[1] - vels[0]) if len(vels) > 1 else floor
    return max(floor, 1.5 * dv)

def report_readout(mag_db, ranges, vels, args, mag, max_range):
    keep = ranges <= max_range
    sub = mag_db[:, keep].copy()
    sub[np.abs(vels) < doppler_notch(vels), :] = -999
    iy, ix = np.unravel_index(np.argmax(sub), sub.shape)
    ceil = noise_ceiling_db(mag_db.shape[0] * int(keep.sum()))
    ref = 20 * np.log10(mag[:, keep] + 1e-12)
    ref = ref - np.median(ref, axis=0, keepdims=True)
    snr = float(ref[iy, ix])
    if snr < max(args.detect_threshold, ceil):
        sys.stdout.write("\r  .   no target                                          ")
        sys.stdout.flush()
        return
    rng, vel = float(ranges[keep][ix]), float(vels[iy])
                                                                 
    way = "AWAY      ->" if vel > 0 else "APPROACHING <-"
    n = int(np.clip(rng / max_range * 16, 0, 16))
    bar = "#" * n + "." * (16 - n)
    sys.stdout.write(f"\r  *  {rng:5.1f} m  {way}  {abs(vel):4.2f} m/s  [{bar}]  {snr:4.1f} dB  ")
    sys.stdout.flush()

def report_peak(mag_db, ranges, vels, args, prf, drops, drift, cancel_db, mag=None):
    keep = ranges <= args.max_range
    sub = mag_db[:, keep].copy()
                                                                      
    sub[np.abs(vels) < doppler_notch(vels), :] = -999
    idx = np.unravel_index(np.argmax(sub), sub.shape)
    vel = vels[idx[0]]
    walk = f"walk {drift[0]:5.2f} m" if drift else "walk    n/a"
    canc = f"cancel {cancel_db:4.1f} dB" if cancel_db else "cancel   n/a"
    if getattr(args, "target_pick", "strongest") == "first":
                                                                                
        per_range = sub.max(axis=0)
        over = np.nonzero(per_range >= args.detect_threshold)[0]
        if over.size:
            ri = int(over[0])
            idx = (int(np.argmax(sub[:, ri])), ri)
            vel = vels[idx[0]]
    snr = sub[idx]
                                                                                
    ceil = noise_ceiling_db(mag_db.shape[0] * int(keep.sum()))
                                                                                
    if mag is not None:
        ref = 20 * np.log10(mag[:, keep] + 1e-12)
        ref = ref - np.median(ref, axis=0, keepdims=True)
        snr_detect = float(ref[idx])
    else:
        snr_detect = snr
    if snr_detect < max(args.detect_threshold, ceil):
        what = (f"no target (loudest bin {snr_detect:4.1f} dB over median, "
                f"pure noise reaches {ceil:4.1f} dB)")
    else:
        r_delay = ranges[keep][idx[1]]
        what = (f"target: range {r_delay:5.1f} m  "
                f"velocity {vel:+5.2f} m/s  ({snr:5.1f} dB)")
        if args.range_mode != "delay" and mag is not None:
            r_pwr = float(range_from_power(mag[:, keep][idx], args.rcs,
                                           args.antenna_separation, args.gain_ratio_db))
            if args.range_mode == "power":
                what = (f"target: range {r_pwr:5.1f} m (from power)  "
                        f"velocity {vel:+5.2f} m/s  ({snr:5.1f} dB)")
            else:
                                                                            
                hint = ""
                if r_delay > 0 and r_pwr > 0:
                    ratio = r_delay / r_pwr
                    if ratio > 2.0:
                        hint = "  <- delay >> power: likely a multipath bounce"
                    elif ratio < 0.5:
                        hint = "  <- power >> delay: echo weak for its delay (off-beam or low RCS)"
                what = (f"target: delay {r_delay:5.1f} m  power {r_pwr:5.1f} m  "
                        f"velocity {vel:+5.2f} m/s  ({snr:5.1f} dB){hint}")
    print(f"PRF {prf:5.1f} Hz  drops {drops:4d}  {walk}  {canc}  {what}", flush=True)

def make_rt_plotter(args, ranges):
    import matplotlib.pyplot as plt

    fig, ax = plt.subplots(figsize=(9, 6))
    keep = ranges <= args.max_range
    img = ax.imshow(np.zeros((int(keep.sum()), args.history)), origin="lower", aspect="auto",
                    cmap="jet", vmin=-args.dyn_range, vmax=0, interpolation="nearest",
                    extent=[-args.history, 0, float(ranges[keep][0]), float(ranges[keep][-1])])
    ax.set_xlabel("Snapshots ago")
    ax.set_ylabel("Distance (m)")
    ax.set_title("Range-Time  (a moving target draws a diagonal track)")
    fig.colorbar(img, ax=ax)
    plt.show(block=False)

    def update(img_db):
        if not plt.fignum_exists(fig.number):
            return False
        d = img_db[keep, :]
        img.set_data(d)
        img.set_extent([-d.shape[1], 0, float(ranges[keep][0]), float(ranges[keep][-1])])
        fig.canvas.draw_idle()
        fig.canvas.flush_events()
        return True

    return update

def make_plotter(args, ranges):
    import matplotlib.pyplot as plt

    from matplotlib.widgets import Slider

    fig, ax = plt.subplots(figsize=(7, 7))
    fig.subplots_adjust(bottom=0.20)
    keep = ranges <= args.max_range
    n_keep = int(keep.sum())
                                                                               
    if args.scale == "noise":
        lo = noise_ceiling_db(args.cpi * n_keep)
        hi = lo + args.dyn_range
        print(f"colour floor at {lo:.1f} dB (what a {args.cpi}x{n_keep}-cell map of "
              f"pure noise reaches); below that is drawn flat", file=sys.stderr)
    else:
        lo, hi = -args.dyn_range, 0.0
    img = ax.imshow(
        np.zeros((args.cpi, n_keep)),
        origin="lower",
        aspect="auto",
        cmap="jet",
        vmin=lo,
        vmax=hi,
        interpolation="nearest",
    )
                                                                                  
    ax_lo = fig.add_axes([0.15, 0.07, 0.70, 0.025])
    ax_hi = fig.add_axes([0.15, 0.02, 0.70, 0.025])
    s_lo = Slider(ax_lo, "floor dB", -60.0, 40.0, valinit=lo, valstep=0.5)
    s_hi = Slider(ax_hi, "top dB", -60.0, 40.0, valinit=hi, valstep=0.5)

    def _set_clim(_=None):
        a, b = float(s_lo.val), float(s_hi.val)
        img.set_clim(a, max(b, a + 1.0))                            
        fig.canvas.draw_idle()

    s_lo.on_changed(_set_clim)
    s_hi.on_changed(_set_clim)
    fig._isac_sliders = (s_lo, s_hi)                                          

    ax.set_xlabel("Velocity (m/s)")
    ax.set_ylabel("Distance (m)")
    ax.set_title("Range-Doppler Map")
                                                                             
    fig.colorbar(img, ax=ax)
                                                                                  
    track_scatter = ax.scatter([], [], s=140, facecolors="none", edgecolors="white", linewidths=1.8)
    track_labels = []
    plt.show(block=False)

    state = {"n": 0}

    def update(mag_db, v_max, prf, drops, drift, cancel_db, duty=None, tracks=None):
        if not plt.fignum_exists(fig.number):
            return False
                                        
        img.set_data(mag_db[:, keep].T)
                                                                                 
        dv = (2 * v_max / (mag_db.shape[0] - 1)) if mag_db.shape[0] > 1 else 0.0
        img.set_extent([-v_max - dv / 2, v_max + dv / 2,
                        float(ranges[keep][0]), float(ranges[keep][-1])])
                                                                             
        ax.set_xlim(-v_max - dv / 2, v_max + dv / 2)
                                                                               
        for lbl in track_labels:
            lbl.remove()
        track_labels.clear()
        if tracks:
            track_scatter.set_offsets([(t["vel"], t["range"]) for t in tracks])
            for t in tracks:
                track_labels.append(ax.annotate(f"#{t['id']}", (t["vel"], t["range"]),
                                                 xytext=(6, 6), textcoords="offset points",
                                                 color="white", fontsize=9, fontweight="bold"))
        else:
            track_scatter.set_offsets(np.zeros((0, 2)))

        state["n"] += 1
        if state["n"] % 10 == 0:
            walk = f", walk {drift[0]:.2f} m" if drift else ""
            canc = f", cancel {cancel_db:.0f} dB" if cancel_db else ""
            grid = f", on-grid {100*duty:.0f}%" if duty is not None else ""
            ntrk = f", {len(tracks)} confirmed" if tracks is not None else ""
            ax.set_title(f"Range-Doppler Map  (PRF {prf:.0f} Hz{walk}{canc}{grid}{ntrk})")
        fig.canvas.draw_idle()
        fig.canvas.flush_events()
        return True

    return update

if __name__ == "__main__":
    main()
