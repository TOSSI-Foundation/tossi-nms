#!/usr/bin/env python3
# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0
"""lod2b.py - a building's shape from its LiDAR, as clean architecture: every roof face a measured
plane, every edge on the building's own axes, every wall vertical.

    lod2b.py <work_dir> <out_dir> <stem> [--cell 0.4] [--battlements]

<work_dir> holds points.npz, footprint.json, axes.json (sections.py) and mesh.json (lod2.py, for
the base elevation). Writes <out_dir>/<stem>.skm (map), <stem>.ply (ray tracing),
<stem>_preview.png and <stem>.json (fit statistics).

  1. the LiDAR is rotated into the building's axes (u along its long walls), so a grid on those
     axes has its cell edges parallel to the walls and region outlines come out straight
  2. a 0.4 m surface of the highest roof return per cell; cells without a return (glass, dark
     membranes) take the height of the nearest measured roof
  3. region growing splits the roof into planes (within 0.25 m and 12 degrees of each other)
  4. each plane is fitted robustly; a near-level one is made exactly level, a sloped one has its
     fall turned onto the nearer building axis (roofs here fall along an axis, so a gable ridge
     is exactly straight)
  5. each region becomes a prism from the ground to its plane, clipped to the surveyed outline:
     the plane is its roof, its sides are walls whose tops follow the plane - which is what makes
     gable ends
  6. with --battlements, merlons (0.7 m wide, 0.9 m high, 0.6 m apart - read off photographs; the
     LiDAR is too coarse for them) are set on the outer edge of every roof above 20 m
"""
import argparse
import json
import math
import os
import struct
from collections import deque

import numpy as np
from scipy.ndimage import distance_transform_edt, median_filter
from shapely.geometry import Polygon, shape, MultiPolygon, box
from shapely import contains_xy
from shapely.ops import unary_union

ap = argparse.ArgumentParser()
ap.add_argument("work"); ap.add_argument("out"); ap.add_argument("stem")
ap.add_argument("--cell", type=float, default=0.4)
ap.add_argument("--dist", type=float, default=0.25)
ap.add_argument("--angle", type=float, default=12.0)
ap.add_argument("--min-area", type=float, default=4.0)
ap.add_argument("--battlements", action="store_true")
a = ap.parse_args()
os.makedirs(a.out, exist_ok=True)

P = dict(np.load(f"{a.work}/points.npz"))
A = json.load(open(f"{a.work}/axes.json"))
base = json.load(open(f"{a.work}/mesh.json"))["base_navd88_m"]
ANG = math.radians(A["angle_deg"]); CX, CY = A["centre_utm"]; G0 = A["ground_m"]
DZ = G0 - base                                   # heights below are above G0; the mesh is above base
c, s = math.cos(-ANG), math.sin(-ANG)
u = (P["x"] - CX) * c - (P["y"] - CY) * s
v = (P["x"] - CX) * s + (P["y"] - CY) * c
z = P["z"] - G0
FPL = Polygon(A["footprint_local"])
if not FPL.is_valid:
    FPL = FPL.buffer(0)

# ---- 1-2. surface on the building's axes ----------------------------------------------------
R = a.cell
u0, v0, u1, v1 = FPL.bounds
u0 -= R; v0 -= R; u1 += R; v1 += R
W, H = int(math.ceil((u1 - u0) / R)), int(math.ceil((v1 - v0) / R))
cu = u0 + (np.arange(W) + 0.5) * R
cv = v1 - (np.arange(H) + 0.5) * R
CU, CV = np.meshgrid(cu, cv)
inside = contains_xy(FPL, CU.ravel(), CV.ravel()).reshape(H, W)
sel = (P["cls"] == 1) & (P["rn"] == 1)
ci = ((u[sel] - u0) / R).astype(int); ri = ((v1 - v[sel]) / R).astype(int)
ok = (ci >= 0) & (ci < W) & (ri >= 0) & (ri < H)
dsm = np.full((H, W), -np.inf)
np.maximum.at(dsm, (ri[ok], ci[ok]), z[sel][ok])
meas = np.isfinite(dsm) & inside
dsm[~np.isfinite(dsm)] = np.nan
# spikes: lone cells far above their neighbourhood (antennas, a bird, a flag)
med = median_filter(np.nan_to_num(dsm, nan=-1e3), size=5)
spike = meas & (dsm - med > 2.0)
dsm[spike] = np.nan; meas &= ~spike
_, (ir, ic) = distance_transform_edt(~meas, return_indices=True)
Z = dsm[ir, ic]
Z = np.where(meas, Z, median_filter(Z, size=3))
print(f"grid {W}x{H} at {R} m on the building axes; {inside.sum()} cells inside, "
      f"{100 * meas.sum() / inside.sum():.0f}% measured")

# ---- 3. planes by region growing -------------------------------------------------------------
gr, gc = np.gradient(median_filter(Z, size=3), R)          # dz/drow(-v), dz/dcol(+u) in m/m
nrm = np.dstack([-gc, gr, np.ones_like(Z)])                 # (du, dv, 1) normal; row grows with -v
nrm /= np.linalg.norm(nrm, axis=2, keepdims=True)
cosT = math.cos(math.radians(a.angle))
label = np.full((H, W), -1)
order = np.flatnonzero(inside.ravel())
from scipy.ndimage import laplace
order = order[np.argsort(np.abs(laplace(Z)).ravel()[order])]
planes = []


def fit(cells):
    rr = np.array([q[0] for q in cells]); cc = np.array([q[1] for q in cells])
    M = np.c_[CU[rr, cc], CV[rr, cc], np.ones(len(rr))]
    sol, *_ = np.linalg.lstsq(M, Z[rr, cc], rcond=None)
    return sol                                              # z = p*u + q*v + r


tried = np.zeros((H, W), bool)
for seed in order:
    r0, c0 = divmod(int(seed), W)
    if label[r0, c0] >= 0 or tried[r0, c0]:
        continue
    tried[r0, c0] = True
    k = len(planes)
    p_, q_ = -nrm[r0, c0, 0] / nrm[r0, c0, 2], -nrm[r0, c0, 1] / nrm[r0, c0, 2]
    r_ = Z[r0, c0] - p_ * CU[r0, c0] - q_ * CV[r0, c0]
    reg = [(r0, c0)]; label[r0, c0] = k
    dq = deque(reg); since = 0
    while dq:
        rr, cc = dq.popleft()
        for dr, dc in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            rn, cn = rr + dr, cc + dc
            if rn < 0 or rn >= H or cn < 0 or cn >= W or not inside[rn, cn] or label[rn, cn] >= 0:
                continue
            if abs(Z[rn, cn] - (p_ * CU[rn, cn] + q_ * CV[rn, cn] + r_)) > a.dist:
                continue
            pn = np.array([-p_, -q_, 1.0]); pn /= np.linalg.norm(pn)
            if float(nrm[rn, cn] @ pn) < cosT:
                continue
            label[rn, cn] = k; reg.append((rn, cn)); dq.append((rn, cn)); since += 1
            if since >= 30:
                p_, q_, r_ = fit(reg); since = 0
    if len(reg) * R * R < a.min_area:
        for (rr, cc) in reg:
            label[rr, cc] = -1
        continue
    planes.append(fit(reg))
print(f"{len(planes)} planes cover {100 * (label >= 0)[inside].mean():.0f}% of the roof")

# unassigned cells join the touching plane that predicts them best
for _ in range(60):
    un = inside & (label < 0)
    if not un.any():
        break
    for rr, cc in zip(*np.nonzero(un)):
        best, be = -1, 1e9
        for dr, dc in ((1, 0), (-1, 0), (0, 1), (0, -1), (1, 1), (-1, -1), (1, -1), (-1, 1)):
            rn, cn = rr + dr, cc + dc
            if 0 <= rn < H and 0 <= cn < W and label[rn, cn] >= 0:
                p_, q_, r_ = planes[label[rn, cn]]
                e = abs(Z[rr, cc] - (p_ * CU[rr, cc] + q_ * CV[rr, cc] + r_))
                if e < be:
                    best, be = label[rn, cn], e
        if best >= 0:
            label[rr, cc] = best

# ---- 4. robust refit, level or axis-aligned slope ----------------------------------------
final = {}
for k in range(len(planes)):
    m = (label == k) & meas
    if m.sum() < 6:
        m = label == k
    if not m.any():
        continue
    U_, V_, Z_ = CU[m], CV[m], Z[m]
    M = np.c_[U_, V_, np.ones(len(U_))]
    sol, *_ = np.linalg.lstsq(M, Z_, rcond=None)
    for _ in range(3):                                      # trim the worst 15 %
        res = np.abs(M @ sol - Z_)
        keep = res <= np.percentile(res, 85) + 1e-6
        sol, *_ = np.linalg.lstsq(M[keep], Z_[keep], rcond=None)
    p_, q_, r_ = sol
    slope = math.degrees(math.atan(math.hypot(p_, q_)))
    if slope < 6.0:
        lvl = float(np.median(Z_))
        final[k] = ("flat", 0.0, 0.0, lvl)
    else:
        # fall along the nearer axis only, refitted with that constraint
        if abs(p_) >= abs(q_):
            M2 = np.c_[U_, np.ones(len(U_))]
            (p2, r2), *_ = np.linalg.lstsq(M2, Z_, rcond=None)
            final[k] = ("slope", p2, 0.0, r2)
        else:
            M2 = np.c_[V_, np.ones(len(V_))]
            (q2, r2), *_ = np.linalg.lstsq(M2, Z_, rcond=None)
            final[k] = ("slope", 0.0, q2, r2)

# fit statistics against every measured cell
Zm = np.full((H, W), np.nan)
for k, (kind, p_, q_, r_) in final.items():
    m = label == k
    Zm[m] = p_ * CU[m] + q_ * CV[m] + r_
e = (Zm - Z)[meas & np.isfinite(Zm)]
stats = {"planes": len(final), "flat": sum(1 for f in final.values() if f[0] == "flat"),
         "sloped": sum(1 for f in final.values() if f[0] == "slope"),
         "rms_m": round(float(np.sqrt(np.mean(e ** 2))), 3),
         "median_abs_m": round(float(np.median(np.abs(e))), 3),
         "p95_abs_m": round(float(np.percentile(np.abs(e), 95)), 3)}
print("fit:", stats)

# ---- 5. prisms ---------------------------------------------------------------------------
from rasterio.features import shapes
from rasterio.transform import from_origin
tf = from_origin(u0, v1, R, R)
V3, NN, COL = [], [], []
STONE, SLATE, FLAT = (186, 184, 178), (64, 68, 76), (150, 152, 156)


def emit(tri3, n, col):
    for p in tri3:
        V3.append(p); NN.append(n); COL.append(col)


def to_xy(uu, vv):
    cA, sA = math.cos(ANG), math.sin(ANG)
    return uu * cA - vv * sA, uu * sA + vv * cA


def zfun(k):
    kind, p_, q_, r_ = final[k]
    return lambda uu, vv: p_ * uu + q_ * vv + r_


def top_and_walls(poly, zf, roofcol, z_floor=0.0):
    import mapbox_earcut as earcut
    for pg in getattr(poly, "geoms", [poly]):
        if pg.area < 0.3:
            continue
        rings = [np.array(pg.exterior.coords)[:-1]] + [np.array(h.coords)[:-1] for h in pg.interiors]
        verts = np.concatenate(rings)
        ends = np.cumsum([len(r) for r in rings]).astype(np.uint32)
        tris = earcut.triangulate_float64(verts, ends).reshape(-1, 3)
        pts = [(x, y, zf(x, y)) for x, y in verts]
        nup = np.cross(np.subtract(pts[1], pts[0]), np.subtract(pts[2], pts[0])) if len(pts) > 2 else (0, 0, 1)
        for t in tris:
            p3 = [pts[i] for i in t]
            n = np.cross(np.subtract(p3[1], p3[0]), np.subtract(p3[2], p3[0]))
            if n[2] < 0:
                p3 = p3[::-1]; n = -n
            emit(p3, tuple(n / (np.linalg.norm(n) + 1e-12)), roofcol)
        for ring, hole in zip(rings, [False] + [True] * (len(rings) - 1)):
            ccw = Polygon(ring).exterior.is_ccw
            for i in range(len(ring)):
                (ua, va), (ub, vb) = ring[i], ring[(i + 1) % len(ring)]
                L = math.hypot(ub - ua, vb - va)
                if L < 1e-3:
                    continue
                nu, nv = (vb - va) / L, -(ub - ua) / L           # right of a->b
                if (ccw and hole) or (not ccw and not hole):
                    nu, nv = -nu, -nv
                za, zb = zf(ua, va), zf(ub, vb)
                q = [(ua, va, z_floor), (ub, vb, z_floor), (ub, vb, zb), (ua, va, za)]
                emit([q[0], q[1], q[2]], (nu, nv, 0.0), STONE)
                emit([q[0], q[2], q[3]], (nu, nv, 0.0), STONE)


roofs = {}
for geom, val in shapes(label.astype(np.int32), mask=(label >= 0) & inside, transform=tf):
    k = int(val)
    if k not in final:
        continue
    roofs.setdefault(k, []).append(shape(geom))
tall_edges = []
for k, gs in roofs.items():
    poly = unary_union(gs).simplify(R * 0.6, preserve_topology=True).intersection(FPL)
    if poly.is_empty:
        continue
    kind = final[k][0]
    top_and_walls(poly, zfun(k), SLATE if kind == "slope" else FLAT)
    if a.battlements and kind == "flat" and final[k][3] > 20.0:
        tall_edges.append((poly, final[k][3]))

# ---- 6. battlements on the tall flat roofs (towers, turrets) ------------------------------
n_merlons = 0
if tall_edges:
    others = unary_union([p for p, _ in tall_edges])
    for poly, ztop in tall_edges:
        for pg in getattr(poly, "geoms", [poly]):
            ring = list(pg.exterior.coords)
            ccw = pg.exterior.is_ccw
            for (ua, va), (ub, vb) in zip(ring[:-1], ring[1:]):
                L = math.hypot(ub - ua, vb - va)
                if L < 1.2:
                    continue
                du, dv = (ub - ua) / L, (vb - va) / L
                iu, iv = (-dv, du) if ccw else (dv, -du)           # inward
                nmer = max(1, int((L + 0.6) // 1.3))
                step = L / nmer
                for j in range(nmer):
                    s0 = j * step + (step - 0.7) / 2
                    p0 = (ua + du * s0, va + dv * s0); p1 = (p0[0] + du * 0.7, p0[1] + dv * 0.7)
                    p2 = (p1[0] + iu * 0.35, p1[1] + iv * 0.35); p3 = (p0[0] + iu * 0.35, p0[1] + iv * 0.35)
                    sq = Polygon([p0, p1, p2, p3])
                    top_and_walls(sq, (lambda zt: (lambda x, y: zt + 0.9))(ztop), STONE, z_floor=ztop)
                    n_merlons += 1
stats["merlons"] = n_merlons

# ---- write -------------------------------------------------------------------------------
Vb = np.array(V3, np.float64)
xy = np.array([to_xy(p[0], p[1]) for p in Vb])
Vl = np.c_[xy, Vb[:, 2] + DZ]                                   # metres from anchor, z above base
Nl = np.array(NN, np.float64)
nxy = np.array([to_xy(n[0], n[1]) for n in Nl])
Nl = np.c_[nxy, Nl[:, 2]]
Nl /= np.linalg.norm(Nl, axis=1, keepdims=True) + 1e-12
arr = np.zeros(len(Vl), dtype=[("p", "<f4", 3), ("uv", "<f4", 2), ("n", "i1", 4), ("c", "u1", 4)])
arr["p"] = Vl
arr["n"][:, :3] = np.round(Nl * 127).astype(np.int8)
arr["n"][:, 3] = 0                                              # flag 0: plain vertex colour
arr["c"][:, :3] = np.array(COL, np.uint8); arr["c"][:, 3] = 255
head = json.dumps({"format": "skm2", "stride": 28, "groups": [{"tex": None, "start": 0, "count": len(Vl)}]}).encode()
with open(f"{a.out}/{a.stem}.skm", "wb") as fh:
    fh.write(b"SKM2"); fh.write(struct.pack("<I", len(head))); fh.write(head); fh.write(arr.tobytes())
import trimesh
m = trimesh.Trimesh(vertices=Vl, faces=np.arange(len(Vl)).reshape(-1, 3), process=True)
m.export(f"{a.out}/{a.stem}.ply")
stats.update({"triangles": int(len(Vl) // 3), "height_max_m": round(float(Vl[:, 2].max()), 2),
              "cell_m": R, "source": "USGS 3DEP LiDAR 2017-18, roof planes fitted on the building's axes"})
json.dump(stats, open(f"{a.out}/{a.stem}.json", "w"), indent=1)
print(json.dumps(stats))

# ---- preview ------------------------------------------------------------------------------
import sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt


def render(Vt, Ft, colors, az_deg, el_deg, size=760):
    az, el = math.radians(az_deg), math.radians(el_deg)
    d = np.array([math.cos(el) * math.sin(az), math.cos(el) * math.cos(az), -math.sin(el)])
    uu = np.cross(d, [0, 0, 1.0]); uu /= np.linalg.norm(uu); vv = np.cross(uu, d)
    P2 = np.c_[Vt @ uu, Vt @ vv]; depth = Vt @ d
    lo, hi = P2.min(0), P2.max(0); sc = (size - 20) / (hi - lo).max(); px = (P2 - lo) * sc + 10
    img = np.ones((size, size, 3)); zb = np.full((size, size), np.inf)
    fn = np.cross(Vt[Ft[:, 1]] - Vt[Ft[:, 0]], Vt[Ft[:, 2]] - Vt[Ft[:, 0]])
    fn /= np.linalg.norm(fn, axis=1, keepdims=True) + 1e-12
    fn *= np.where((fn @ d) > 0, -1, 1)[:, None]
    Lg = np.array([-0.45, -0.35, 0.82]); Lg /= np.linalg.norm(Lg)
    sh = 0.45 + 0.55 * np.clip(fn @ Lg, 0, 1)
    for t in range(len(Ft)):
        a2, b2, c2 = px[Ft[t]]
        x0_, x1_ = int(max(0, min(a2[0], b2[0], c2[0]))), int(min(size - 1, max(a2[0], b2[0], c2[0])) + 1)
        y0_, y1_ = int(max(0, min(a2[1], b2[1], c2[1]))), int(min(size - 1, max(a2[1], b2[1], c2[1])) + 1)
        if x1_ <= x0_ or y1_ <= y0_:
            continue
        X, Y = np.meshgrid(np.arange(x0_, x1_) + 0.5, np.arange(y0_, y1_) + 0.5)
        den = (b2[1] - c2[1]) * (a2[0] - c2[0]) + (c2[0] - b2[0]) * (a2[1] - c2[1])
        if abs(den) < 1e-9:
            continue
        w0 = ((b2[1] - c2[1]) * (X - c2[0]) + (c2[0] - b2[0]) * (Y - c2[1])) / den
        w1 = ((c2[1] - a2[1]) * (X - c2[0]) + (a2[0] - c2[0]) * (Y - c2[1])) / den
        w2 = 1 - w0 - w1
        inn = (w0 >= -1e-6) & (w1 >= -1e-6) & (w2 >= -1e-6)
        if not inn.any():
            continue
        dz_ = w0 * depth[Ft[t, 0]] + w1 * depth[Ft[t, 1]] + w2 * depth[Ft[t, 2]]
        yy, xx = (Y[inn] - 0.5).astype(int), (X[inn] - 0.5).astype(int)
        cl = dz_[inn] < zb[yy, xx]
        yy, xx = yy[cl], xx[cl]
        zb[yy, xx] = dz_[inn][cl]
        img[yy, xx] = colors[t] / 255.0 * sh[t]
    return img[::-1]


F = np.arange(len(Vl)).reshape(-1, 3)
cols = np.array(COL, float)[0::3]
front_bearing = (90 - A["angle_deg"] + 180) % 360               # the camera looking at the -u face
fig, axs = plt.subplots(1, 3, figsize=(24, 8))
axs[0].imshow(render(Vl, F, cols, front_bearing, 12)); axs[0].set_title("front (from the Drillfield), low")
axs[1].imshow(render(Vl, F, cols, front_bearing - 40, 32)); axs[1].set_title("oblique from the south")
im = axs[2].imshow(Zm - Z, cmap="coolwarm", vmin=-0.6, vmax=0.6, extent=[u0, u1, v1 - H * R, v1])
axs[2].set_title(f"model roof - LiDAR (RMS {stats['rms_m']} m)"); plt.colorbar(im, ax=axs[2])
for ax_ in axs[:2]:
    ax_.set_axis_off()
plt.tight_layout(); plt.savefig(f"{a.out}/{a.stem}_preview.png", dpi=70)
