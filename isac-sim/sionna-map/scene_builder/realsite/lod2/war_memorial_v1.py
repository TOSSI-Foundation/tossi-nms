#!/usr/bin/env python3
# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0
"""war_memorial_v1.py - War Memorial Chapel and Memorial Court (the Pylons), modelled from measurements.

Every dimension was read off the 2017 USGS LiDAR in the building's own axes (wm_extract.py,
wm_extract2.py, wm_extract3.py, measure.py with spec_wm1.json): u runs across the court (west
side negative), v from the Drillfield (v < 0) back to the chapel's west facade (v = +18).
Heights are metres above 628.51 m NAVD88 (the median ground of the 40 m surroundings).

  Drillfield lawn in front            0.82   (629.33 m: the map's ground level for this model)
  front plaza (paved, curved edge)    1.40   corner walls on curved runs, tops 2.02 / 2.03
  Memorial Court deck                 1.51   low side walls 0.8 m thick, tops 2.32
  8 pylons, 2.65 x 0.81 m             tops 10.88-10.93 (9.4 m above the deck), long side at -2.25 deg
  cenotaph, 2.01 x 1.94 m             top 2.73, centred at the back of the court
  back terrace (one step down)        1.04   side parapets 0.87 m thick, tops 1.64 / 1.67
  back parapet over the chapel facade 1.64   facade face at v = 17.95; ground below it -3.74

Pylon sizes are pooled second moments of their top returns (a uniformly sampled interval of
length L has standard deviation L / sqrt(12)), which removes the sampling shrink of a plain range.
The scan looks down, so faces are vertical prisms: nothing in it shows a batter or the sculpture.
Below the deck the chapel is drawn as one solid down past the lowest ground (-4.2).

    war_memorial_v1.py <out_dir>    -> wm.skm (map: clipped at the lawn), wm.ply (scene: whole),
                                       wm.json (fit), check.npz
"""
import json
import math
import os
import struct
import sys

import numpy as np
from shapely.geometry import LineString, Polygon
from shapely.ops import unary_union

WORK = os.path.expanduser("~/realsite/lod2/work/war_memorial")
OUT = sys.argv[1]
os.makedirs(OUT, exist_ok=True)
A = json.load(open(f"{WORK}/axes.json"))
ANG = math.radians(A["angle_deg"])
G = A["ground_m"]                       # 628.51: the z = 0 of the numbers below
BASE = 629.33                           # NAVD88 of the mesh's z = 0 (the lawn in front)
ZB = -4.2                               # bottom of the chapel solid, below the lowest ground

STONE = (190, 188, 182)                 # Hokie Stone walls
LIME = (214, 206, 186)                  # Indiana limestone: pylons, cenotaph, copings
PAVE = (178, 174, 166)

T = []                                  # (p0, p1, p2, colour) in building axes (u, v, z)
ZCLIP = [-1e9]                          # prisms start no lower than this (the map's cut)


def tri(a, b, c, col, out=None):
    """out: a vector pointing out of the solid; the winding is set so the face normal agrees"""
    if out is not None:
        n = np.cross(np.subtract(b, a), np.subtract(c, a))
        if float(np.dot(n, out)) < 0:
            b, c = c, b
    T.append((a, b, c, col))


def quad(a, b, c, d, col, out=None):
    tri(a, b, c, col, out); tri(a, c, d, col, out)


def edge_out(pa, pb):
    """outward normal of edge pa->pb of a counter-clockwise ring (its right side)"""
    return (pb[1] - pa[1], -(pb[0] - pa[0]), 0.0)


def prism_poly(poly, h, roof=PAVE, wall=STONE, z0=0.0):
    """a shapely polygon as vertical walls from z0 to h and a flat top"""
    from shapely.geometry.polygon import orient
    import mapbox_earcut as earcut
    z0 = max(z0, ZCLIP[0])
    if h <= z0:
        return
    for pg in getattr(poly, "geoms", [poly]):
        pg = orient(pg, 1.0)
        rings = [list(pg.exterior.coords)[:-1]] + [list(r.coords)[:-1] for r in pg.interiors]
        for ring in rings:
            n = len(ring)
            for k in range(n):
                (ua, va), (ub, vb) = ring[k], ring[(k + 1) % n]
                quad((ua, va, z0), (ub, vb, z0), (ub, vb, h), (ua, va, h), wall, out=edge_out((ua, va), (ub, vb)))
        verts = np.array([q for r in rings for q in r], float)
        ends = np.cumsum([len(r) for r in rings]).astype(np.uint32)
        for i, j, k in earcut.triangulate_float64(verts, ends).reshape(-1, 3):
            tri((*verts[i], h), (*verts[j], h), (*verts[k], h), roof, out=(0, 0, 1))


def rot_rect(cu, cv, length, width, deg):
    """a length (along the rotated u) x width rectangle centred at (cu, cv)"""
    t = math.radians(deg)
    a, b = (math.cos(t), math.sin(t)), (-math.sin(t), math.cos(t))
    return Polygon([(cu + sa * length / 2 * a[0] + sb * width / 2 * b[0], cv + sa * length / 2 * a[1] + sb * width / 2 * b[1])
                    for sa, sb in ((-1, -1), (1, -1), (1, 1), (-1, 1))])


def strip(line_uv, half):
    """a wall of thickness 2*half along a polyline, square ends and mitred corners"""
    return LineString(line_uv).buffer(half, cap_style=2, join_style=2)


# ---------------------------------------------------------------- measured lines ---
ROT = -2.25                                           # pylons, cenotaph, step and facade lines
TAN = math.tan(math.radians(ROT))
uL = lambda v: -11.135 + 0.1725 * v                   # low wall centre lines (top z 2.32)
uR = lambda v: 7.744 - 0.1197 * v
HL, HR = 0.40, 0.385                                  # their half thicknesses (0.80, 0.77)
pL = lambda v: -10.194 + 0.1694 * v                   # back-terrace side parapet centres
pR = lambda v: 7.751 - 0.1684 * v
HP = 0.435                                            # (0.87 thick)
v_step = lambda u: 12.20 + TAN * u                    # deck 1.51 -> back terrace 1.04
v_back = lambda u: 17.95 + TAN * (u + 1.0)            # chapel facade / back parapet outer face
BACK_T = 0.77
VF = -2.6                                             # front of the court deck (meets the plaza)

PYLONS = [(-11.08, -1.95, 10.88), (-10.22, 2.59, 10.92), (-9.38, 7.22, 10.91), (-8.26, 11.61, 10.93),
          (7.64, -2.59, 10.91), (7.06, 2.02, 10.92), (6.44, 6.59, 10.93), (5.95, 11.13, 10.90)]
PYL_L, PYL_W = 2.65, 0.81


def outline_court():
    """the deck (to the low walls' outer faces) and the narrower back terrace (to its parapets' outer faces)"""
    def side_pts(f, h, sgn, v0, v1, n=8):
        return [(f(v) + sgn * h, v) for v in np.linspace(v0, v1, n)]
    # where the step line crosses each wall line (solve v = v_step(u(v)))
    vsl = 12.20 + TAN * uL(12.2); vsr = 12.20 + TAN * uR(12.2)
    deck = Polygon(side_pts(uR, HR, +1, VF, vsr) + side_pts(uL, HL, -1, vsl, VF))
    vtl = v_step(pL(12.2) - HP); vtr = v_step(pR(12.2) + HP)
    vbl = v_back(pL(17.9) - HP); vbr = v_back(pR(17.9) + HP)
    terr = Polygon([(pL(vtl) - HP, vtl), (pR(vtr) + HP, vtr), (pR(vbr) + HP, vbr), (pL(vbl) - HP, vbl)])
    return deck, terr


DECK, TERR = outline_court()
# the deck stops at the step line; the back terrace starts there
DECK = DECK.difference(Polygon([(-30, v_step(-30)), (30, v_step(30)), (30, 40), (-30, 40)]))

# front plaza: its curved front edge (first point above 1.15 m on each line across, from the lawn),
# closed along the corner walls and the drops at its back corners (v -1.9 west, -2.5 east)
FRONT = [(-17.3, -5.0), (-16.0, -5.23), (-14.0, -5.80), (-12.0, -6.99), (-10.0, -7.45), (-8.0, -7.90),
         (-6.0, -8.38), (-4.0, -8.44), (-2.0, -8.76), (0.0, -8.82), (2.0, -8.72), (4.0, -8.20), (6.0, -8.03),
         (8.0, -7.22), (10.0, -6.94), (12.0, -5.77), (14.0, -6.18), (16.0, -5.30)]
PLAZA = Polygon(FRONT + [(15.0, -5.0), (14.0, -4.7), (13.0, -4.4), (12.0, -4.1), (11.85, -3.4), (11.85, -2.5),
                         (uR(-2.5) + HR, -2.5), (uR(-1.0) + HR, -1.0), (uL(-1.0) - HL, -1.0), (uL(-1.9) - HL, -1.9),
                         (-15.3, -1.9), (-15.3, -3.6), (-15.8, -3.75), (-17.5, -3.95)])
# corner walls: centrelines through their top returns (1 m bins), 0.5 m thick
WALL_W = [(-15.55, -1.35), (-15.55, -3.5), (-16.0, -3.75), (-17.5, -3.95), (-18.6, -4.2), (-19.7, -4.6),
          (-20.6, -5.25), (-21.6, -5.9), (-22.3, -6.6), (-22.9, -7.3), (-23.25, -8.25)]
WALL_E = [(12.1, -2.45), (12.05, -3.45), (12.25, -4.3), (13.0, -4.65), (14.0, -4.95), (15.0, -5.25),
          (16.0, -5.55), (16.6, -6.1), (17.3, -6.75), (18.0, -7.15), (18.55, -7.8)]


def build(zclip):
    T.clear(); ZCLIP[0] = zclip
    # chapel and court substructure: one solid up to the back-terrace floor, the deck above it
    prism_poly(unary_union([DECK, TERR]), 1.04, z0=ZB)
    prism_poly(DECK, 1.51, z0=1.04)
    prism_poly(PLAZA.difference(DECK), 1.40, z0=-0.3)
    # low walls along the court sides, pylon to pylon
    prism_poly(strip([(uL(v), v) for v in (-1.95, 11.61)], HL), 2.32, roof=LIME, z0=1.51)
    prism_poly(strip([(uR(v), v) for v in (-2.59, 11.13)], HR), 2.32, roof=LIME, z0=1.51)
    # back-terrace parapets
    vtl, vbl = v_step(pL(12.2) - HP), v_back(pL(17.9) - HP)
    vtr, vbr = v_step(pR(12.2) + HP), v_back(pR(17.9) + HP)
    prism_poly(strip([(pL(v), v) for v in (vtl, vbl - BACK_T / 2)], HP), 1.635, roof=LIME, z0=1.04)
    prism_poly(strip([(pR(v), v) for v in (vtr, vbr - BACK_T / 2)], HP), 1.670, roof=LIME, z0=1.04)
    ul, ur = pL(vbl) - HP, pR(vbr) + HP
    prism_poly(Polygon([(ul, v_back(ul) - BACK_T), (ur, v_back(ur) - BACK_T), (ur, v_back(ur)), (ul, v_back(ul))]),
               1.64, roof=LIME, z0=1.04)
    # the pylons: their outer ends overhang the side walls, so they run down the wall face
    for cu, cv, top in PYLONS:
        prism_poly(rot_rect(cu, cv, PYL_L, PYL_W, ROT), top, roof=LIME, wall=LIME, z0=ZB)
    prism_poly(rot_rect(-1.38, 10.51, 2.01, 1.94, ROT), 2.73, roof=LIME, wall=LIME, z0=1.51)
    prism_poly(strip(WALL_W, 0.25), 2.02, roof=LIME, z0=-0.3)
    prism_poly(strip(WALL_E, 0.25), 2.03, roof=LIME, z0=-0.3)
    return list(T)


def to_xy(u, v):
    c, s = math.cos(ANG), math.sin(ANG)
    return u * c - v * s, u * s + v * c


def write_skm(tris, path):
    V = np.array([[*to_xy(p[0], p[1]), p[2] + G - BASE] for t in tris for p in t[:3]], np.float64)
    F = np.arange(len(V)).reshape(-1, 3)
    fn = np.cross(V[F[:, 1]] - V[F[:, 0]], V[F[:, 2]] - V[F[:, 0]])
    fn /= np.linalg.norm(fn, axis=1, keepdims=True) + 1e-12
    COL = np.array([t[3] for t in tris], np.uint8)
    arr = np.zeros(len(V), dtype=[("p", "<f4", 3), ("uv", "<f4", 2), ("n", "i1", 4), ("c", "u1", 4)])
    arr["p"] = V
    arr["n"][:, :3] = np.repeat(np.round(fn * 127).astype(np.int8), 3, axis=0)
    arr["c"][:, :3] = np.repeat(COL, 3, axis=0); arr["c"][:, 3] = 255
    head = json.dumps({"format": "skm2", "stride": 28, "groups": [{"tex": None, "start": 0, "count": len(V)}]}).encode()
    with open(path, "wb") as fh:
        fh.write(b"SKM2"); fh.write(struct.pack("<I", len(head))); fh.write(head); fh.write(arr.tobytes())
    return V, F


import trimesh
full = build(-1e9)
Vf, Ff = write_skm(full, f"{OUT}/wm_full.skm")
trimesh.Trimesh(vertices=Vf, faces=Ff, process=True).export(f"{OUT}/wm.ply")
mapt = build(BASE - G)                                 # the map has no terrain: cut at the lawn
write_skm(mapt, f"{OUT}/wm.skm")

# ---- check against the LiDAR: the model's top surface under every return inside its plan ----
P = dict(np.load(f"{WORK}/points.npz"))
c, s = math.cos(-ANG), math.sin(-ANG)
cx, cy = A["centre_utm"]
u = (P["x"] - cx) * c - (P["y"] - cy) * s
v = (P["x"] - cx) * s + (P["y"] - cy) * c
zl = P["z"] - G
from shapely import contains_xy
plan = unary_union([DECK, TERR, PLAZA, strip(WALL_W, 0.25), strip(WALL_E, 0.25)]
                   + [rot_rect(cu, cv, PYL_L, PYL_W, ROT) for cu, cv, _ in PYLONS])
sel = contains_xy(plan.buffer(-0.15), u, v) & (P["rn"] == 1) & np.isin(P["cls"], (1, 2))
Vb = np.array([p for t in full for p in t[:3]])
tm = trimesh.Trimesh(vertices=Vb, faces=np.arange(len(Vb)).reshape(-1, 3), process=False)
ray = trimesh.ray.ray_triangle.RayMeshIntersector(tm)
pts = np.c_[u[sel], v[sel], np.full(sel.sum(), 60.0)]
loc, idx_ray, _ = ray.intersects_location(pts, np.tile([0, 0, -1.0], (len(pts), 1)), multiple_hits=False)
top = np.full(len(pts), np.nan); top[idx_ray] = loc[:, 2]
hit = np.isfinite(top)
e = top[hit] - zl[sel][hit]
inb = np.abs(e) < 6                                    # leave out tree crowns over the court
stats = {"triangles_full": len(full), "triangles_map": len(mapt),
         "height_max_m_above_base": round(float(max(p[2] for t in full for p in t[:3]) + G - BASE), 2),
         "base_navd88_m": BASE, "lidar_points_checked": int(inb.sum()),
         "median_abs_m": round(float(np.median(np.abs(e[inb]))), 3),
         "p90_abs_m": round(float(np.percentile(np.abs(e[inb]), 90)), 3),
         "rms_m": round(float(np.sqrt(np.mean(e[inb] ** 2))), 3),
         "points_off_by_over_0.3m_pct": round(float(100 * (np.abs(e[inb]) > 0.3).mean()), 1),
         "points_off_by_over_1m_pct": round(float(100 * (np.abs(e[inb]) > 1.0).mean()), 1)}
from pyproj import Transformer
lon, lat = Transformer.from_crs(32617, 4326, always_xy=True).transform(cx, cy)
stats["anchor_lonlat"] = [round(lon, 7), round(lat, 7)]
json.dump(stats, open(f"{OUT}/wm.json", "w"), indent=1)
print(json.dumps(stats))
np.savez_compressed(f"{OUT}/check.npz", u=u[sel][hit][inb], v=v[sel][hit][inb], e=e[inb])
