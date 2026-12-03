#!/usr/bin/env python3
# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0
"""burruss_v4.py - Burruss Hall: v3's measured massing (repo burruss_v3.py, unchanged) with a finished
facade after the user's photographs.

Every outer wall face of v3 is found from its triangles (vertical, grouped by plane) and rebuilt as a
stone skin on the same plane with real openings (gablekit.Wall): three-light windows with limestone
mullions and sills in the measured storeys (segmental-headed lights in the ground storey), attic
lights in the pavilion gables. The tower front (photographs): over the porch a limestone frame with a
moulded four-centred arch over wooden doors and a traceried fanlight, a lettered band, lanterns; above
it the great traceried window, a three-light window and a carved panel; three blind lancets on each
turret; a broad flight of steps with stone cheek walls down to the measured ground in front.

    burruss_v4.py <out_dir>
"""
import math
import os
import sys

import numpy as np
from shapely.geometry import Polygon, box, Point
from shapely.ops import unary_union

sys.path.insert(0, "/home/master/realsite/lod2")
import gablekit as K

SRC = "/home/master/madhav/sionna_platform/skyline/sionna-map/scene_builder/realsite/lod2/burruss_v3.py"
code = open(SRC, encoding="utf-8").read()
cut = code.index("# ====")
cut = code.rfind("\n", 0, code.index("write ===")) + 1
NS = {"__name__": "burruss_v4", "__file__": SRC}
sys.argv = [SRC, sys.argv[1]]
exec(compile(code[:cut], SRC, "exec"), NS)
T = NS["T"]
LIME, STONE = NS["LIME"], NS["STONE"]
GLASS_C, WHITE = (40, 47, 56), (226, 226, 222)


class MM:
    zclip = -1e9
    tri = staticmethod(NS["tri"]); quad = staticmethod(NS["quad"])

    def prism(self, poly, top, z0, roof=LIME, wall=STONE):
        NS["prism_poly"](poly, top, roof=roof, wall=wall, z0=z0)


m = MM()
K.M, K.ZB = None, 0.0

# ---------------------------------------------------------------- find the outer walls ---
tris = np.array([[p for p in t[:3]] for t in T], float)
nrm = np.cross(tris[:, 1] - tris[:, 0], tris[:, 2] - tris[:, 0])
area = np.linalg.norm(nrm, axis=1) / 2
nrm = nrm / (np.linalg.norm(nrm, axis=1, keepdims=True) + 1e-12)
top_mask = nrm[:, 2] > 0.5
PLAN = unary_union([Polygon(t[:, :2]).buffer(0.002) for t in tris[top_mask] if Polygon(t[:, :2]).area > 1e-6]).buffer(-0.001)
vert = (np.abs(nrm[:, 2]) < 0.02) & (area > 1e-5)
import trimesh
_tops = tris[top_mask]
_tm = trimesh.Trimesh(vertices=_tops.reshape(-1, 3), faces=np.arange(len(_tops) * 3).reshape(-1, 3), process=False)
_ray = trimesh.ray.ray_triangle.RayMeshIntersector(_tm)
_vi = np.flatnonzero(vert)
_n2 = nrm[_vi, :2] / np.linalg.norm(nrm[_vi, :2], axis=1, keepdims=True)
_mid = tris[_vi].mean(1)
_probe = np.c_[_mid[:, :2] + _n2 * 0.15, np.full(len(_vi), 80.0)]
_loc, _ir, _ = _ray.intersects_location(_probe, np.tile([0, 0, -1.0], (len(_vi), 1)), multiple_hits=False)
_roof = np.full(len(_vi), -99.0); _roof[_ir] = _loc[:, 2]
EXPOSED = set(_vi[_roof < _mid[:, 2] + 0.05].tolist())        # nothing stands in front of it at its height
groups = {}; ALLG = {}
for i in np.flatnonzero(vert):
    _n = nrm[i, :2] / np.linalg.norm(nrm[i, :2]); _m = tris[i].mean(0)
    ALLG.setdefault((round(math.degrees(math.atan2(_n[1], _n[0])) / 0.5) * 0.5, round(float(_m[:2] @ _n) / 0.02) * 0.02), []).append(i)
    if i not in EXPOSED:
        continue
    n2 = nrm[i, :2] / np.linalg.norm(nrm[i, :2])
    mid = tris[i].mean(0)
    if not PLAN.contains(Point(mid[0] - n2[0] * 0.12, mid[1] - n2[1] * 0.12)):
        continue                                                   # not the face of a solid
    ang = round(math.degrees(math.atan2(n2[1], n2[0])) / 0.5) * 0.5
    d = round(float(mid[:2] @ n2) / 0.02) * 0.02
    groups.setdefault((ang, d), []).append(i)

WALLS = []
for (ang, d), idx in groups.items():
    n = np.array([math.cos(math.radians(ang)), math.sin(math.radians(ang))]); t = np.array([-n[1], n[0]])
    polys = []
    for i in idx:
        q = [(float(p[:2] @ t), float(p[2])) for p in tris[i]]
        pg = Polygon(q)
        if pg.area > 1e-6:
            polys.append(pg.buffer(0.003, join_style="mitre"))
    U = unary_union(polys).buffer(-0.003, join_style="mitre").simplify(0.01)
    for pg in getattr(U, "geoms", [U]):
        if pg.geom_type != "Polygon" or pg.area < 2.0:
            continue
        w = K.Wall(tuple(n * d), tuple(t), tuple(n), [tuple(p) for p in list(pg.exterior.coords)[:-1]])
        w.idx = [i for i in idx if pg.buffer(0.01).contains(Polygon([(float(p[:2] @ t), float(p[2])) for p in tris[i]]))]
        w.s0, w.z0, w.s1, w.z1 = pg.bounds
        w.dist = d
        w.key = (ang, d); w.pg = pg; w.tt = t
        WALLS.append(w)

# ---------------------------------------------------------------- dressing ---
ROWS = [(0.9, 2.3, 0.35), (3.6, 6.0, 0.0), (7.2, 9.6, 0.0), (10.4, 11.9, 0.0)]


def win(w, c, width, z0, z1, lights=3, head=0.0):
    if not w.opening(c - width / 2, c + width / 2, z0, z1, head=head, depth=0.25):
        return False

    def det(mm, ww):
        for k in range(1, lights):
            ww.bar(mm, c - width / 2 + width * k / lights, z0, z1 + head * 0.7, w=0.1, col=WHITE)
        if z1 - z0 > 2.0:
            n3 = (float(ww.n[0]), float(ww.n[1]), 0.0)
            zt = z0 + (z1 - z0) * 0.7
            mm.quad(ww.P(c - width / 2, zt - 0.05, 0.17), ww.P(c + width / 2, zt - 0.05, 0.17),
                    ww.P(c + width / 2, zt + 0.05, 0.17), ww.P(c - width / 2, zt + 0.05, 0.17), WHITE, out=n3)
        ww.block(mm, c - width / 2 - 0.2, c + width / 2 + 0.2, z0 - 0.2, z0, 0.10)                  # sill
        ww.block(mm, c - width / 2 - 0.2, c - width / 2, z0, z1 + head, 0.06)                       # limestone jambs
        ww.block(mm, c + width / 2, c + width / 2 + 0.2, z0, z1 + head, 0.06)
        ww.block(mm, c - width / 2 - 0.2, c + width / 2 + 0.2, z1 + head, z1 + head + 0.22, 0.08)    # head / label
    w.extras.append(det)
    return True


def is_tower(w):
    u_mid = (w.a + w.t * ((w.s0 + w.s1) / 2))[0]
    v_mid = (w.a + w.t * ((w.s0 + w.s1) / 2))[1]
    return u_mid < -41.0 and abs(v_mid + 0.35) < 6.7


def frontish(w):
    return w.n[0] < -0.99


TOWER_F = next((w for w in WALLS if frontish(w) and abs(w.dist - 52.5) < 0.2), None)
PORCH_F = next((w for w in WALLS if frontish(w) and abs(w.dist - 53.4) < 0.2), None)
dressed = []
for w in WALLS:
    if w is TOWER_F or w is PORCH_F:
        continue
    L = w.s1 - w.s0
    if L < 2.5:
        continue
    k = max(1, int((L - 0.8) // 3.6))
    any_ = False
    for i in range(k):
        c = w.s0 + L * (i + 0.5) / k
        pc_ = w.a + w.t * c
        if pc_[0] < -41.0 and abs(pc_[1] + 0.35) < 6.9:                     # the tower and its turrets
            continue
        for z0, z1, hd in ROWS:
            any_ |= win(w, c, 2.0 if L / k > 3.0 else L / k - 1.0, z0, z1, head=hd)
        if w.z1 > 15.5:                                                      # gable attic light
            any_ |= win(w, c, 1.1, 13.4, 15.0, lights=2, head=0.3)
    if any_:
        dressed.append(w)

# ---- the entrance and the tower front ----
P_ = dict(np.load(NS["WORK"] + "/points.npz"))
c_, s_ = math.cos(-NS["ANG"]), math.sin(-NS["ANG"]); cx, cy = NS["A"]["centre_utm"]
pu = (P_["x"] - cx) * c_ - (P_["y"] - cy) * s_; pv = (P_["x"] - cx) * s_ + (P_["y"] - cy) * c_
# ground in front of the steps: the site DEM (LiDAR bare earth) 10 m out from the porch, against the
# measured ground at the building (630.12)
_D = np.load("/home/master/madhav/sionna_platform/skyline/backend/work/_sites/virginia-tech/dem.npz")
from pyproj import Transformer
_inv = Transformer.from_crs(32617, 4326, always_xy=True)
_ang = NS["ANG"]; _vals = []
for uu in (-62.0, -63.0, -64.0):
    for vv in (-2.0, -0.4, 1.2):
        x = cx + uu * math.cos(_ang) - vv * math.sin(_ang); y = cy + uu * math.sin(_ang) + vv * math.cos(_ang)
        lo, la = _inv.transform(x, y)
        i_ = np.searchsorted(_D["lons"], lo) - 1; j_ = np.searchsorted(_D["lats"], la) - 1
        _vals.append(float(_D["z"][j_, i_]))
GFRONT = float(np.median(_vals)) - NS["A"]["ground_m"]


def slab(w, s0, s1, d0, d1, z0, z1, col=LIME, wall=None):
    a = w.a + w.t * s0; b = w.a + w.t * s1
    m.prism(Polygon([tuple(a + w.n * d0), tuple(b + w.n * d0), tuple(b + w.n * d1), tuple(a + w.n * d1)]), z1, z0,
            roof=col, wall=wall or col)


if PORCH_F is not None:
    w = PORCH_F; c = (w.s0 + w.s1) / 2
    w.opening(c - 1.25, c + 1.25, 0.05, 2.9, head=0.75, depth=0.45, col=(120, 62, 40))
    w.extras.append(lambda mm, ww, c=c: (
        ww.bar(mm, c, 0.05, 2.9, w=0.05, d=0.42, col=(80, 40, 26)),
        [ww.bar(mm, c + dd, 2.35, 3.55, w=0.06, d=0.4, col=WHITE) for dd in (-0.84, -0.42, 0.0, 0.42, 0.84)],
        ww.block(mm, c - 1.25, c + 1.25, 2.3, 2.42, 0.0, col=LIME)))
    dressed.append(w)
if TOWER_F is not None:
    w = TOWER_F; c = -0.35 * 0 + ((w.s0 + w.s1) / 2)
    w.opening(c - 1.9, c + 1.9, 8.6, 11.6, head=1.1, depth=0.3)                  # the great window
    w.opening(c - 1.1, c + 1.1, 14.3, 16.6, depth=0.25)                          # three-light window
    w.opening(c - 0.35, c + 0.35, 18.6, 20.4, depth=0.25)                        # the slit above
    for sg in (-1, 1):                                                          # turret lancets
        for dd in (-1.15, 0.0, 1.15):
            s = c + sg * 4.0 + dd
            w.opening(s - 0.3, s + 0.3, 21.5, 25.6, head=0.35, pointed=True, depth=0.12, col=(200, 192, 174))

    def tower_det(mm, ww, c=c):
        for k in range(1, 6):
            ww.bar(mm, c - 1.9 + 3.8 * k / 6, 8.6, 12.5, w=0.1, col=LIME)
        for zz in (10.0, 11.6):
            n3 = (float(ww.n[0]), float(ww.n[1]), 0.0)
            mm.quad(ww.P(c - 1.9, zz - 0.05, 0.17), ww.P(c + 1.9, zz - 0.05, 0.17), ww.P(c + 1.9, zz + 0.05, 0.17),
                    ww.P(c - 1.9, zz + 0.05, 0.17), LIME, out=n3)
        for k in (1, 2):
            ww.bar(mm, c - 1.1 + 2.2 * k / 3, 14.3, 16.6, w=0.09, col=LIME)
        slab(ww, c - 2.4, c + 2.4, 0.0, 0.25, 7.5, 13.4)                         # limestone frame of the bay
        slab(ww, c - 1.9, c + 1.9, 0.0, 0.3, 12.6, 13.4)                         # carved band over the window
        slab(ww, c - 1.7, c + 1.7, 0.0, 0.12, 17.0, 17.6)
        slab(ww, c - 1.6, c + 1.6, 0.0, 0.15, 21.2, 24.8)                        # carved panel
        for sg in (-1, 1):                                                       # the bay's buttress piers
            slab(ww, c + sg * 2.75 - 0.35, c + sg * 2.75 + 0.35, 0.0, 0.55, 0.0, 13.8, wall=LIME)
            slab(ww, c + sg * 2.75 - 0.25, c + sg * 2.75 + 0.25, 0.0, 0.4, 13.8, 14.8, wall=LIME)
    w.extras.append(tower_det)
    dressed.append(w)
    # porch front details (in front of the porch face) and the steps
    pf = PORCH_F if PORCH_F is not None else w
    pc = (pf.s0 + pf.s1) / 2
    slab(pf, pc - 1.95, pc - 1.25, 0.0, 0.3, 0.0, 4.1)                          # jambs of the arch
    slab(pf, pc + 1.25, pc + 1.95, 0.0, 0.3, 0.0, 4.1)
    slab(pf, pc - 1.95, pc + 1.95, 0.0, 0.3, 3.65, 4.1)
    slab(pf, pc - 2.4, pc + 2.4, 0.0, 0.15, 4.6, 5.3)                           # lettered band
    for sg in (-1, 1):
        slab(pf, pc + sg * 2.9 - 0.15, pc + sg * 2.9 + 0.15, 0.25, 0.6, 2.4, 3.1, col=(40, 38, 36))
    rise_total = max(0.0, -GFRONT)
    n_st = max(2, int(round(rise_total / 0.16)) if rise_total > 0.2 else 2)
    rise = (rise_total if rise_total > 0.2 else 0.3) / n_st
    land, tread, half = 2.2, 0.35, 4.2
    slab(pf, pc - half, pc + half, 0.0, land, -rise_total - 2.0, 0.0, col=(206, 200, 186), wall=STONE)
    for i in range(1, n_st + 1):
        slab(pf, pc - half, pc + half, land + tread * (i - 1), land + tread * i, -rise_total - 2.0, -rise * i + 0.0001,
             col=(206, 200, 186), wall=(206, 200, 186))
    run = land + tread * n_st
    for sg in (-1, 1):                                                          # stone cheek walls
        s = pc + sg * (half + 0.3)
        slab(pf, s - 0.3, s + 0.3, 0.0, run, -rise_total - 2.0, 0.55, col=LIME, wall=STONE)

# replace the dressed walls' original triangles with their skins
drop = set(i for w in dressed for i in w.idx)
for w in dressed:                                    # every coplanar face of v3 under the skin goes too
    for i in ALLG.get(w.key, []):
        q = Polygon([(float(p[:2] @ w.tt), float(p[2])) for p in tris[i]])
        if q.area > 1e-6 and q.intersection(w.pg.buffer(0.02)).area > 0.5 * q.area:
            drop.add(i)
keep = [t for i, t in enumerate(T) if i not in drop]
T.clear(); T.extend(keep)
BANDS = [(0.0, 0.75, 0.08, (172, 170, 164)), (3.1, 3.32, 0.07, LIME), (6.5, 6.72, 0.07, LIME), (9.9, 10.12, 0.07, LIME)]
for w in dressed:
    w.build(m)
    if w is TOWER_F or w is PORCH_F:
        continue
    zmin_top = min(z for s, z in w.ring if w.s0 + 0.01 < s < w.s1 - 0.01) if any(w.s0 + 0.01 < s < w.s1 - 0.01 for s, z in w.ring) else w.z1
    for z0, z1, d, col in BANDS:                                         # plinth and limestone string courses
        if z1 < min(w.z1, 12.6) - 0.3:
            for s0, s1 in [(w.s0, w.s1)]:
                w.block(m, s0, s1, z0, z1, d, col=col)
print(f"walls found {len(WALLS)}, dressed {len(dressed)}, openings {sum(len(w.holes) for w in dressed)}, "
      f"tower {TOWER_F is not None}, porch {PORCH_F is not None}, ground in front {GFRONT:.2f}")
exec(compile(code[cut:], SRC, "exec"), NS)
