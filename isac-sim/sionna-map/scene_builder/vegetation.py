# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0

"""vegetation.py - trees of a site model as ray-traceable geometry.

Each tree becomes a trunk (ITU wood) and a crown: an ellipsoid for a broadleaf, a cone for a
conifer, at the height and crown radius in the site's trees.json - the same shapes, at the same
sizes, that the map draws.

How a crown attenuates
----------------------
Sionna RT treats every surface a ray crosses as a slab of the material's thickness. A ray
through a crown therefore crosses two slabs, entering and leaving. The crown material is
chosen so that those two crossings lose what ITU-R P.833 says that much foliage loses:

  gamma(f)   specific attenuation of foliage, dB/m. ITU-R P.833-10 Table 1 gives measured
             values from 105.9 MHz to 2117.5 MHz (0.04 ... 0.34 dB/m, in-leaf mixed woodland);
             a power law fitted to those five points, gamma = a f^b, carries it to the carrier.
             This is an extrapolation above 2.1 GHz and is reported as one.
  eps_r      1.1. Foliage is mostly air: leaves and twigs fill ~1 % of a crown's volume with a
             water-bearing material of permittivity ~20-40, so the bulk permittivity is close
             to 1. This keeps reflection off the crown boundary negligible (|Gamma|^2 ~ -32 dB),
             as it is for a real tree, and bounds the in-slab path length at grazing incidence.
  sigma      chosen so a plane wave inside the material decays at gamma dB/m.
  thickness  2/3 of the crown radius per crossing. The mean chord of a sphere through random
             directions is 4R/3; two crossings of 2R/3 lose gamma times that mean chord.

Leaf-off foliage (winter) loses about 20 % less at ~1 GHz (P.833-10 section 2.1); the in-leaf
values are used, which is the conservative case for coverage.
"""
import math
import os
import sys

import numpy as np

# ITU-R P.833-10 Table 1: frequency (MHz), specific attenuation (dB/m)
P833_TABLE1 = [(105.9, 0.04), (466.475, 0.12), (949.0, 0.17), (1852.2, 0.30), (2117.5, 0.34)]
EPS_R = 1.1
ETA0 = 376.730313668
THICKNESS_BINS = [0.5, 0.75, 1.0, 1.5, 2.0, 2.5, 3.0, 4.0, 5.0, 6.0, 8.0]


def gamma_db_per_m(f_hz):
    """Power law through P.833-10 Table 1, evaluated at f. Returns (gamma, a, b)."""
    f = np.log([p[0] for p in P833_TABLE1])
    g = np.log([p[1] for p in P833_TABLE1])
    b, ln_a = np.polyfit(f, g, 1)
    a = math.exp(ln_a)
    return a * (f_hz / 1e6) ** b, a, b


def conductivity_for(gamma_db_m, f_hz, eps_r=EPS_R):
    """sigma (S/m) giving a plane-wave attenuation of gamma dB/m in a medium of permittivity
    eps_r. Exact for a lossy dielectric: alpha = w sqrt(mu eps/2) sqrt(sqrt(1+(s/we)^2) - 1)."""
    alpha = gamma_db_m / (20.0 / math.log(10.0))          # Np/m
    w = 2 * math.pi * f_hz
    eps = eps_r * 8.8541878128e-12
    mu = 4e-7 * math.pi
    # invert alpha(sigma): (alpha / (w sqrt(mu eps / 2)))^2 = sqrt(1 + x^2) - 1, x = s / (w eps)
    k = (alpha / (w * math.sqrt(mu * eps / 2.0))) ** 2
    x = math.sqrt((k + 1.0) ** 2 - 1.0)
    return x * w * eps


def load_trees(path):
    import json
    t = json.load(open(path))
    return t["trees"], t.get("kinds", {})


def _bin(t):
    return min(THICKNESS_BINS, key=lambda b: abs(b - t))


def _ellipsoid(seg=6, rings=3):
    """Unit sphere as (vertices, faces): top, rings x seg, bottom."""
    v = [(0.0, 0.0, 1.0)]
    for i in range(1, rings + 1):
        ph = i / (rings + 1) * math.pi
        for s in range(seg):
            th = s / seg * 2 * math.pi
            v.append((math.sin(ph) * math.cos(th), math.sin(ph) * math.sin(th), math.cos(ph)))
    v.append((0.0, 0.0, -1.0))
    f = []
    ring = lambda i, s: 1 + (i - 1) * seg + (s % seg)
    bot = len(v) - 1
    for s in range(seg):
        f.append((0, ring(1, s), ring(1, s + 1)))
        f.append((bot, ring(rings, s + 1), ring(rings, s)))
    for i in range(1, rings):
        for s in range(seg):
            a, b, c, d = ring(i, s), ring(i, s + 1), ring(i + 1, s + 1), ring(i + 1, s)
            f += [(a, b, c), (a, c, d)]
    return np.array(v), np.array(f)


def _cone(seg=6):
    """Unit cone: base circle at z=0 radius 1, apex at z=1, closed base."""
    v = [(math.cos(s / seg * 2 * math.pi), math.sin(s / seg * 2 * math.pi), 0.0) for s in range(seg)]
    v += [(0.0, 0.0, 1.0), (0.0, 0.0, 0.0)]
    apex, base = seg, seg + 1
    f = []
    for s in range(seg):
        f.append((s, (s + 1) % seg, apex))
        f.append((base, (s + 1) % seg, s))
    return np.array(v), np.array(f)


def _prism(seg=5):
    """Unit open prism: radius 1, z 0..1, no caps (a trunk's ends are inside ground and crown)."""
    v = []
    for s in range(seg):
        a = s / seg * 2 * math.pi
        v += [(math.cos(a), math.sin(a), 0.0), (math.cos(a), math.sin(a), 1.0)]
    f = []
    for s in range(seg):
        a0, a1 = 2 * s, 2 * ((s + 1) % seg)
        f += [(a0, a1, a1 + 1), (a0, a1 + 1, a0 + 1)]
    return np.array(v), np.array(f)


def _stack(parts):
    """[(V, F), ...] -> one (V, F)."""
    V, F, base = [], [], 0
    for v, f in parts:
        V.append(v); F.append(f + base); base += len(v)
    return (np.concatenate(V), np.concatenate(F)) if V else (np.zeros((0, 3)), np.zeros((0, 3), int))


def tree_meshes(trees, to_enu, extent, ground=None, f_hz=3.5e9, with_trunks=True):
    """Crowns grouped by slab thickness, and trunks.

    trees    rows of trees.json [lon, lat, h, crown_r, kind, source, species]
    to_enu   (lon, lat) -> (x, y)
    extent   (x0, y0, x1, y1): trees outside are skipped
    ground   callable (x array, y array) -> ground z, or None for z = 0
    Returns (groups, materials, stats) where groups is {material_id: (V, F)} and materials is
    {material_id: {"type": "radio", ...} | {"type": "itu", "itu": "wood"}}."""
    import trimesh  # noqa: F401  (trimesh is what writes the PLYs; fail early if absent)
    gamma, a, b = gamma_db_per_m(f_hz)
    sigma = conductivity_for(gamma, f_hz)
    x0, y0, x1, y1 = extent
    E_v, E_f = _ellipsoid()
    C_v, C_f = _cone()
    P_v, P_f = _prism()
    rows = []
    for t in trees:
        x, y = to_enu(t[0], t[1])
        if x0 <= x <= x1 and y0 <= y <= y1:
            rows.append((x, y, float(t[2]), float(t[3]), t[4]))
    if not rows:
        return {}, {}, {"trees": 0}
    xs = np.array([r[0] for r in rows]); ys = np.array([r[1] for r in rows])
    gz = ground(xs, ys) if ground is not None else np.zeros(len(rows))
    crowns, trunks = {}, []
    for (x, y, H, R, kind), z0 in zip(rows, gz):
        H = max(1.5, H); R = max(0.4, R)
        conifer = kind in ("C", "L")
        cb = max(0.4, 0.12 * H) if conifer else max(1.2, 0.32 * H)
        if conifer:
            v = C_v * [R, R, H - cb] + [x, y, z0 + cb]
            f = C_f
        else:
            rz = max(0.6, (H - cb) / 2.0)
            v = E_v * [R, R, rz] + [x, y, z0 + cb + rz]
            f = E_f
        key = f"foliage_t{_bin(2.0 * R / 3.0):g}"
        crowns.setdefault(key, []).append((v, f))
        if with_trunks and H >= 3.0:
            tr = max(0.08, min(0.6, 0.03 * H + 0.05))
            top = cb + (0.3 if conifer else 0.25) * (H - cb)
            trunks.append((P_v * [tr, tr, top + 0.5] + [x, y, z0 - 0.5], P_f))
    groups, mats = {}, {}
    for key, parts in crowns.items():
        groups[key] = _stack(parts)
        t = float(key.split("_t")[1])
        mats[key] = {"type": "radio", "relative_permittivity": EPS_R, "conductivity": sigma, "thickness": t}
    if trunks:
        groups["trunks"] = _stack(trunks)
        mats["trunks"] = {"type": "itu", "itu": "wood"}
    stats = {"trees": len(rows), "trunks": len(trunks), "crown_groups": len(crowns),
             "gamma_db_per_m": round(gamma, 4), "fit": {"a": a, "b": b}, "carrier_hz": f_hz,
             "eps_r": EPS_R, "conductivity_s_per_m": sigma,
             "triangles": int(sum(len(g[1]) for g in groups.values()))}
    return groups, mats, stats


if __name__ == "__main__":                      # vegetation.py <freq_hz>: print the calibration
    f = float(sys.argv[1]) if len(sys.argv) > 1 else 3.48942e9
    g, a, b = gamma_db_per_m(f)
    s = conductivity_for(g, f)
    print(f"P.833-10 Table 1 fit: gamma = {a:.5f} * f_MHz^{b:.4f}  ->  {g:.3f} dB/m at {f / 1e9:.4f} GHz")
    print(f"foliage: eps_r {EPS_R}, sigma {s:.4e} S/m, loss tangent {s / (2 * math.pi * f * EPS_R * 8.8541878128e-12):.2e}")
