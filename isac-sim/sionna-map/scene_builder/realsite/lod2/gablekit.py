#!/usr/bin/env python3
# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0
"""gablekit.py - finishing for slate-roofed gable buildings (generalised from campbell_v4.py).

A building script sets: K.configure(model, vols, zb, street_n, extra_solids=[]) where vols are Gable
volumes fitted to the LiDAR (Gable.pav=True marks a cross wing whose street gable gets a canted bay
over an arched door with steps). K.build(m) then makes: slate roofs as exact planes with eaves,
fascias, verges, ridge caps; stone copings on the listed gable ends; every wall a stone skin with
real recessed windows; gabled dormers and chimney stacks detected from the LiDAR residual; a plinth.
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

GLASS_C, DOOR_C, REVEAL_C = (40, 47, 56), (58, 44, 34), (170, 168, 162)
RECESS, EAVE_OH = 0.25, 0.25
M = None; VOLS = []; ZB = -2.0; STREET_N = (0, -1); EXTRA = []; SOLIDS = None
DORMERS = []; CHIMNEYS = []; STREET_Z = 99.0; GMIN = -99.0


class Gable:
    def __init__(self, name, rect, axis, g, ends=("lo", "hi")):
        self.name, self.rect, self.axis, self.g, self.ends = name, rect, axis, g, ends
        self.pav = False
        u0, v0, u1, v1 = rect
        self.poly = box(u0, v0, u1, v1)
        self.lo, self.hi = (v0, v1) if axis == "u" else (u0, u1)        # across the ridge
        self.a0, self.a1 = (u0, u1) if axis == "u" else (v0, v1)        # along the ridge

    def z(self, c):
        g = self.g; s1 = g.get("s1", g.get("s")); s2 = g.get("s2", g.get("s"))
        return g["zr"] - (s1 * (g["c0"] - c) if c < g["c0"] else s2 * (c - g["c0"]))

    def P(self, a, c, z):
        return (a, c, z) if self.axis == "u" else (c, a, z)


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




def configure(model, vols, zb, street_n, extra_solids=(), skip_objects=None, gmin=-99.0):
    global M, VOLS, ZB, STREET_N, EXTRA, SOLIDS, DORMERS, CHIMNEYS, GMIN
    GMIN = gmin
    M, VOLS, ZB, STREET_N, EXTRA = model, list(vols), zb, tuple(street_n), list(extra_solids)
    SOLIDS = unary_union([G.poly for G in VOLS] + EXTRA)
    DORMERS, CHIMNEYS = roof_objects()
    if skip_objects is not None:
        DORMERS = [(p, t) for p, t in DORMERS if not p.intersects(skip_objects)]
        CHIMNEYS = [(p, t) for p, t in CHIMNEYS if not p.intersects(skip_objects)]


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
        zc = m.zclip
        self.ring = [(s, max(z, zc)) for s, z in self.ring]
        self.holes = [([(s, max(z, zc + 0.02)) for s, z in r], d, col) for r, d, col in self.holes]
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
            if col is None:                       # a passage right through: reveals only, no back panel
                continue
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
    return max(float(np.median(M.z[k])) if k.sum() > 3 else 0.0, GMIN)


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
    others = [o.poly for o in VOLS if o is not G] + EXTRA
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
    w.gz = gz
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


def canted_bay(m, origin, tv, nv, c, z0, z1, crenel=True, half=1.5, front=0.9, depth=0.8):
    """a three-sided bay on a wall: origin/tv along the wall, nv outward; centred at s = c"""
    o, tv, nv = np.array(origin, float), np.array(tv, float), np.array(nv, float)
    Q = lambda s, d: tuple(o + tv * s + nv * d)
    plan = Polygon([Q(c - half, -0.02), Q(c + half, -0.02), Q(c + front, depth), Q(c - front, depth)])
    m.prism(plan, z1, z0, roof=LIME, wall=STONE)
    m.prism(plan.buffer(0.08, join_style="mitre"), z0 + 0.25, z0 - 0.35, roof=LIME, wall=LIME)
    faces = [(Q(c - half, 0), Q(c - front, depth)), (Q(c - front, depth), Q(c + front, depth)), (Q(c + front, depth), Q(c + half, 0))]
    zz = z0 + 0.6
    while zz + 1.5 < z1 - 0.3:
        for a, b in faces:
            a, b = np.array(a), np.array(b); d = b - a; L = np.hypot(*d); tt = d / L; nn = np.array([tt[1], -tt[0]])
            if np.dot(nn, nv) < 0:
                nn = -nn
            p0 = a + tt * 0.15 + nn * 0.03; p1 = b - tt * 0.15 + nn * 0.03
            m.quad((*p0, zz), (*p1, zz), (*p1, zz + 1.5), (*p0, zz + 1.5), GLASS_C, out=(float(nn[0]), float(nn[1]), 0))
        zz += 3.2
    if crenel:
        for s in np.arange(c - front, c + front - 0.3, 0.6):
            m.prism(Polygon([Q(s, depth - 0.3), Q(s + 0.35, depth - 0.3), Q(s + 0.35, depth), Q(s, depth)]), z1 + 0.45, z1, roof=LIME, wall=STONE)


RAIL_C = (40, 40, 44)
PAVE_C = (206, 204, 198)


def bar(m, Pt, s, d0, z0, d1, z1, r=0.035):
    """a thin square bar between (s, d0, z0) and (s, d1, z1) in a wall frame, faces both ways"""
    A = [Pt(s - r, d0, z0 - r), Pt(s + r, d0, z0 - r), Pt(s + r, d0, z0 + r), Pt(s - r, d0, z0 + r)]
    B = [Pt(s - r, d1, z1 - r), Pt(s + r, d1, z1 - r), Pt(s + r, d1, z1 + r), Pt(s - r, d1, z1 + r)]
    for k in range(4):
        m.quad(A[k], A[(k + 1) % 4], B[(k + 1) % 4], B[k], RAIL_C)
        m.quad(A[k], B[k], B[(k + 1) % 4], A[(k + 1) % 4], RAIL_C)


def arched_door(w, c, gz, width=1.8, height=2.6, head=0.9, steps=5, rise=0.17, tread=0.30, land=1.1):
    gz = min(gz, STREET_Z)                                  # doors on the street stand on the pavement
    thr = gz + steps * rise                                   # threshold: the top of the landing
    w.opening(c - width / 2, c + width / 2, thr, thr + height, head=head, depth=0.45, col=DOOR_C)
    sw = width + 1.0                                          # stair width

    def det(m, wall):
        # stone frame round the door
        wall.block(m, c - width / 2 - 0.45, c - width / 2, thr, thr + height + head, 0.22)
        wall.block(m, c + width / 2, c + width / 2 + 0.45, thr, thr + height + head, 0.22)
        wall.block(m, c - width / 2 - 0.45, c + width / 2 + 0.45, thr + height + head, thr + height + head + 0.35, 0.25)
        # landing and the flight
        wall.block(m, c - sw / 2, c + sw / 2, ZB, thr, land, col=LIME, wall=LIME)
        for k in range(1, steps):
            wall.block(m, c - sw / 2, c + sw / 2, ZB, thr - k * rise, land + k * tread, col=LIME, wall=LIME)
        run = land + (steps - 1) * tread
        wall.block(m, c - sw / 2 - 0.4, c + sw / 2 + 0.4, ZB, gz + 0.12, run + 6.5, col=PAVE_C, wall=PAVE_C)
        wall.block(m, c - sw / 2 - 1.2, c + sw / 2 + 1.2, ZB, gz + 0.12, run + 1.2, col=PAVE_C, wall=PAVE_C)
        # cheek walls, stepping down with the flight
        for s0, s1 in ((c - sw / 2 - 0.35, c - sw / 2), (c + sw / 2, c + sw / 2 + 0.35)):
            wall.block(m, s0, s1, ZB, thr + 0.3, land, col=LIME, wall=STONE)
            wall.block(m, s0, s1, ZB, gz + 0.55, run + 0.1, col=LIME, wall=STONE)
        # handrails: a post at the landing edge and at the foot, a sloped rail between
        n3 = np.array(wall.n, float); t3 = np.array(wall.t, float); a3 = np.array(wall.a, float)
        Pt = lambda s, d, z: (*(a3 + t3 * s + n3 * d), z)
        for s in (c - sw / 2 + 0.2, c + sw / 2 - 0.2):
            for d, zb in ((land - 0.1, thr), ((land + run) / 2 - 0.1, (thr + gz + rise) / 2), (run - 0.1, gz + rise)):
                b0 = a3 + t3 * (s - 0.04) + n3 * (d - 0.04); b1 = b0 + t3 * 0.08; b2 = b1 + n3 * 0.08; b3 = b0 + n3 * 0.08
                m.prism(Polygon([tuple(b0), tuple(b1), tuple(b2), tuple(b3)]), zb + 0.95, zb, roof=RAIL_C, wall=RAIL_C)
            z_top, z_bot = thr + 0.95, gz + rise + 0.95
            # the rail: a 6 cm bar, level along the landing, then down the flight
            for (d0, z0), (d1, z1) in (((0.3, z_top), (land - 0.1, z_top)), ((land - 0.1, z_top), (run - 0.1, z_bot))):
                bar(m, Pt, s, d0, z0, d1, z1)
    w.extras.append(det)


def street_pavilion(m_walls, G):
    """the street gable of a cross wing: a canted bay over an arched entrance, pinnacles on its shoulders"""
    for w, eave, others, kind in m_walls:
        if kind != "end" or float(np.dot(w.n, STREET_N)) < 0.5:
            continue
        L = max(s for s, _ in w.ring); c = L / 2
        gz = ground_near(w.P(c, 0)[:2], w.n)
        arched_door(w, c, gz)
        ob0, ob1 = gz + 5.1, eave + 0.3
        w.reserved.append(box(c - 1.7, gz - 1, c + 1.7, ob1 + 1.0))

        def det(m, wall, c=c, ob0=ob0, ob1=ob1, eave=eave, L=L):
            canted_bay(m, wall.a, wall.t, wall.n, c, ob0, ob1)
            for s in (0.0, L - 0.7):
                a = wall.a + wall.t * s; b = a + wall.t * 0.7; nn = wall.n * 0.25
                pin = Polygon([tuple(a - wall.n * 0.45), tuple(b - wall.n * 0.45), tuple(b + nn), tuple(a + nn)])
                m.prism(pin, eave + 1.3, eave - 0.6, roof=LIME, wall=STONE)
                m.prism(pin.buffer(0.06, join_style="mitre"), eave + 1.45, eave + 1.3, roof=LIME, wall=LIME)
        w.extras.append(det)


def corner_door(m_walls):
    for w, eave, others, kind in m_walls:
        if kind == "end" and float(np.dot(w.n, STREET_N)) > 0.5:
            L = max(s for s, _ in w.ring); c = L / 2
            arched_door(w, c, ground_near(w.P(c, 0)[:2], w.n), width=2.0, height=2.8, head=1.0)




FASCIA_C, RIDGE_C, PLINTH_C = (196, 190, 176), (78, 82, 92), (150, 148, 142)
OH = 0.35


def host_of(c):
    hs = [G for G in VOLS if G.poly.contains(c)]
    return max(hs, key=lambda G: G.z(c.y if G.axis == "u" else c.x)) if hs else None


def dormer(m, p, top):
    c = p.centroid; H = host_of(c)
    if H is None:
        return
    u0, v0, u1, v1 = p.bounds
    a_c = (u0 + u1) / 2 if H.axis == "u" else (v0 + v1) / 2           # along the host ridge
    ext = (u1 - u0) if H.axis == "u" else (v1 - v0)
    W = min(max(ext - 0.3, 1.6), 3.0)
    cc = c.y if H.axis == "u" else c.x
    side = -1 if cc < H.g["c0"] else 1
    top = min(top, H.g["zr"] - 0.4)
    wall_c = H.lo if side < 0 else H.hi
    c_f = wall_c - side * 0.9                                          # dormer face, 0.9 m in from the wall
    s = H.g.get("s1", 1.0) if side < 0 else H.g.get("s2", 1.0)
    c_t = H.g["c0"] + side * (H.g["zr"] - top) / max(s, 0.3)            # where the host roof reaches its top
    c_back = c_t - side * 0.3
    if (c_back - c_f) * side >= -0.5:
        return
    lo_c, hi_c = sorted((c_f, c_back))
    rect = box(a_c - W / 2, lo_c, a_c + W / 2, hi_c) if H.axis == "u" else box(lo_c, a_c - W / 2, hi_c, a_c + W / 2)
    ax = "v" if H.axis == "u" else "u"
    m.gable(rect, ax, {"c0": a_c, "zr": top, "s": 1.0}, H.z(c_f) - 0.3, roof=SLATE, wall=STONE)
    eave = top - W / 2
    z0 = H.z(c_f) + 0.25; z1 = eave - 0.12
    if z1 - z0 > 0.4:
        nrm = (0, side, 0) if H.axis == "u" else (side, 0, 0)
        f = c_f + side * 0.03; ww = W * 0.3
        P = (lambda a, z: (a, f, z)) if H.axis == "u" else (lambda a, z: (f, a, z))
        m.quad(P(a_c - ww - 0.1, z0 - 0.1), P(a_c + ww + 0.1, z0 - 0.1), P(a_c + ww + 0.1, z1 + 0.05), P(a_c - ww - 0.1, z1 + 0.05), LIME, out=nrm)
        f2 = c_f + side * 0.05
        P2 = (lambda a, z: (a, f2, z)) if H.axis == "u" else (lambda a, z: (f2, a, z))
        m.quad(P2(a_c - ww, z0), P2(a_c + ww, z0), P2(a_c + ww, z1), P2(a_c - ww, z1), GLASS_C, out=nrm)


def chimney(m, p, top, base):
    u0, v0, u1, v1 = p.bounds
    cx, cy = (u0 + u1) / 2, (v0 + v1) / 2
    w, d = max(u1 - u0, 0.8), max(v1 - v0, 0.8)
    shaft = box(cx - w / 2, cy - d / 2, cx + w / 2, cy + d / 2)
    m.prism(shaft, top - 0.3, base, roof=LIME, wall=STONE)
    m.prism(shaft.buffer(0.12, join_style="mitre"), top, top - 0.3, roof=LIME, wall=LIME)


def roof(m, G):
    P = G.P; a0, a1 = G.a0 - 0.15, G.a1 + 0.15
    s_lo, s_hi = G.lo - OH, G.hi + OH
    for (c_a, c_b) in ((s_lo, G.g["c0"]), (G.g["c0"], s_hi)):
        za, zb = G.z(c_a), G.z(c_b)
        m.quad(P(a0, c_a, za), P(a1, c_a, za), P(a1, c_b, zb), P(a0, c_b, zb), SLATE, out=(0, 0, 1))
        # verges: the slab's thickness at both gable ends
        for a, sg in ((a0, -1), (a1, 1)):
            o = P(sg, 0, 0); o = (o[0] - P(0, 0, 0)[0], o[1] - P(0, 0, 0)[1], 0)
            m.quad(P(a, c_a, za - 0.18), P(a, c_b, zb - 0.18), P(a, c_b, zb), P(a, c_a, za), FASCIA_C, out=o)
    # fascias and soffits along both eaves
    for c, sg in ((s_lo, -1), (s_hi, 1)):
        z = G.z(c); cw = G.lo if sg < 0 else G.hi
        o = P(0, sg, 0); o = (o[0] - P(0, 0, 0)[0], o[1] - P(0, 0, 0)[1], 0)
        m.quad(P(a0, c, z - 0.25), P(a1, c, z - 0.25), P(a1, c, z), P(a0, c, z), FASCIA_C, out=o)
        m.quad(P(a0, cw, G.z(cw) - 0.25), P(a1, cw, G.z(cw) - 0.25), P(a1, c, z - 0.25), P(a0, c, z - 0.25), FASCIA_C, out=(0, 0, -1))
    # ridge cap
    c0, zr = G.g["c0"], G.g["zr"]
    for sg in (-1, 1):
        cc = c0 + sg * 0.18; zz = G.z(cc) + 0.06
        o = P(0, sg, 0); o = (o[0] - P(0, 0, 0)[0], o[1] - P(0, 0, 0)[1], 1)
        m.quad(P(G.a0, cc, zz), P(G.a1, cc, zz), P(G.a1, c0, zr + 0.14), P(G.a0, c0, zr + 0.14), RIDGE_C, out=o)



def build(m, after_walls=None, corner=()):
    allwalls = []
    for G in VOLS:
        ws = walls_of(G)
        if G.pav:
            street_pavilion(ws, G)
        if G.name in corner:
            corner_door(ws)
        for w, eave, others, kind in ws:
            dress(w, eave, kind, G, kind == "end")
        allwalls += ws
        roof(m, G)
        for end in G.ends:
            a = G.a0 if end == "lo" else G.a1
            strip = (box(a - 0.25, G.lo - 0.2, a + 0.25, G.hi + 0.2) if G.axis == "u" else box(G.lo - 0.2, a - 0.25, G.hi + 0.2, a + 0.25))
            g2 = dict(G.g); g2["zr"] = G.g["zr"] + 0.3
            m.gable(strip, G.axis, g2, G.z(G.lo) - 0.6, roof=LIME, wall=LIME)
    if after_walls:
        after_walls(allwalls)
    for w, eave, others, kind in allwalls:
        w.build(m)
        L = max(s for s, _ in w.ring)
        gz = getattr(w, "gz", 0.0)
        w.block(m, 0, L, ZB, gz + 0.9, 0.10, col=PLINTH_C)
    for p, top in DORMERS:
        dormer(m, p, top)
    for p, top in CHIMNEYS:
        H = host_of(p.centroid)
        base = (H.z(p.centroid.y if H.axis == "u" else p.centroid.x) - 1.0) if H else top - 3.0
        chimney(m, p, top, base)
