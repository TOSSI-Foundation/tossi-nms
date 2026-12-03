#!/usr/bin/env python3
# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0
"""gym_v2.py - War Memorial Gymnasium (VT 0182, OSM way 32954440), modelled from measurements.

All geometry is read from the 2017 USGS LiDAR (work/war_memorial_gym: extract_bldg.py, sections.py,
gym_levels.py, gym_seg.py, gym_edges.py, gym_sect.py) in the building's own axes: u along the long
side (axes.json angle -45.30 deg), v across it. Heights are metres above 623.87 m NAVD88, the
median ground within 4 m of the outline; that is also the map's ground for this model.

Walls: the surveyed outline, which the LiDAR confirms to within its 0.5 m sampling on every side
(gym_edges.py), except two places corrected to the scan: a sliver in the outline at the
south-west of the tower (not a wall - removed) and the east penthouse's north wall, 0.75 m inside
the outline at v = 20.75.

Roof levels (gym_seg.py regions, robust medians of single returns; each is flat to < 0.1 m):
  main gym hall          10.31     parapet on its outer edges 0.6 m thick, top 11.55
  central block           8.99     north block / west notch 5.25 / 5.22    west wing 9.91
Measured features (gym_sect.py sections):
  west tower       u -62.75..-51.75, v -0.5..10.5  roof 16.60, parapet 0.75 m to 17.10
                   flanks v -4.5..-0.5 and 10.5..14.5 at 12.90, outer parapets 0.75 m to 13.50
  SE penthouse     u 16.75..29.8, v -47.1..-34.75: 18.86 to u 21.75, slope to 15.85 at u 26.0, flat
  E penthouse      u 42.5..50.15, v 7.5..20.75: 18.30 to v 12.5, slope to 15.45 at v 17.0, flat
  NW rooflight     u -31.1..-21.25, v 38.75..45.9: 10.02 to u -28.0, slope to 12.04 at -24.5, 12.06
  NE rooflight     u 21.95..31.25, v 44.25..51.3: 10.05 to u 24.5, slope to 12.05 at 28.0, 12.10
  north strip      u -10.0..8.25, v 2.25..8.75 at 11.21
  rooftop block    u -25.75..-20.75, v 9.75..12.25 at 13.00
  rooftop units    7 measured (hall cluster of 5, two on the SE penthouse); the rest
                   detected: single-return cells 0.7-6 m above their roof, >= 0.75 m2, boxed
                   (away from the outline and the hall edge, where the walls and parapets are)
Not observable from the near-vertical scan, so not modelled: windows, doors, facade relief,
roof materials (the slopes may be glazed - unknown), anything under an overhang.

v2: the roof levels' cell edges smoothed (opened and closed by 0.75 m, mitred); the street front
rebuilt as a stone skin with real recessed openings after the user's photographs - wings with
round-headed middle windows and buttresses, pointed lights by the door, the round-arched entrance with
landing and steps, a canted oriel and plaque on the tower, bands, plinth, crenellated parapets at
the measured heights (wings 10.45/11.10, flanks 13.30/13.80, tower 17.10/17.60, turrets 18.20),
glazed rooflight slopes, the hall roofs' skylight grid.

    gym_v2.py <out_dir>   -> gym.skm (map: cut at the ground level above), gym_full.skm,
                             gym.ply (ray tracing: whole, walls to below the lowest ground),
                             gym.json (fit, anchor), check.npz
"""
import json, math, os, struct, sys
import numpy as np
import shapely
from shapely.geometry import shape, box, Polygon
from shapely.affinity import translate, rotate
from shapely.ops import unary_union
from shapely.geometry.polygon import orient
from scipy import ndimage as ndi
import mapbox_earcut as earcut

WORK = "/home/master/realsite/lod2/work/war_memorial_gym"
OUT = sys.argv[1]; os.makedirs(OUT, exist_ok=True)
A = json.load(open(f"{WORK}/axes.json")); F = json.load(open(f"{WORK}/footprint.json"))
ANG = math.radians(A["angle_deg"]); CX, CY = A["centre_utm"]; G = A["ground_m"]
BASE = G                                  # 623.87: the map's ground for this model
ZB = -4.4                                 # wall feet: 1.1 m under the lowest ground (620.59 m)

STONE = (190, 188, 182); ROOF = (150, 152, 156); LIME = (214, 206, 186); UNIT = (128, 132, 138)
T = []; ZCLIP = [-1e9]


def tri(a, b, c, col, out=None):
    if out is not None:
        n = np.cross(np.subtract(b, a), np.subtract(c, a))
        if float(np.dot(n, out)) < 0:
            b, c = c, b
    T.append((a, b, c, col))


def quad(a, b, c, d, col, out=None):
    tri(a, b, c, col, out); tri(a, c, d, col, out)


def edge_out(pa, pb):
    return (pb[1] - pa[1], -(pb[0] - pa[0]), 0.0)


def prism_poly(poly, h, roof=ROOF, wall=STONE, z0=ZB):
    z0 = max(z0, ZCLIP[0])
    if h <= z0 or poly.is_empty:
        return
    for pg in getattr(poly, "geoms", [poly]):
        if pg.geom_type != "Polygon" or pg.area < 0.05:
            continue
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


def profile_prism(axis, prof, c0, c1, z0=ZB, roof=ROOF, wall=STONE):
    """a roof that changes height along one axis: prof [(a, z), ...] ascending in a, extruded
    across c0..c1 on the other axis; vertical walls down to z0"""
    z0 = max(z0, ZCLIP[0])
    P3 = (lambda a, c, z: (a, c, z)) if axis == "u" else (lambda a, c, z: (c, a, z))
    ax = (1, 0, 0) if axis == "u" else (0, 1, 0)
    cx_ = (0, 1, 0) if axis == "u" else (1, 0, 0)
    for (a0, za), (a1, zb) in zip(prof[:-1], prof[1:]):
        n = (-(zb - za) * ax[0], -(zb - za) * ax[1], a1 - a0)
        quad(P3(a0, c0, za), P3(a1, c0, zb), P3(a1, c1, zb), P3(a0, c1, za), roof, out=n)
    aS, zS = prof[0]; aE, zE = prof[-1]
    quad(P3(aS, c0, z0), P3(aS, c1, z0), P3(aS, c1, zS), P3(aS, c0, zS), wall, out=tuple(-q for q in ax))
    quad(P3(aE, c0, z0), P3(aE, c1, z0), P3(aE, c1, zE), P3(aE, c0, zE), wall, out=ax)
    pts = np.array([(aS, z0)] + list(prof) + [(aE, z0)], float)
    idx = earcut.triangulate_float64(pts, np.array([len(pts)], np.uint32)).reshape(-1, 3)
    for cc, sg in ((c0, -1), (c1, 1)):
        for i, j, k in idx:
            tri(P3(pts[i][0], cc, pts[i][1]), P3(pts[j][0], cc, pts[j][1]), P3(pts[k][0], cc, pts[k][1]), wall,
                out=tuple(sg * q for q in cx_))


def ring_strip(poly, t):
    """the band of width t just inside a polygon's outer boundary"""
    return poly.difference(poly.buffer(-t, join_style="mitre"))


# ---------------------------------------------------------------- outline and base levels ---
OUTL = rotate(translate(shape(F["footprint"]), -CX, -CY), -A["angle_deg"], origin=(0, 0))
OUTL = OUTL.buffer(-0.4, join_style="mitre").buffer(0.4, join_style="mitre")      # the sliver goes
OUTL = OUTL.difference(box(43.6, 20.75, 52, 22.5))                                  # E penthouse N wall
SEG = np.load(f"{WORK}/seg.npz"); LAB = SEG["lab"]; U0, V0, C = float(SEG["U0"]), float(SEG["V0"]), float(SEG["CELL"])
LEVELS = {18: 8.99, 2: 10.31, 100: 5.25, 37: 5.22, 30: 9.91}                         # gym_seg.py region -> roof
isb = np.isin(LAB, list(LEVELS))
_, (ri, rj) = ndi.distance_transform_edt(~isb, return_indices=True)
BL = LAB[ri, rj]                                                                      # features sit on their surroundings


def cells_poly(mask):
    bxs = []
    for j in range(mask.shape[0]):
        row = mask[j]; i = 0
        while i < len(row):
            if row[i]:
                k = i
                while k + 1 < len(row) and row[k + 1]: k += 1
                bxs.append(box(U0 + i * C, V0 + j * C, U0 + (k + 1) * C, V0 + (j + 1) * C)); i = k + 1
            else:
                i += 1
    return unary_union(bxs).simplify(0.01)


BASEP = {r: cells_poly(BL == r).intersection(OUTL) for r in LEVELS}

# ---------------------------------------------------------------------- measured features ---
TOWER = box(-62.75, -0.5, -51.75, 10.5).intersection(OUTL)
FLANK_S = box(-63.0, -4.5, -51.75, -0.5).intersection(OUTL)
FLANK_N = box(-63.0, 10.5, -51.75, 14.5).intersection(OUTL)
SE_P = dict(axis="u", prof=[(16.75, 18.86), (21.75, 18.86), (26.0, 15.85), (29.8, 15.85)], c0=-47.1, c1=-34.75)
E_P = dict(axis="v", prof=[(7.5, 18.30), (12.5, 18.30), (17.0, 15.45), (20.75, 15.45)], c0=42.5, c1=50.15)
NW_R = dict(axis="u", prof=[(-31.1, 10.02), (-28.0, 10.02), (-24.5, 12.04), (-21.25, 12.06)], c0=38.75, c1=45.9)
NE_R = dict(axis="u", prof=[(21.95, 10.05), (24.5, 10.05), (28.0, 12.05), (31.25, 12.10)], c0=44.25, c1=51.3)
PROFILED = [SE_P, E_P, NW_R, NE_R]


def prof_plan(d):
    a0, a1 = d["prof"][0][0], d["prof"][-1][0]
    return box(a0, d["c0"], a1, d["c1"]) if d["axis"] == "u" else box(d["c0"], a0, d["c1"], a1)


NSTRIP = box(-10.0, 2.25, 8.25, 8.75).intersection(OUTL)
BLOCK = box(-25.75, 9.75, -20.75, 12.25)
# rooftop units read off sections (gym_sect.py): (u0, v0, u1, v1, top, standing on)
UNITS_M = [(17.40, -16.50, 19.40, -11.00, 12.46, 10.31),     # hall: the two tall units
           (20.30, -16.50, 22.40, -11.00, 12.47, 10.31),
           (17.75, -20.75, 21.75, -19.50, 11.86, 10.31),     # hall: the lower ones round them
           (20.90, -19.50, 22.30, -16.50, 11.87, 10.31),
           (17.75, -10.75, 21.50, -7.50, 11.71, 10.31),
           (23.75, -45.25, 25.75, -43.25, 19.00, 15.85),     # SE penthouse, on its slope
           (23.75, -39.25, 25.75, -37.00, 18.95, 15.85)]
UNIT_ZONE = box(16.5, -21.5, 23.5, -6.5)                     # the hall cluster: measured, not detected
FEAT = unary_union([TOWER, FLANK_S, FLANK_N, NSTRIP, BLOCK] + [prof_plan(d) for d in PROFILED])

# --------------------------------------------------------- rooftop units, from the LiDAR ---
P = dict(np.load(f"{WORK}/points.npz"))
c_, s_ = math.cos(-ANG), math.sin(-ANG)
pu = (P["x"] - CX) * c_ - (P["y"] - CY) * s_; pv = (P["x"] - CX) * s_ + (P["y"] - CY) * c_; pz = P["z"] - G
hard = (P["cls"] == 1) & (P["nr"] == 1)
iu = ((pu - U0) / C).astype(int); iv = ((pv - V0) / C).astype(int)
ok = hard & (iu >= 0) & (iv >= 0) & (iu < LAB.shape[1]) & (iv < LAB.shape[0])
GR = np.full(LAB.shape, np.nan); o = np.argsort(pz[ok]); GR[iv[ok][o], iu[ok][o]] = pz[ok][o]
CU = U0 + (np.arange(LAB.shape[1]) + 0.5) * C; CV = V0 + (np.arange(LAB.shape[0]) + 0.5) * C
MU, MV = np.meshgrid(CU, CV)
lvl = np.vectorize(lambda r: LEVELS.get(int(r), np.nan))(BL)
inner = shapely.contains_xy(OUTL.buffer(-1.0, join_style="mitre").difference(FEAT.buffer(1.0, join_style="mitre"))
                            .difference(BASEP[2].boundary.buffer(1.5)).difference(UNIT_ZONE), MU, MV)      # hall parapet: modelled, not a unit
cand = inner & np.isfinite(GR) & (GR - lvl > 0.7) & (GR - lvl < 6.0)
lab_u, nu_ = ndi.label(cand)
UNITS = []
for k in range(1, nu_ + 1):
    m = lab_u == k
    if m.sum() < 3:
        continue
    zz = GR[m][np.isfinite(GR[m])]
    if len(zz) < 3:
        continue
    b = box(MU[m].min() - C / 2, MV[m].min() - C / 2, MU[m].max() + C / 2, MV[m].max() + C / 2)
    UNITS.append((b, float(np.median(zz)), float(np.nanmedian(lvl[m]))))

# ===================================================================== v2: clean levels + front ===
# The roof-level regions came from 0.5 m LiDAR cells: stair-stepped edges. Each is opened and
# closed by 0.75 m (mitred, so straight walls stay straight) and the plan re-partitioned, every
# leftover sliver going to the neighbour it shares most edge with.
def smooth(p, r=0.75):
    return p.buffer(r, join_style="mitre").buffer(-2 * r, join_style="mitre").buffer(r, join_style="mitre").simplify(0.05)


_order = sorted(BASEP, key=lambda r: -BASEP[r].area)
_new, _taken = {}, Polygon()
for r in _order:
    q = smooth(BASEP[r]).intersection(OUTL).difference(_taken)
    _new[r] = q; _taken = _taken.union(q)
_left = OUTL.difference(_taken)
for piece in getattr(_left, "geoms", [_left]):
    if piece.geom_type != "Polygon" or piece.area < 1e-4:
        continue
    best = max(_order, key=lambda r: piece.buffer(0.05).intersection(_new[r]).area)
    _new[best] = _new[best].union(piece)
BASEP = {r: _new[r].buffer(0) for r in _new}

# ---- the street front (west), as measured: wing | flank | tower | flank | wing ----
FRONT = [  # (name, u of the face, v0, v1, roof, parapet top (crenels), merlon top)
    ("wing_s", -60.1, -17.6, -4.1, 9.91, 10.45, 11.10),
    ("flank_s", -61.6, -4.1, -0.5, 12.90, 13.30, 13.80),
    ("tower", -62.4, -0.5, 10.6, 16.60, 17.10, 17.60),
    ("flank_n", -61.4, 10.6, 14.4, 12.90, 13.30, 13.80),
    ("wing_n", -60.0, 14.4, 28.0, 9.91, 10.45, 11.10)]
SKIN, RECESS = 0.30, 0.25
GROUND_F = -0.30                                   # ground along the front (-0.22..-0.51 measured)
TOWER_TURRET = 18.20                               # its corner turrets (returns to 18.24)
FRONT_STRIP = unary_union([box(-70, v0, uf + SKIN, v1) for _, uf, v0, v1, *_ in FRONT])
BASEP = {r: p.difference(FRONT_STRIP) for r, p in BASEP.items()}
TOWER = TOWER.difference(FRONT_STRIP); FLANK_S = FLANK_S.difference(FRONT_STRIP); FLANK_N = FLANK_N.difference(FRONT_STRIP)
GLASS_C, DOOR_C, REVEAL_C, WOOD_C = (40, 47, 56), (58, 44, 34), (170, 168, 162), (150, 104, 64)
SKY_C, PLINTH_C = (222, 226, 228), (150, 148, 142)


class MM:
    """the few Model calls the facade code needs, on this script's triangle list"""
    tri = staticmethod(tri); quad = staticmethod(quad)

    @property
    def zclip(self):
        return ZCLIP[0]

    def prism(self, poly, top, z0, roof=ROOF, wall=STONE):
        prism_poly(poly, top, roof=roof, wall=wall, z0=z0)


class Wall:
    """a planar wall: origin a, direction t, outward normal n; outer ring in (s, z) with openings"""
    def __init__(self, a, t, n, ring):
        self.a, self.t, self.n = np.array(a, float), np.array(t, float), np.array(n, float)
        self.ring = ring; self.holes = []; self.extras = []
        self.poly = Polygon(ring)

    def P(self, s, z, d=0.0):
        p = self.a + self.t * s - self.n * d
        return (float(p[0]), float(p[1]), float(z))

    def opening(self, s0, s1, z0, z1, head=0.0, pointed=False, depth=RECESS, col=GLASS_C):
        if head > 0 and pointed:
            top = [(s1, z1), ((s0 + s1) / 2, z1 + head), (s0, z1)]
        elif head > 0:
            w = s1 - s0; c = (s0 + s1) / 2; R = (w * w / 4 + head * head) / (2 * head); zc = z1 + head - R
            top = [(s1 - w * i / 10, zc + math.sqrt(max(R * R - (s1 - w * i / 10 - c) ** 2, 0))) for i in range(11)]
        else:
            top = [(s1, z1), (s0, z1)]
        ring = [(s0, z0), (s1, z0)] + top
        hp = Polygon(ring)
        if not self.poly.buffer(-0.2).contains(hp) or any(hp.buffer(0.1).intersects(Polygon(h[0])) for h in self.holes):
            return False
        self.holes.append((ring, depth, col)); return True

    def build(self, m):
        n3 = (float(self.n[0]), float(self.n[1]), 0.0)
        zc = m.zclip
        ring = [(s, max(z, zc)) for s, z in self.ring]
        rings = [ring] + [h[0][::-1] for h in self.holes]
        verts = np.array([p for r in rings for p in r], float)
        ends = np.cumsum([len(r) for r in rings]).astype(np.uint32)
        for i, j, k in earcut.triangulate_float64(verts, ends).reshape(-1, 3):
            m.tri(self.P(*verts[i]), self.P(*verts[j]), self.P(*verts[k]), STONE, out=n3)
        L = max(s for s, _ in ring); zlo = min(z for _, z in ring); zhi = max(z for _, z in ring)
        for s, sg in ((0.0, -1), (L, 1)):                       # end caps: the skin's thickness
            o = (float(self.t[0] * sg), float(self.t[1] * sg), 0.0)
            m.quad(self.P(s, zlo), self.P(s, zlo, SKIN), self.P(s, zhi, SKIN), self.P(s, zhi), STONE, out=o)
        m.quad(self.P(0, zhi), self.P(L, zhi), self.P(L, zhi, SKIN), self.P(0, zhi, SKIN), LIME, out=(0, 0, 1))
        for hring, depth, col in self.holes:
            for q in range(len(hring)):
                (s0, z0), (s1, z1) = hring[q], hring[(q + 1) % len(hring)]
                ds, dz = s1 - s0, z1 - z0; ln = math.hypot(ds, dz) or 1
                ns, nz = -dz / ln, ds / ln
                m.quad(self.P(s0, z0), self.P(s1, z1), self.P(s1, z1, depth), self.P(s0, z0, depth), REVEAL_C,
                       out=(float(self.t[0] * ns), float(self.t[1] * ns), float(nz)))
            arr = np.array(hring, float)
            for i, j, kk in earcut.triangulate_float64(arr, np.array([len(arr)], np.uint32)).reshape(-1, 3):
                m.tri(self.P(*arr[i], depth), self.P(*arr[j], depth), self.P(*arr[kk], depth), col, out=n3)
        for f in self.extras:
            f(m, self)

    def bar(self, m, s, z0, z1, w=0.1, d=RECESS - 0.08, col=LIME):
        n3 = (float(self.n[0]), float(self.n[1]), 0.0)
        m.quad(self.P(s - w / 2, z0, d), self.P(s + w / 2, z0, d), self.P(s + w / 2, z1, d), self.P(s - w / 2, z1, d), col, out=n3)

    def block(self, m, s0, s1, z0, z1, proud, col=LIME, wall=None):
        a, b = self.a + self.t * s0, self.a + self.t * s1
        nn = self.n * proud
        m.prism(Polygon([tuple(a), tuple(b), tuple(b + nn), tuple(a + nn)]), z1, z0, roof=col, wall=wall or col)


def window(w, c, width, z0, z1, lights=2, head=0.0, pointed=False):
    s0, s1 = c - width / 2, c + width / 2
    if not w.opening(s0, s1, z0, z1, head, pointed):
        return

    def det(m, wall):
        for k in range(1, lights):
            wall.bar(m, s0 + width * k / lights, z0, z1 + head * 0.6)
        wall.block(m, s0 - 0.1, s1 + 0.1, z0 - 0.15, z0, 0.10)
    w.extras.append(det)


def canted_bay(m, w, c, z0, z1, half=1.6, front=1.0, depth=0.9):
    Q = lambda s, d: tuple(w.a + w.t * s + w.n * d)
    plan = Polygon([Q(c - half, -0.02), Q(c + half, -0.02), Q(c + front, depth), Q(c - front, depth)])
    m.prism(plan, z1, z0, roof=LIME, wall=LIME)
    m.prism(Polygon([Q(c - half + 0.3, -0.02), Q(c + half - 0.3, -0.02), Q(c + front - 0.3, depth - 0.3), Q(c - front + 0.3, depth - 0.3)]),
            z0, z0 - 1.2, roof=LIME, wall=LIME)                                          # corbel
    faces = [(Q(c - half, 0), Q(c - front, depth)), (Q(c - front, depth), Q(c + front, depth)), (Q(c + front, depth), Q(c + half, 0))]
    for zz0, zz1 in ((z0 + 0.5, z0 + 1.9), (z0 + 2.7, z1 - 0.5)):
        for a, b in faces:
            a, b = np.array(a), np.array(b); d = b - a; L = np.hypot(*d); tt = d / L; nn = np.array([tt[1], -tt[0]])
            if np.dot(nn, w.n) < 0:
                nn = -nn
            p0 = a + tt * 0.15 + nn * 0.03; p1 = b - tt * 0.15 + nn * 0.03
            m.quad((*p0, zz0), (*p1, zz0), (*p1, zz1), (*p0, zz1), GLASS_C, out=(float(nn[0]), float(nn[1]), 0))
    for s in np.arange(c - front, c + front - 0.3, 0.55):                                   # little crenels
        m.prism(Polygon([Q(s, depth - 0.25), Q(s + 0.3, depth - 0.25), Q(s + 0.3, depth), Q(s, depth)]), z1 + 0.35, z1, roof=LIME, wall=LIME)


def merlons(m, w, z, top, merlon=1.0, crenel=0.6, depth=0.5):
    L = max(s for s, _ in w.ring)
    n = max(1, int((L + crenel) // (merlon + crenel))); pad = (L - (n * merlon + (n - 1) * crenel)) / 2
    for i in range(n):
        s0 = pad + i * (merlon + crenel)
        a, b = w.a + w.t * s0, w.a + w.t * (s0 + merlon)
        m.prism(Polygon([tuple(a), tuple(b), tuple(b - w.n * depth), tuple(a - w.n * depth)]), top, z, roof=LIME, wall=STONE)


def front(m):
    for name, uf, v0, v1, roof, par, mer in FRONT:
        L = v1 - v0
        w = Wall((uf, v1), (0, -1), (-1, 0), [(0, ZB), (L, ZB), (L, par), (0, par)])       # faces -u (the street)
        s_of = lambda v, v1=v1: v1 - v
        if name.startswith("wing"):
            k = 3; bay = L / k
            for i in range(k):
                c = bay * (i + 0.5)
                window(w, c, 1.4, 0.7, 2.3, lights=3)                      # ground
                window(w, c, 1.6, 3.6, 5.2, lights=3, head=0.45)           # round-headed
                window(w, c, 1.3, 6.6, 8.1, lights=2)                      # top
            m_ext = []
            for i in range(1, k):                                          # buttresses between the bays
                s = bay * i
                w.extras.append(lambda mm, ww, s=s: (ww.block(mm, s - 0.3, s + 0.3, ZB, 8.6, 0.35, col=LIME, wall=STONE),
                                                     ww.block(mm, s - 0.3, s + 0.3, 8.6, 9.2, 0.2, col=LIME, wall=STONE)))
        elif name.startswith("flank"):
            c = L / 2
            window(w, c, 0.9, 1.0, 3.2, lights=2, head=0.6, pointed=True)
            for z0, z1 in ((4.2, 5.6), (7.2, 8.6), (10.2, 11.6)):
                window(w, c, 1.0, z0, z1, lights=2)
        else:
            c = L / 2
            hw = 1.75
            w.opening(c - hw, c + hw, GROUND_F + 0.6, GROUND_F + 4.6, head=hw, depth=0.27, col=GLASS_C)  # round-arched entrance
            def door(mm, ww, c=c, hw=hw):
                n3 = (float(ww.n[0]), float(ww.n[1]), 0.0)
                zd0, zd1 = GROUND_F + 0.6, GROUND_F + 3.9                                # wooden doors
                mm.quad(ww.P(c - hw, zd0, 0.25), ww.P(c + hw, zd0, 0.25), ww.P(c + hw, zd1, 0.25), ww.P(c - hw, zd1, 0.25), WOOD_C, out=n3)
                ww.bar(mm, c, zd0, zd1, w=0.06, d=0.24, col=(90, 62, 38))
                ww.bar(mm, c, zd1, GROUND_F + 4.6 + hw, w=0.12, d=0.22, col=LIME)          # fanlight mullions
                for dd in (-hw / 2, hw / 2):
                    ww.bar(mm, c + dd, zd1, GROUND_F + 4.6 + hw * 0.8, w=0.08, d=0.22, col=LIME)
                ww.block(mm, c - hw, c + hw, zd1, zd1 + 0.15, 0.0, col=LIME)
            w.extras.append(door)
            w.extras.append(lambda mm, ww, c=c, hw=hw: (
                ww.block(mm, c - hw - 0.55, c - hw, GROUND_F, GROUND_F + 4.6, 0.25, col=LIME),
                ww.block(mm, c + hw, c + hw + 0.55, GROUND_F, GROUND_F + 4.6, 0.25, col=LIME),
                ww.block(mm, c - hw - 0.55, c + hw + 0.55, GROUND_F + 4.6 + hw, GROUND_F + 5.0 + hw, 0.3, col=LIME),
                ww.bar(mm, c, GROUND_F + 0.6, GROUND_F + 4.6, w=0.08, d=0.55, col=(60, 44, 30))))
            for d in (-3.6, 3.6):
                window(w, c + d, 0.8, 1.2, 3.6, lights=2, head=0.5, pointed=True)
                for z0, z1 in ((9.4, 10.8), (12.6, 14.0)):
                    window(w, c + d, 1.1, z0, z1, lights=2)
            w.extras.append(lambda mm, ww, c=c: (
                canted_bay(mm, ww, c, 7.6, 12.4),
                ww.block(mm, c - 1.0, c + 1.0, 13.0, 14.6, 0.1, col=LIME)))                    # plaque over the oriel
        # bands, plinth, crenellated top
        for z0, z1 in ((3.05, 3.3), (6.25, 6.5), (9.0, 9.25), (12.3, 12.55), (15.4, 15.65)):
            if z1 < par - 0.6:
                w.extras.append(lambda mm, ww, z0=z0, z1=z1, L=L: ww.block(mm, 0, L, z0, z1, 0.08, col=LIME))
        w.extras.append(lambda mm, ww, L=L: ww.block(mm, 0, L, ZB, GROUND_F + 0.8, 0.10, col=PLINTH_C))
        w.extras.append(lambda mm, ww, par=par, mer=mer: merlons(mm, ww, par, mer))
        if name == "tower":
            for s in (0.0, L - 1.2):
                a = w.a + w.t * s
                w.extras.append(lambda mm, ww, a=a: mm.prism(Polygon([tuple(a), tuple(a + ww.t * 1.2), tuple(a + ww.t * 1.2 - ww.n * 1.2), tuple(a - ww.n * 1.2)]),
                                                             TOWER_TURRET, par - 0.5, roof=LIME, wall=STONE))
        w.build(m)
    # entrance (user's photograph): a straight walk sloping gently up from the pavement to the doors,
    # 4 m wide, railings along both sides
    c_v = (FRONT[2][2] + FRONT[2][3]) / 2; uf = FRONT[2][1]
    DOOR_Z = GROUND_F + 0.6
    zlow = max(GROUND_F, ZCLIP[0]) + 0.03
    U_OUT = uf - 9.0
    WALK_C = (206, 204, 198); RC = (36, 36, 40)
    profile_prism("u", [(U_OUT, zlow), (uf - 1.2, DOOR_Z), (uf + 0.05, DOOR_Z)], c_v - 2.0, c_v + 2.0, roof=WALK_C, wall=WALK_C)
    prism_poly(box(U_OUT - 2.0, c_v - 3.2, U_OUT, c_v + 3.2), zlow, roof=WALK_C, wall=WALK_C, z0=ZB)   # meets the pavement

    def post(x, y, zb, zt, r=0.045):
        c4 = [(x - r, y - r), (x + r, y - r), (x + r, y + r), (x - r, y + r)]
        for k in range(4):
            (ax, ay), (bx, by) = c4[k], c4[(k + 1) % 4]
            quad((ax, ay, zb), (bx, by, zb), (bx, by, zt), (ax, ay, zt), RC, out=(by - ay, -(bx - ax), 0))
        quad(*[(px, py, zt) for px, py in c4], RC, out=(0, 0, 1))

    def bar3(p0, p1, r=0.03):
        p0, p1 = np.array(p0, float), np.array(p1, float); d = p1 - p0; d /= np.linalg.norm(d)
        a = np.cross(d, [0, 0, 1.0]); a = a / (np.linalg.norm(a) + 1e-9) * r; b = np.cross(d, a); b = b / (np.linalg.norm(b) + 1e-9) * r
        A = [p0 + a + b, p0 - a + b, p0 - a - b, p0 + a - b]; B = [p1 + a + b, p1 - a + b, p1 - a - b, p1 + a - b]
        for k in range(4):
            quad(tuple(A[k]), tuple(A[(k + 1) % 4]), tuple(B[(k + 1) % 4]), tuple(B[k]), RC, out=tuple((A[k] + A[(k + 1) % 4]) / 2 - p0))

    def walk_z(u):
        if u >= uf - 1.2:
            return DOOR_Z
        return zlow + (DOOR_Z - zlow) * (u - U_OUT) / (uf - 1.2 - U_OUT)

    for yv in (c_v - 1.85, c_v + 1.85):
        u0, u1 = U_OUT + 0.6, uf - 0.6
        k = int(round((u1 - u0) / 1.4))
        for n in range(k + 1):
            uu = u0 + (u1 - u0) * n / k
            post(uu, yv, walk_z(uu), walk_z(uu) + 0.95)
        for dz in (0.95, 0.45):
            pts = [(u0, walk_z(u0)), (uf - 1.2, DOOR_Z), (u1, DOOR_Z)]
            for (ua, za), (ub, zb) in zip(pts[:-1], pts[1:]):
                bar3((ua, yv, za + dz), (ub, yv, zb + dz))


def skylights():
    """the hall roofs' grid of small skylights (user's aerial photograph): 0.7 m boxes, 2.6 m apart"""
    out = []
    for r, z in ((2, 10.31), (18, 8.99)):
        reg = BASEP[r].buffer(-1.6, join_style="mitre").difference(FEAT.buffer(1.5)).difference(UNIT_ZONE.buffer(1.0))
        for b, t_, base in UNITS:
            reg = reg.difference(b.buffer(1.0))
        x0, y0, x1, y1 = reg.bounds
        for x in np.arange(x0 + 1.3, x1, 2.6):
            for y in np.arange(y0 + 1.3, y1, 2.6):
                if reg.contains(shapely.geometry.Point(x, y)):
                    out.append((box(x - 0.35, y - 0.35, x + 0.35, y + 0.35), z))
    return out


SKYS = skylights()


def profile_prism_glazed(d):
    """the rooflight boxes: their sloped faces glazed (user's photographs), flat parts roofed"""
    prof = d["prof"]
    for (a0, za), (a1, zb) in zip(prof[:-1], prof[1:]):
        col = GLASS_C if abs(zb - za) > 0.2 else ROOF
        profile_prism(d["axis"], [(a0, za), (a1, zb)], d["c0"], d["c1"], roof=col)


def build(zclip):
    T.clear(); ZCLIP[0] = zclip
    for r, h in LEVELS.items():
        prism_poly(BASEP[r].difference(FEAT), h)
    prism_poly(ring_strip(BASEP[2], 0.6).difference(FEAT.buffer(0.05)), 11.55, roof=LIME, z0=10.31)
    prism_poly(TOWER, 16.60)
    prism_poly(ring_strip(TOWER, 0.75), 17.10, roof=LIME, z0=16.60)
    prism_poly(FLANK_S, 12.90); prism_poly(FLANK_N, 12.90)
    prism_poly(box(-63, -4.5, -51.75, -3.75).intersection(OUTL), 13.50, roof=LIME, z0=12.90)
    prism_poly(box(-63, 13.75, -51.75, 14.5).intersection(OUTL), 13.50, roof=LIME, z0=12.90)
    for d in PROFILED:
        profile_prism_glazed(d)
    prism_poly(NSTRIP, 11.21)
    prism_poly(BLOCK, 13.00)
    for u0, v0, u1, v1, top, base in UNITS_M:
        prism_poly(box(u0, v0, u1, v1), top, roof=UNIT, wall=UNIT, z0=base)
    for b, top, base in UNITS:
        prism_poly(b, top, roof=UNIT, wall=UNIT, z0=base)
    for b, z in SKYS:
        prism_poly(b, z + 0.25, roof=SKY_C, wall=SKY_C, z0=z - 0.05)
    front(MM())
    return list(T)


def to_xy(u, v):
    c, s = math.cos(ANG), math.sin(ANG)
    return u * c - v * s, u * s + v * c


def write_skm(tris, path):
    V = np.array([[*to_xy(p[0], p[1]), p[2] + G - BASE] for t in tris for p in t[:3]], np.float64)
    Fc = np.arange(len(V)).reshape(-1, 3)
    fn = np.cross(V[Fc[:, 1]] - V[Fc[:, 0]], V[Fc[:, 2]] - V[Fc[:, 0]])
    fn /= np.linalg.norm(fn, axis=1, keepdims=True) + 1e-12
    COL = np.array([t[3] for t in tris], np.uint8)
    arr = np.zeros(len(V), dtype=[("p", "<f4", 3), ("uv", "<f4", 2), ("n", "i1", 4), ("c", "u1", 4)])
    arr["p"] = V
    arr["n"][:, :3] = np.repeat(np.round(fn * 127).astype(np.int8), 3, axis=0)
    arr["c"][:, :3] = np.repeat(COL, 3, axis=0); arr["c"][:, 3] = 255
    head = json.dumps({"format": "skm2", "stride": 28, "groups": [{"tex": None, "start": 0, "count": len(V)}]}).encode()
    with open(path, "wb") as fh:
        fh.write(b"SKM2"); fh.write(struct.pack("<I", len(head))); fh.write(head); fh.write(arr.tobytes())
    return V, Fc


import trimesh
full = build(-1e9)
Vf, Ff = write_skm(full, f"{OUT}/gym_full.skm")
trimesh.Trimesh(vertices=Vf, faces=Ff, process=True).export(f"{OUT}/gym.ply")
mapt = build(BASE - G)
write_skm(mapt, f"{OUT}/gym.skm")

# ---- check: the model's top surface under every hard roof return inside the outline ----------
sel = shapely.contains_xy(OUTL.buffer(-0.3, join_style="mitre"), pu, pv) & (P["cls"] == 1) & (P["rn"] == 1)
Vb = np.array([p for t in full for p in t[:3]])
tm = trimesh.Trimesh(vertices=Vb, faces=np.arange(len(Vb)).reshape(-1, 3), process=False)
ray = trimesh.ray.ray_triangle.RayMeshIntersector(tm)
pts = np.c_[pu[sel], pv[sel], np.full(sel.sum(), 60.0)]
loc, idx_ray, _ = ray.intersects_location(pts, np.tile([0, 0, -1.0], (len(pts), 1)), multiple_hits=False)
top = np.full(len(pts), np.nan); top[idx_ray] = loc[:, 2]
hit = np.isfinite(top)
e = top[hit] - pz[sel][hit]
inb = np.abs(e) < 6                                      # leave out tree crowns over the roof edges
stats = {"triangles_full": len(full), "triangles_map": len(mapt), "units": len(UNITS) + len(UNITS_M),
         "height_max_m_above_base": round(float(max(p[2] for t in full for p in t[:3]) + G - BASE), 2),
         "base_navd88_m": BASE, "lidar_points_checked": int(inb.sum()), "points_excluded_trees": int((~inb).sum()),
         "median_abs_m": round(float(np.median(np.abs(e[inb]))), 3),
         "p90_abs_m": round(float(np.percentile(np.abs(e[inb]), 90)), 3),
         "rms_m": round(float(np.sqrt(np.mean(e[inb] ** 2))), 3),
         "points_off_by_over_0.3m_pct": round(float(100 * (np.abs(e[inb]) > 0.3).mean()), 1),
         "points_off_by_over_1m_pct": round(float(100 * (np.abs(e[inb]) > 1.0).mean()), 1)}
from pyproj import Transformer
lon, lat = Transformer.from_crs(32617, 4326, always_xy=True).transform(CX, CY)
stats["anchor_lonlat"] = [round(lon, 7), round(lat, 7)]
json.dump(stats, open(f"{OUT}/gym.json", "w"), indent=1)
print(json.dumps(stats))
print("units:", [(tuple(round(q, 2) for q in b.bounds), round(t, 2), round(bs, 2)) for b, t, bs in UNITS])
np.savez_compressed(f"{OUT}/check.npz", u=pu[sel][hit][inb], v=pv[sel][hit][inb], e=e[inb])
