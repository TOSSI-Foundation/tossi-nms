#!/usr/bin/env python3
# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0
"""campbell_v1.py - Campbell Hall, Main Wing (VT, OSM way 32954439, 1930): measured gables + finish.

Heights in metres above 626.98 m NAVD88 (the median ground round it; the ground itself falls from
+2.5 at the west wing to -2.2 along the street). Roofs fitted to the 2017 USGS LiDAR with
lod2lib.fit_gable2 (each side its own pitch; camp_meas.py), walls on the surveyed outline:

  main wing        u -12.6..67.5, v -13.8..-1.0: ridge along u at v -7.29, 13.88, pitch 1.0 (45 deg)
  link             u -19..-12.6 a lower gable, u -26.2..-19 a taller one: both fitted in-script
  cross gables     u 3.1..13.4 and 43.0..53.2, through the wing (v -14.8/-15.0 .. -0.2/0.0), ridges
                   along v, ~13.6, fitted front and back
  west wing        u -39.3..-26.2: south part v -18.3..10.0 ridge 14.42; north part v 10.0..43.0 ridge
                   18.29 (both along v near u -32.3); the junction stack reaches 21.8
  corner + annex   u -26.4..-19.0 v -17.0..-13.7 roof ~10.0; u -19.0..-10.6 flat 5.0 (returns 4.8-5.0)
  dormers,         hard returns > 0.45 m above the fitted roofs: small gabled dormers at their measured
  chimneys         extent and height; tall narrow ones are chimneys
Finish from the user's photographs: stone gable copings, a 0.25 m slate eave, every wall a stone
skin with real recessed windows (two-light, limestone mullion and sill) in floor rows down from the
eaves, oriels with crenellated tops and arched entrances on the street gables, apex lights.

    campbell_v1.py <out_dir>
"""
import math
import sys

import numpy as np
import shapely
import mapbox_earcut as earcut
from scipy.cluster.hierarchy import fcluster, linkage
from shapely.geometry import box, Polygon, LineString
from shapely.ops import unary_union

sys.path.insert(0, "/home/master/realsite/lod2")
from lod2lib import Model, SLATE, STONE, LIME, ROOF

M = Model("/home/master/realsite/lod2/work/campbell")
OUT = sys.argv[1]
ZB = -3.6
GLASS_C, DOOR_C, REVEAL_C = (40, 47, 56), (58, 44, 34), (170, 168, 162)
RECESS, EAVE_OH = 0.25, 0.25


class Gable:
    def __init__(self, name, rect, axis, g, ends=("lo", "hi")):
        self.name, self.rect, self.axis, self.g, self.ends = name, rect, axis, g, ends
        u0, v0, u1, v1 = rect
        self.poly = box(u0, v0, u1, v1)
        self.lo, self.hi = (v0, v1) if axis == "u" else (u0, u1)        # across the ridge
        self.a0, self.a1 = (u0, u1) if axis == "u" else (v0, v1)        # along the ridge

    def z(self, c):
        g = self.g; s1 = g.get("s1", g.get("s")); s2 = g.get("s2", g.get("s"))
        return g["zr"] - (s1 * (g["c0"] - c) if c < g["c0"] else s2 * (c - g["c0"]))

    def P(self, a, c, z):
        return (a, c, z) if self.axis == "u" else (c, a, z)


def fit(rect, axis, **kw):
    return M.fit_gable2(rect, axis, **kw)


C1R, C2R = (3.1, -14.8, 13.4, -0.2), (43.0, -15.0, 53.2, 0.0)
_cx = unary_union([box(*C1R).buffer(1.0), box(*C2R).buffer(1.0)])
G_MAIN = fit((-11.2, -13.8, 67.5, -1.0), "u", exclude=_cx)
G_LINK = {"c0": -9.4, "zr": 12.4, "s1": 1.0, "s2": 1.1}          # read off the 1 m height grid (the fit is pulled by its chimneys)
G_FX = fit((-31.0, -17.0, -19.0, -4.9), "u")
G_C1 = fit((3.1, -14.8, 13.4, -9.5), "v")
G_C2 = fit((43.0, -15.0, 53.2, -9.5), "v")
G_WS = fit((-39.3, -18.3, -26.2, 9.5), "v")
G_WN = fit((-39.3, 20.5, -26.2, 43.0), "v")
G_WX = fit((-39.3, 12.0, -33.8, 20.0), "u")
VOLS = [Gable("main", (-11.2, -13.8, 67.5, -1.0), "u", G_MAIN, ends=("hi",)),
        Gable("link", (-19.0, -13.8, -11.2, -4.9), "u", G_LINK, ends=()),
        Gable("front_x", (-32.5, -17.0, -19.0, -4.9), "u", G_FX, ends=()),
        Gable("cross1", C1R, "v", G_C1),
        Gable("cross2", C2R, "v", G_C2),
        Gable("west_s", (-39.3, -18.3, -26.2, 10.0), "v", G_WS, ends=("lo",)),
        Gable("west_n", (-39.3, 10.0, -26.2, 43.0), "v", G_WN, ends=("hi",)),
        Gable("west_x", (-39.3, 12.0, -33.8, 20.0), "u", G_WX, ends=("lo",))]
CORNER = box(-26.2, -17.0, -26.1, -16.9)                       # (folded into front_x)
CORNER_Z = 0.0
ANNEX = box(-19.0, -17.0, -10.6, -13.8)
ANNEX_Z = 5.0
_k = M.hard & (M.u > -35.5) & (M.u < -30.5) & (M.v > 8.5) & (M.v < 13) & (M.z > 19.5)
STACK = (box(M.u[_k].min() - 0.15, M.v[_k].min() - 0.15, M.u[_k].max() + 0.15, M.v[_k].max() + 0.15), float(np.percentile(M.z[_k], 90))) if _k.sum() > 3 else None
BAYS = [box(-0.9, -14.4, 3.1, -13.8), box(13.4, -14.3, 16.8, -13.8), box(39.9, -14.4, 43.0, -13.9), box(53.2, -14.1, 57.4, -13.8)]


def roof_z(u, v):
    best = -99.0
    for G in VOLS:
        u0, v0, u1, v1 = G.rect
        if u0 <= u <= u1 and v0 <= v <= v1:
            c = v if G.axis == "u" else u
            best = max(best, G.z(c))
    return best


# ---- dormers and chimneys from the residual over the fitted roofs ----
def roof_objects():
    RZ = np.array([roof_z(a, b) for a, b in zip(M.u, M.v)])
    k = M.hard & (RZ > 0) & (M.z - RZ > 0.45) & (M.z - RZ < 8)
    lab = fcluster(linkage(np.c_[M.u[k], M.v[k]], "single"), 0.8, "distance")
    dorm, chim = [], []
    for i in range(1, lab.max() + 1):
        q = lab == i
        if q.sum() < 4:
            continue
        U, V, Z, R = M.u[k][q], M.v[k][q], M.z[k][q], (M.z - RZ)[k][q]
        b = box(U.min() - 0.15, V.min() - 0.15, U.max() + 0.15, V.max() + 0.15)
        top = float(np.percentile(Z, 90))
        if b.area < 4.0 and R.max() > 1.2:
            chim.append((b, top))
        elif b.area >= 2.0:
            dorm.append((b, top))
    return dorm, chim


DORMERS, CHIMNEYS = roof_objects()


# ---------------------------------------------------------------- wall skins with openings ---
class Wall:
    """a planar wall: origin a (2D), direction t, outward normal n; outer ring in (s, z)"""
    def __init__(self, a, t, n, ring):
        self.a, self.t, self.n = np.array(a, float), np.array(t, float), np.array(n, float)
        self.ring = ring; self.holes = []; self.extras = []; self.reserved = []
        self.poly = Polygon(ring)

    def P(self, s, z, d=0.0):
        p = self.a + self.t * s - self.n * d
        return (float(p[0]), float(p[1]), float(z))

    def opening(self, s0, s1, z0, z1, head=0.0, pointed=False, depth=RECESS, col=GLASS_C):
        if head > 0 and pointed:
            top = [(s1, z1), ((s0 + s1) / 2, z1 + head), (s0, z1)]
        elif head > 0:
            w = s1 - s0; c = (s0 + s1) / 2; R = (w * w / 4 + head * head) / (2 * head); zc = z1 + head - R
            top = [(s1 - w * i / 8, zc + math.sqrt(max(R * R - (s1 - w * i / 8 - c) ** 2, 0))) for i in range(9)]
        else:
            top = [(s1, z1), (s0, z1)]
        ring = [(s0, z0), (s1, z0)] + top
        hp = Polygon(ring)
        if not self.poly.buffer(-0.25).contains(hp) or any(hp.buffer(0.1).intersects(Polygon(h[0])) for h in self.holes) or any(hp.intersects(r) for r in self.reserved):
            return False
        self.holes.append((ring, depth, col)); return True

    def build(self, m):
        n3 = (float(self.n[0]), float(self.n[1]), 0.0)
        rings = [self.ring] + [h[0][::-1] for h in self.holes]
        verts = np.array([p for r in rings for p in r], float)
        ends = np.cumsum([len(r) for r in rings]).astype(np.uint32)
        for i, j, k in earcut.triangulate_float64(verts, ends).reshape(-1, 3):
            m.tri(self.P(*verts[i]), self.P(*verts[j]), self.P(*verts[k]), STONE, out=n3)
        for ring, depth, col in self.holes:
            for q in range(len(ring)):
                (s0, z0), (s1, z1) = ring[q], ring[(q + 1) % len(ring)]
                ds, dz = s1 - s0, z1 - z0; ln = math.hypot(ds, dz) or 1
                ns, nz = -dz / ln, ds / ln
                m.quad(self.P(s0, z0), self.P(s1, z1), self.P(s1, z1, depth), self.P(s0, z0, depth), REVEAL_C,
                       out=(float(self.t[0] * ns), float(self.t[1] * ns), float(nz)))
            arr = np.array(ring, float)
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


def window(w, c, width, z0, z1, lights=2, head=0.0, sill=True):
    s0, s1 = c - width / 2, c + width / 2
    if not w.opening(s0, s1, z0, z1, head):
        return False

    def det(m, wall):
        for k in range(1, lights):
            wall.bar(m, s0 + width * k / lights, z0, z1 + head * 0.7)
        if sill:
            wall.block(m, s0 - 0.08, s1 + 0.08, z0 - 0.14, z0, 0.10)
    w.extras.append(det)
    return True


def ground_near(p, n):
    """median ground (class 2) in a 3 m band just outside a wall point"""
    q = np.array(p) + np.array(n) * 2.0
    k = (M.cls == 2) & (np.abs(M.u - q[0]) < 2.5) & (np.abs(M.v - q[1]) < 2.5)
    return float(np.median(M.z[k])) if k.sum() > 3 else 0.0


SOLIDS = unary_union([G.poly for G in VOLS] + [CORNER, ANNEX] + BAYS)


def covered(p, n, by):
    """is the wall point p covered by another solid just outside it?"""
    q = shapely.geometry.Point(p[0] + n[0] * 0.3, p[1] + n[1] * 0.3)
    return any(o.contains(q) for o in by)


def rows_for(eave, gz):
    out, top = [], eave - 0.8
    while True:
        z0 = top - 1.7
        if z0 < gz + 0.4:
            break
        out.append((z0, top)); top -= 3.2
    return out


def walls_of(G):
    """the walls of a gable volume: two long walls to the eaves, the end walls up to the gable"""
    ws = []
    u0, v0, u1, v1 = G.rect
    others = [o.poly for o in VOLS if o is not G] + [CORNER, ANNEX] + BAYS
    # long walls (parallel to the ridge), at c = lo (outward -c) and c = hi (outward +c)
    for c, sgn in ((G.lo, -1), (G.hi, +1)):
        ez = G.z(c)
        if G.axis == "u":
            a, t, n = ((u1, c), (-1, 0), (0, -1)) if sgn < 0 else ((u0, c), (1, 0), (0, 1))
        else:
            a, t, n = ((c, v0), (0, 1), (-1, 0)) if sgn < 0 else ((c, v1), (0, -1), (1, 0))
        L = G.a1 - G.a0
        ws.append((Wall(a, t, n, [(0, ZB), (L, ZB), (L, ez), (0, ez)]), ez, others, "long"))
    # end walls (across the ridge): pentagons
    for a_end, sgn in ((G.a0, -1), (G.a1, +1)):
        lo, hi = G.lo, G.hi
        if G.axis == "u":
            a, t, n = ((a_end, hi), (0, -1), (-1, 0)) if sgn < 0 else ((a_end, lo), (0, 1), (1, 0))
            s_of = (lambda c: hi - c) if sgn < 0 else (lambda c: c - lo)
        else:
            a, t, n = ((lo, a_end), (1, 0), (0, -1)) if sgn < 0 else ((hi, a_end), (-1, 0), (0, 1))
            s_of = (lambda c: c - lo) if sgn < 0 else (lambda c: hi - c)
        cs = [lo, G.g["c0"], hi]
        pts = sorted([(s_of(c), G.z(c)) for c in cs])
        ring = [(pts[0][0], ZB), (pts[-1][0], ZB), pts[-1], pts[1], pts[0]]
        ws.append((Wall(a, t, n, ring), min(G.z(lo), G.z(hi)), others, "end"))
    return ws


def dress(w, eave, kind, G, is_gable_end):
    L = max(s for s, _ in w.ring)
    mid = w.P(L / 2, 0)[:2]
    gz = ground_near(mid, w.n)
    rows = rows_for(eave, gz)
    k = int((L - 1.6) // 2.6)
    for i in range(max(k, 0)):
        c = L * (i + 0.5) / k
        p = w.P(c, 0)[:2]
        if covered(p, w.n, [o for o in SOLIDS.geoms] if hasattr(SOLIDS, "geoms") else [SOLIDS]):
            continue
        for z0, z1 in rows:
            window(w, c, 1.3, z0, z1)
    if is_gable_end:
        apex = max(z for _, z in w.ring)
        window(w, L / 2, 0.7, apex - 2.8, apex - 1.6, lights=1, head=0.35)


def street_pavilion(m_walls, G):
    """the street gable of a cross wing: oriel with crenellated top over an arched entrance"""
    for w, eave, others, kind in m_walls:
        if kind != "end" or w.n[1] > -0.5:
            continue
        L = max(s for s, _ in w.ring); c = L / 2
        gz = ground_near(w.P(c, 0)[:2], w.n)
        w.opening(c - 0.8, c + 0.8, gz + 0.6, gz + 2.9, head=0.5, depth=0.45, col=DOOR_C)
        ob0, ob1 = gz + 3.4, eave + 0.2
        w.reserved.append(box(c - 1.6, gz - 1, c + 1.6, ob1 + 1.0))

        def det(m, wall, c=c, gz=gz, ob0=ob0, ob1=ob1):
            wall.block(m, c - 1.25, c + 1.25, gz + 0.6, gz + 3.6, 0.15)              # door surround
            wall.block(m, c - 1.4, c + 1.4, ob0, ob1, 0.8, col=STONE)              # oriel
            for s in np.arange(c - 1.4, c + 1.4 - 0.4, 0.8):                       # crenellated top
                wall.block(m, s, s + 0.45, ob1, ob1 + 0.45, 0.8)
            wall.block(m, c - 1.4, c + 1.4, ob1 - 0.15, ob1, 0.85)
            f = wall.n * 0.82
            for zz0, zz1 in ((ob0 + 0.6, ob0 + 2.2), (ob0 + 3.4, ob0 + 5.0)):
                if zz1 < ob1 - 0.3:
                    a, b = wall.a + wall.t * (c - 1.1) + f, wall.a + wall.t * (c + 1.1) + f
                    m.quad((*a, zz0), (*b, zz0), (*b, zz1), (*a, zz1), GLASS_C, out=(float(wall.n[0]), float(wall.n[1]), 0))
            for k_, (lo_, hi_) in enumerate(((gz + 0.8, gz + 0.95), (gz + 0.5, gz + 0.65), (gz + 0.2, gz + 0.35))):
                pass
            for i in range(4):                                                    # steps up to the door
                d = 0.35 * (i + 1)
                wall.block(m, c - 1.2, c + 1.2, gz - 0.3, gz + 0.6 - 0.15 * i, d, col=LIME)
        w.extras.append(det)


def build(m):
    allwalls = []
    for G in VOLS:
        ws = walls_of(G)
        if G.name in ("cross1", "cross2"):
            street_pavilion(ws, G)
        for w, eave, others, kind in ws:
            dress(w, eave, kind, G, kind == "end")
        allwalls += ws
        # roof: two slopes with a small eave overhang, and the gable copings
        oh = EAVE_OH; s_lo, s_hi = G.lo - oh, G.hi + oh
        for (c_a, c_b) in ((s_lo, G.g["c0"]), (G.g["c0"], s_hi)):
            za, zb = G.z(c_a), G.z(c_b)
            P = G.P
            m.quad(P(G.a0 - 0.15, c_a, za), P(G.a1 + 0.15, c_a, za), P(G.a1 + 0.15, c_b, zb), P(G.a0 - 0.15, c_b, zb), SLATE, out=(0, 0, 1))
        for end in G.ends:
            a = G.a0 if end == "lo" else G.a1
            strip = (box(a - 0.25, G.lo - 0.15, a + 0.25, G.hi + 0.15) if G.axis == "u" else box(G.lo - 0.15, a - 0.25, G.hi + 0.15, a + 0.25))
            g2 = dict(G.g); g2["zr"] = G.g["zr"] + 0.35
            m.gable(strip, G.axis, g2, G.z(G.lo) - 0.6, roof=LIME, wall=LIME)
    for w, eave, others, kind in allwalls:
        w.build(m)
    # corner block, annex, front bays
    m.prism(ANNEX, ANNEX_Z, ZB, roof=ROOF, wall=STONE)
    m.prism(ANNEX.difference(ANNEX.buffer(-0.35, join_style="mitre")), ANNEX_Z + 0.6, ANNEX_Z - 0.1, roof=LIME, wall=STONE)
    for b in BAYS:
        m.prism(b, G_MAIN["zr"] - 6.3, ZB, roof=LIME, wall=STONE)
    for p, top in DORMERS:
        if STACK and p.intersects(STACK[0].buffer(0.5)):
            continue
        c = p.centroid
        host = max((G for G in VOLS if G.poly.contains(c)), key=lambda G: G.z(c.y if G.axis == "u" else c.x), default=None)
        if host is None:
            continue
        ax = "v" if host.axis == "u" else "u"
        u0, v0, u1, v1 = p.bounds
        wdt = (u1 - u0) if ax == "v" else (v1 - v0)
        g = {"c0": (u0 + u1) / 2 if ax == "v" else (v0 + v1) / 2, "zr": top, "s": 1.0}
        m.gable(p, ax, g, top - wdt / 2 - 1.5, roof=SLATE, wall=STONE)
    if STACK:
        m.prism(STACK[0], STACK[1], 12.0, roof=LIME, wall=STONE)
        m.prism(STACK[0].buffer(0.1, join_style="mitre"), STACK[1] - 0.15, STACK[1] - 0.5, roof=LIME, wall=LIME)
    for p, top in CHIMNEYS:
        m.prism(p, top, top - 4.0, roof=LIME, wall=STONE)
        m.prism(p.buffer(0.08, join_style="mitre"), top - 0.15, top - 0.45, roof=LIME, wall=LIME)


if __name__ == "__main__":
    for G in VOLS:
        print(G.name, G.g)
    print("stack", STACK and (STACK[0].bounds, STACK[1]), "dormers", len(DORMERS), "chimneys", len(CHIMNEYS))
    st = M.write(OUT, "campbell", build, check_region=SOLIDS)
    print({k: st[k] for k in ("triangles_full", "lidar_points_checked", "median_abs_m", "p90_abs_m", "rms_m",
                              "points_off_by_over_1m_pct", "height_max_m_above_base")})
