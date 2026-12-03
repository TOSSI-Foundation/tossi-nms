# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0

"""bldg_seg.py <work_dir> [step_m] [min_area_m2] [median_cells] - split a building's roof into regions of one height, in its axes.

0.5 m grid on the building axes of the highest single/first roof return; empty cells take the
nearest measured cell; a 5x5 median removes rooftop equipment and edge noise. Neighbouring cells
belong to one region when they differ by < STEP. Each region is then fitted with a robust plane
(raw points), and reported with its axis-aligned extent so the model can be written from it.
"""
import json, math
import numpy as np
import shapely
from shapely.geometry import shape, box
from shapely.affinity import translate, rotate
from scipy import ndimage as ndi
import matplotlib; matplotlib.use("Agg")
import matplotlib.pyplot as plt

import sys
W = sys.argv[1]
STEP = float(sys.argv[2]) if len(sys.argv) > 2 else 0.6
MIN_AREA = float(sys.argv[3]) if len(sys.argv) > 3 else 6.0
FILT = int(sys.argv[4]) if len(sys.argv) > 4 else 5      # median filter (cells): 5 smooths 2.5 m; 3 keeps narrow features
CELL = 0.5
P = dict(np.load(f"{W}/points.npz")); A = json.load(open(f"{W}/axes.json")); F = json.load(open(f"{W}/footprint.json"))
ang = math.radians(A["angle_deg"]); cx, cy = A["centre_utm"]; G0 = A["ground_m"]
c, s = math.cos(-ang), math.sin(-ang)
u = (P["x"] - cx) * c - (P["y"] - cy) * s; v = (P["x"] - cx) * s + (P["y"] - cy) * c; z = P["z"] - G0
fpl = rotate(translate(shape(F["footprint"]), -cx, -cy), -A["angle_deg"], origin=(0, 0))
U0, V0 = math.floor(fpl.bounds[0]) - 1, math.floor(fpl.bounds[1]) - 1
nu, nv = int((fpl.bounds[2] - U0) / CELL) + 3, int((fpl.bounds[3] - V0) / CELL) + 3
roof = (P["cls"] == 1) & (P["rn"] == 1) & shapely.contains_xy(fpl.buffer(0.3), u, v)
iu = ((u - U0) / CELL).astype(int); iv = ((v - V0) / CELL).astype(int)
G = np.full((nv, nu), np.nan)
o = np.argsort(z[roof]); G[iv[roof][o], iu[roof][o]] = z[roof][o]
cu = U0 + (np.arange(nu) + 0.5) * CELL; cv = V0 + (np.arange(nv) + 0.5) * CELL
CU, CV = np.meshgrid(cu, cv)
IN = shapely.contains_xy(fpl, CU, CV)
meas = np.isfinite(G)
_, (ri, rj) = ndi.distance_transform_edt(~meas, return_indices=True)
Gf = G[ri, rj]
Gm = ndi.median_filter(Gf, size=FILT)
Gm[~IN] = np.nan
# region growing by flood fill with a height tolerance between neighbours
lab = np.zeros(Gm.shape, int); n = 0
for j0, i0 in zip(*np.nonzero(IN)):
    if lab[j0, i0]: continue
    n += 1; stack = [(j0, i0)]; lab[j0, i0] = n; ref = Gm[j0, i0]
    while stack:
        j, i = stack.pop()
        for dj, di in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            jj, ii = j + dj, i + di
            if 0 <= jj < nv and 0 <= ii < nu and IN[jj, ii] and not lab[jj, ii] and abs(Gm[jj, ii] - Gm[j, i]) < STEP * 0.5 and abs(Gm[jj, ii] - ref) < 1.5:
                lab[jj, ii] = n; stack.append((jj, ii))
# merge tiny regions into the neighbour they touch most
area = np.bincount(lab.ravel()) * CELL ** 2
for r in np.argsort(area):
    if r == 0 or area[r] >= MIN_AREA or area[r] == 0: continue
    m = lab == r
    ring = ndi.binary_dilation(m) & ~m & (lab > 0)
    if ring.any():
        tgt = np.bincount(lab[ring]).argmax(); lab[m] = tgt; area[tgt] += area[r]; area[r] = 0
regs = [r for r in np.unique(lab) if r]
rows = []
for r in regs:
    m = lab == r
    a = m.sum() * CELL ** 2
    us, vs = CU[m], CV[m]
    pm = roof & (lab[np.clip(iv, 0, nv - 1), np.clip(iu, 0, nu - 1)] == r)
    zz = z[pm]; med = float(np.median(zz)) if len(zz) else float(np.nanmedian(Gm[m]))
    # robust plane z = a u + b v + c on raw points within 0.5 m of the median
    sl = (0.0, 0.0)
    k = pm.copy(); k[pm] = np.abs(zz - med) < 1.0
    if k.sum() > 30:
        X = np.c_[u[k], v[k], np.ones(k.sum())]
        coef, *_ = np.linalg.lstsq(X, z[k], rcond=None)
        for _ in range(3):
            res = z[k] - X @ coef; kk = np.abs(res) < 0.25
            coef, *_ = np.linalg.lstsq(X[kk], z[k][kk], rcond=None)
        sl = (coef[0], coef[1])
    rows.append((r, a, us.min() - CELL / 2, us.max() + CELL / 2, vs.min() - CELL / 2, vs.max() + CELL / 2, med, len(zz), sl))
rows.sort(key=lambda t: -t[1])
print(f"{len(rows)} regions (STEP {STEP}, min {MIN_AREA} m2); heights above G0 {G0}")
print(" id    area    u0     u1     v0     v1    median  npts  slope_u  slope_v  fill")
for r, a, a0, a1, b0, b1, med, npt, sl in rows:
    fill = a / ((a1 - a0) * (b1 - b0))
    print(f"{r:4d} {a:7.1f} {a0:6.1f} {a1:6.1f} {b0:6.1f} {b1:6.1f} {med:7.2f} {npt:5d} {sl[0]:+.3f}  {sl[1]:+.3f}  {fill:.2f}")
np.savez_compressed(f"{W}/seg.npz", lab=lab, Gm=Gm, U0=U0, V0=V0, CELL=CELL)
fig, ax = plt.subplots(1, 2, figsize=(30, 14))
ax[0].imshow(Gm, origin="lower", extent=[U0, U0 + nu * CELL, V0, V0 + nv * CELL], cmap="nipy_spectral", vmin=-3, vmax=20, interpolation="nearest")
rng = np.random.default_rng(1); col = rng.random((lab.max() + 1, 3)); col[0] = 1
ax[1].imshow(col[lab], origin="lower", extent=[U0, U0 + nu * CELL, V0, V0 + nv * CELL], interpolation="nearest")
for r, a, a0, a1, b0, b1, med, *_ in rows:
    m = lab == r; ax[1].text(CU[m].mean(), CV[m].mean(), f"{r}\n{med:.1f}", fontsize=8, ha="center", va="center")
for a_ in ax:
    a_.plot(*fpl.exterior.xy, "k-", lw=1); a_.set_xticks(np.arange(-64, 54, 4)); a_.set_yticks(np.arange(-50, 54, 4)); a_.grid(alpha=0.3); a_.tick_params(labelsize=7)
plt.tight_layout(); plt.savefig(f"{W}/seg.png", dpi=55)
