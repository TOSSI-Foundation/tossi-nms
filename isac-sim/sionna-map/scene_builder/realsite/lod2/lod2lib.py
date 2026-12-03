# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0

"""lod2lib.py - shared pieces for modelling a building from its LiDAR, in the building's own axes.

What gym_v1.py did inline, made reusable: a Model holds one building's points (u along its long
side, v across, z metres above G0 = median ground round it), its surveyed outline in those axes,
and the triangles built so far. Building scripts (patton_v1.py, williams_v1.py) hold only what was
measured for that building and call:

  prism(poly, top, z0)          vertical walls round a polygon, a flat top
  prism_fz(poly, fz, z0)        the same with a top that varies along u or v (fz(u, v) linear
                                within each piece - split_by() cuts a polygon at the break lines)
  measured_parapets(...)        parapets read off the LiDAR along every outline edge, in chunks
  profile(axis, ...)            a roof's height along one axis, averaged across the other
  detect_units(...)             rooftop units: single-return cells standing on a known roof
  write(out, stem, build)       map mesh (cut at the ground level), full mesh, scene .ply, and the
                                fit: the model's top under every hard return inside the outline
"""
import json, math, os, struct
import numpy as np
import shapely
import shapely.geometry
from shapely.geometry import shape, box, Polygon, LineString
from shapely.affinity import translate, rotate
from shapely.ops import unary_union, split
from shapely.geometry.polygon import orient
from scipy import ndimage as ndi
import mapbox_earcut as earcut

STONE = (190, 188, 182); ROOF = (150, 152, 156); LIME = (214, 206, 186); UNIT = (128, 132, 138)
SLATE = (96, 100, 108); GLASS = (118, 138, 150)


class Model:
    def __init__(self, work):
        self.work = work
        P = dict(np.load(f"{work}/points.npz")); A = json.load(open(f"{work}/axes.json"))
        F = json.load(open(f"{work}/footprint.json"))
        self.A = A; self.ang = math.radians(A["angle_deg"]); self.cx, self.cy = A["centre_utm"]; self.G = A["ground_m"]
        c, s = math.cos(-self.ang), math.sin(-self.ang)
        self.u = (P["x"] - self.cx) * c - (P["y"] - self.cy) * s
        self.v = (P["x"] - self.cx) * s + (P["y"] - self.cy) * c
        self.z = P["z"] - self.G
        self.cls, self.rn, self.nr = P["cls"], P["rn"], P["nr"]
        self.hard = (self.cls == 1) & (self.nr == 1)
        self.outline = rotate(translate(shape(F["footprint"]), -self.cx, -self.cy), -A["angle_deg"], origin=(0, 0))
        self.T = []; self.zclip = -1e9

    # ---------------------------------------------------------------- triangles ---
    def tri(self, a, b, c, col, out=None):
        if out is not None:
            n = np.cross(np.subtract(b, a), np.subtract(c, a))
            if float(np.dot(n, out)) < 0:
                b, c = c, b
        self.T.append((a, b, c, col))

    def quad(self, a, b, c, d, col, out=None):
        self.tri(a, b, c, col, out); self.tri(a, c, d, col, out)

    def prism_fz(self, poly, fz, z0, roof=ROOF, wall=STONE):
        """walls from z0 up to fz(u, v) at each vertex, top triangulated at fz; fz must be linear
        over each polygon (split it at the profile's break lines first)"""
        z0 = max(z0, self.zclip)
        for pg in getattr(poly, "geoms", [poly]):
            if pg.geom_type != "Polygon" or pg.area < 0.02:
                continue
            pg = orient(pg, 1.0)
            rings = [list(pg.exterior.coords)[:-1]] + [list(r.coords)[:-1] for r in pg.interiors]
            for ring in rings:
                n = len(ring)
                for k in range(n):
                    (ua, va), (ub, vb) = ring[k], ring[(k + 1) % n]
                    za, zb = fz(ua, va), fz(ub, vb)
                    if za <= z0 and zb <= z0:
                        continue
                    self.quad((ua, va, z0), (ub, vb, z0), (ub, vb, max(zb, z0)), (ua, va, max(za, z0)), wall,
                              out=(vb - va, -(ub - ua), 0.0))
            verts = np.array([q for r in rings for q in r], float)
            ends = np.cumsum([len(r) for r in rings]).astype(np.uint32)
            for i, j, k in earcut.triangulate_float64(verts, ends).reshape(-1, 3):
                p = [(verts[q][0], verts[q][1], max(fz(*verts[q]), z0)) for q in (i, j, k)]
                self.tri(*p, roof, out=(0, 0, 1))

    def prism(self, poly, top, z0, roof=ROOF, wall=STONE):
        if top > max(z0, self.zclip) and not poly.is_empty:
            self.prism_fz(poly, lambda u, v: top, z0, roof, wall)

    # ---------------------------------------------------------------- geometry ---
    @staticmethod
    def split_by(poly, axis, cuts):
        """cut a polygon at lines u = c (axis 'u') or v = c (axis 'v')"""
        pieces = [poly]
        for c in cuts:
            line = LineString([(c, -1e4), (c, 1e4)]) if axis == "u" else LineString([(-1e4, c), (1e4, c)])
            nxt = []
            for p in pieces:
                for g in getattr(p, "geoms", [p]):
                    try:
                        nxt.extend(split(g, line).geoms)
                    except Exception:
                        nxt.append(g)
            pieces = nxt
        return [p for p in pieces if p.area > 1e-4]

    def prism_profile(self, poly, axis, prof, z0, roof=ROOF, wall=STONE):
        """a roof whose height follows prof [(a, z), ...] along axis, over any polygon"""
        A = np.array([p[0] for p in prof]); Z = np.array([p[1] for p in prof])
        fz = (lambda u, v: float(np.interp(u, A, Z))) if axis == "u" else (lambda u, v: float(np.interp(v, A, Z)))
        for piece in self.split_by(poly, axis, list(A)):
            self.prism_fz(piece, fz, z0, roof, wall)

    @staticmethod
    def band_inside(poly, a, b, t):
        """the strip of width t just inside the segment a->b of a CCW polygon, clipped to it"""
        a = np.asarray(a, float); b = np.asarray(b, float)
        d = (b - a) / np.linalg.norm(b - a); n_in = np.array([-d[1], d[0]])
        q = Polygon([a, b, b + n_in * t, a + n_in * t])
        return q.intersection(poly)

    # ------------------------------------------------------------- hip roofs ---
    @staticmethod
    def segs_of(poly):
        pg = orient(poly, 1.0)
        out = []
        for ring in [pg.exterior] + list(pg.interiors):
            co = np.array(ring.coords)
            out += [(co[k], co[k + 1]) for k in range(len(co) - 1) if np.linalg.norm(co[k + 1] - co[k]) > 1e-6]
        return out

    @staticmethod
    def dist_to(segs, P):
        """distance of points P (n, 2) to the nearest of segs"""
        D = np.full(len(P), np.inf)
        for a, b in segs:
            ab = b - a; t = np.clip(((P - a) @ ab) / (ab @ ab), 0, 1)
            D = np.minimum(D, np.hypot(*(P - (a + t[:, None] * ab)).T))
        return D

    def dist_profile(self, poly, step=0.5, tol=0.05, dmax=None, exclude=None, metric="linf"):
        """roof height of the hard returns inside poly against their distance from its outline:
        median per bin, simplified to break points within tol - [(d, z), ...] from d = 0"""
        m = self.hard & shapely.contains_xy(poly, self.u, self.v) & (self.z > 2)
        if exclude is not None:
            m &= ~shapely.contains_xy(exclude, self.u, self.v)
        P = np.c_[self.u[m], self.v[m]]; Z = self.z[m]
        D = self.linf_field(poly)(P[:, 0], P[:, 1]) if metric == "linf" else self.dist_to(self.segs_of(poly), P)
        top = dmax if dmax is not None else D.max()
        pts = []
        for x in np.arange(0, top, step):
            k = (D >= x) & (D < x + step)
            if k.sum() >= 8: pts.append((x + step / 2, float(np.median(Z[k]))))
        def dp(p):
            if len(p) < 3: return p
            (x0, y0), (x1, y1) = p[0], p[-1]
            dmx, im = 0, 0
            for i in range(1, len(p) - 1):
                y = y0 + (y1 - y0) * (p[i][0] - x0) / (x1 - x0)
                if abs(p[i][1] - y) > dmx: dmx, im = abs(p[i][1] - y), i
            return dp(p[:im + 1])[:-1] + dp(p[im:]) if dmx > tol else [p[0], p[-1]]
        s = dp(pts)
        # extend the first piece back to the wall (d = 0) along its own slope
        (x0, z0), (x1, z1) = s[0], s[1]
        s[0] = (0.0, z0 - (z1 - z0) / (x1 - x0) * x0)
        return [(round(x, 2), round(z, 2)) for x, z in s]

    def roof_field(self, poly, fz, z0, step=0.5, roof=SLATE, wall=STONE):
        """a roof given as a height function fz(u, v) over poly (e.g. a hip: fz from the distance to
        the outline), as a triangulated field: interior grid every step plus the outline densified to
        step, Delaunay, triangles kept inside. Walls from z0 to the roof along the outline."""
        from scipy.spatial import Delaunay
        z0 = max(z0, self.zclip)
        for pg in getattr(poly, "geoms", [poly]):
            if pg.geom_type != "Polygon" or pg.area < 0.05: continue
            pg = orient(pg, 1.0)
            bpts = []
            for ring in [pg.exterior] + list(pg.interiors):
                co = np.array(ring.coords)
                ring_pts = []
                for k in range(len(co) - 1):
                    a, b = co[k], co[k + 1]; n = max(1, int(np.ceil(np.linalg.norm(b - a) / step)))
                    for i in range(n): ring_pts.append(a + (b - a) * i / n)
                bpts += ring_pts
                rp = ring_pts + [ring_pts[0]]
                for i in range(len(rp) - 1):
                    (ua, va), (ub, vb) = rp[i], rp[i + 1]
                    za, zb = fz(ua, va), fz(ub, vb)
                    self.quad((ua, va, z0), (ub, vb, z0), (ub, vb, za), (ua, va, za), wall, out=(vb - va, -(ub - ua), 0.0))
            u0, v0, u1, v1 = pg.bounds
            GU, GV = np.meshgrid(np.arange(u0 + step / 2, u1, step), np.arange(v0 + step / 2, v1, step))
            g = np.c_[GU.ravel(), GV.ravel()]
            g = g[shapely.contains_xy(pg.buffer(-step * 0.3), g[:, 0], g[:, 1])]
            pts = np.vstack([np.array(bpts), g]) if len(g) else np.array(bpts)
            tri = Delaunay(pts)
            c = pts[tri.simplices].mean(1)
            keep = shapely.contains_xy(pg, c[:, 0], c[:, 1])
            for t in tri.simplices[keep]:
                p3 = [(pts[q][0], pts[q][1], fz(pts[q][0], pts[q][1])) for q in t]
                self.tri(*p3, roof, out=(0, 0, 1))

    @staticmethod
    def linf_field(poly, res=0.1):
        """distance in from poly's outline in the L-infinity sense, on a res grid in the building axes:
        for an outline whose walls run along the axes this is exactly the height field of an
        equal-pitch hip roof (its straight skeleton) - hips and valleys run at 45 degrees, where a
        plain Euclidean distance would round every inside corner into a cone. Returns sample(u, v)."""
        u0, v0, u1, v1 = poly.bounds
        nu, nv = int((u1 - u0) / res) + 3, int((v1 - v0) / res) + 3
        GU, GV = np.meshgrid(u0 - res + (np.arange(nu) + 0.5) * res, v0 - res + (np.arange(nv) + 0.5) * res)
        inside = shapely.contains_xy(poly, GU, GV)
        D = ndi.distance_transform_cdt(inside, metric="chessboard").astype(float) * res - res / 2
        D[~inside] = 0
        def sample(u, v):
            fx = np.clip((np.asarray(u) - (u0 - res)) / res - 0.5, 0, nu - 1.001); fy = np.clip((np.asarray(v) - (v0 - res)) / res - 0.5, 0, nv - 1.001)
            i = fx.astype(int); j = fy.astype(int); a = fx - i; b = fy - j
            return np.maximum(0, D[j, i] * (1 - a) * (1 - b) + D[j, i + 1] * a * (1 - b) + D[j + 1, i] * (1 - a) * b + D[j + 1, i + 1] * a * b)
        return sample

    def hip_fz(self, poly, prof, metric="linf"):
        """fz(u, v) = prof (d -> z, piecewise linear) of the distance from poly's outline"""
        D = np.array([p[0] for p in prof]); Zp = np.array([p[1] for p in prof])
        if metric == "linf":
            smp = self.linf_field(poly)
            return lambda u, v: float(np.interp(smp(u, v), D, Zp))
        segs = self.segs_of(poly)
        return lambda u, v: float(np.interp(self.dist_to(segs, np.array([[u, v]]))[0], D, Zp))

    def attachments(self, outline, band=4.0, hmin=2.5, ground=0.0, min_cells=4):
        """structures against the outside of the outline that the survey outline leaves out (porches,
        stair towers, canopies): single-return cells within band of it, hmin above the ground,
        grown into regions of one height and kept to their own cells"""
        ring = outline.buffer(band, join_style="mitre").difference(outline)
        return self.detect_units(ring, ground, hmin=hmin, hmax=30, shape="cells", min_cells=min_cells)

    def register_outline(self, poly, zroof, zlow=4.0, span=2.5, step=0.1, band=3.0):
        """the shift (du, dv) that best seats an outline on the LiDAR: roof-height hard returns (z >
        zroof) inside it count for, those in a band just outside it and low returns (z < zlow)
        inside it count against. Returns (shifted polygon, du, dv, score at 0, best score)."""
        roofp = self.hard & (self.z > zroof); lowp = (self.z < zlow) & (self.cls != 7)
        Ru, Rv = self.u[roofp], self.v[roofp]; Lu, Lv = self.u[lowp], self.v[lowp]
        ring = poly.buffer(band, join_style="mitre").difference(poly)
        def score(du, dv):
            return (shapely.contains_xy(poly, Ru - du, Rv - dv).sum() - shapely.contains_xy(ring, Ru - du, Rv - dv).sum()
                    - shapely.contains_xy(poly.buffer(-0.5, join_style="mitre"), Lu - du, Lv - dv).sum())
        s0 = score(0, 0); best = (s0, 0.0, 0.0)
        for du in np.arange(-span, span + 1e-9, step):
            for dv in np.arange(-span, span + 1e-9, step):
                sc = score(du, dv)
                if sc > best[0]: best = (sc, round(float(du), 2), round(float(dv), 2))
        return translate(poly, best[1], best[2]), best[1], best[2], int(s0), int(best[0])

    def seg_levels(self, levels, outline=None):
        """flat roof levels from bldg_seg.py's regions: levels = {region id: height}. Every other cell
        of the outline goes to the nearest listed region (features on a roof stand on it), and each
        level becomes the union of its cells, clipped to the outline. Returns {height: polygon}."""
        S = np.load(f"{self.work}/seg.npz"); LAB = S["lab"]; U0, V0, C = float(S["U0"]), float(S["V0"]), float(S["CELL"])
        isb = np.isin(LAB, list(levels))
        _, (ri, rj) = ndi.distance_transform_edt(~isb, return_indices=True)
        BL = LAB[ri, rj]
        out = {}
        for r, z in levels.items():
            mask = BL == r; bxs = []
            for j in range(mask.shape[0]):
                row = mask[j]; i = 0
                while i < len(row):
                    if row[i]:
                        k = i
                        while k + 1 < len(row) and row[k + 1]: k += 1
                        bxs.append(box(U0 + i * C, V0 + j * C, U0 + (k + 1) * C, V0 + (j + 1) * C)); i = k + 1
                    else:
                        i += 1
            poly = unary_union(bxs).simplify(0.01).intersection(outline if outline is not None else self.outline)
            out[z] = unary_union([out[z], poly]) if z in out else poly
        return out

    def seg_planes(self, min_area=8.0, flat_slope=0.03, outline=None, max_slope=0.6, min_inliers=0.6):
        """every bldg_seg.py region of at least min_area m2 as a robust plane fitted to its hard
        returns: flat (its median) when the slope is under flat_slope, else tilted. Smaller regions go
        to the nearest kept one. A tilted plane is kept only when its slope is under max_slope and at
        least min_inliers of the region's returns lie within 0.25 m of it. Returns [(polygon, fz, desc)]
        - for roofs too varied for hand-read features; each plane is the data's, not a chosen shape."""
        S = np.load(f"{self.work}/seg.npz"); LAB = S["lab"]; U0, V0, C = float(S["U0"]), float(S["V0"]), float(S["CELL"])
        ids, cnt = np.unique(LAB[LAB > 0], return_counts=True)
        keep = [int(i) for i, n in zip(ids, cnt) if n * C * C >= min_area]
        isb = np.isin(LAB, keep)
        _, (ri, rj) = ndi.distance_transform_edt(~isb, return_indices=True)
        BL = LAB[ri, rj]
        iu = ((self.u - U0) / C).astype(int); iv = ((self.v - V0) / C).astype(int)
        ok = (iu >= 0) & (iv >= 0) & (iu < LAB.shape[1]) & (iv < LAB.shape[0])
        lab_pt = np.zeros(len(self.u), int); lab_pt[ok] = BL[iv[ok], iu[ok]]
        out = []
        for r in keep:
            mask = BL == r; bxs = []
            for j in range(mask.shape[0]):
                row = mask[j]; i = 0
                while i < len(row):
                    if row[i]:
                        k = i
                        while k + 1 < len(row) and row[k + 1]: k += 1
                        bxs.append(box(U0 + i * C, V0 + j * C, U0 + (k + 1) * C, V0 + (j + 1) * C)); i = k + 1
                    else:
                        i += 1
            poly = unary_union(bxs).simplify(0.01).intersection(outline if outline is not None else self.outline)
            if poly.is_empty: continue
            m = self.hard & (lab_pt == r) & (self.z > 1.0)
            if m.sum() < 6: continue
            zz = self.z[m]; med = float(np.median(zz))
            X = np.c_[self.u[m], self.v[m], np.ones(m.sum())]; k = np.abs(zz - med) < 1.5
            c = np.array([0.0, 0.0, med])
            if k.sum() >= 6:
                c, *_ = np.linalg.lstsq(X[k], zz[k], rcond=None)
                for _ in range(4):
                    k = np.abs(zz - X @ c) < 0.25
                    if k.sum() < 6: break
                    c, *_ = np.linalg.lstsq(X[k], zz[k], rcond=None)
            slope = np.hypot(c[0], c[1])
            inl = float(np.mean(np.abs(zz - X @ c) < 0.25))
            # a tilted plane only where it is a plausible roof and most of the region's returns sit on
            # it; otherwise (thin strips along a step, where a fit latches onto the jump) flat
            if slope < flat_slope or slope > max_slope or inl < min_inliers:
                zf = float(np.median(zz[np.abs(zz - med) < 0.5])) if (np.abs(zz - med) < 0.5).sum() else med
                out.append((poly, (lambda zf: lambda u, v: zf)(zf), f"flat {zf:.2f}"))
            else:
                out.append((poly, (lambda c: lambda u, v: float(c[2] + c[0] * u + c[1] * v))(c.copy()), f"plane {c[2]:.2f}{c[0]:+.3f}u{c[1]:+.3f}v"))
        return out

    @staticmethod
    def screen(u0, u1, v0, v1, t=0.3):
        """four walls of thickness t centred on measured lines u0, u1, v0, v1"""
        h = t / 2
        return unary_union([box(u0 - h, v0 - h, u1 + h, v0 + h), box(u0 - h, v1 - h, u1 + h, v1 + h),
                            box(u0 - h, v0 - h, u0 + h, v1 + h), box(u1 - h, v0 - h, u1 + h, v1 + h)])

    def fit_gable(self, rect, ridge_axis, exclude=None, zmin=5.0, band=None):
        """a gable over rect (u0, v0, u1, v1) with its ridge along ridge_axis ('u' or 'v'): the ridge
        position c0 across it, ridge height zr and pitch s (rise per metre) of z = zr - s |c - c0|,
        fitted robustly to the hard returns inside rect (minus exclude). c0 is searched over the
        middle 60 % of the span in 5 cm steps. Returns dict(c0, zr, s, n, inliers, rms)."""
        u0, v0, u1, v1 = rect
        m = self.hard & (self.u > u0) & (self.u < u1) & (self.v > v0) & (self.v < v1) & (self.z > zmin)
        if exclude is not None:
            m &= ~shapely.contains_xy(exclude, self.u, self.v)
        c = self.v[m] if ridge_axis == "u" else self.u[m]; z = self.z[m]
        lo, hi = (v0, v1) if ridge_axis == "u" else (u0, u1)
        best = None
        for c0 in np.arange(lo + 0.2 * (hi - lo), hi - 0.2 * (hi - lo), 0.05):
            A = np.c_[np.ones(len(c)), -np.abs(c - c0)]
            k = np.ones(len(c), bool)
            for _ in range(4):
                coef, *_ = np.linalg.lstsq(A[k], z[k], rcond=None)
                r = z - A @ coef; k = np.abs(r) < 0.35
            sc = np.sum(np.minimum(np.abs(r), 0.35))
            if best is None or sc < best[0]:
                best = (sc, c0, coef, float(np.mean(k)), float(np.sqrt(np.mean(r[k] ** 2))))
        _, c0, coef, inl, rms = best
        return {"c0": round(float(c0), 2), "zr": round(float(coef[0]), 2), "s": round(float(coef[1]), 3),
                "n": int(m.sum()), "inliers": round(inl, 2), "rms": round(rms, 3)}

    def fit_gable2(self, rect, ridge_axis, exclude=None, zmin=5.0):
        """as fit_gable, but each side of the ridge its own pitch: z = zr - s1 (c0 - c) for c < c0 and
        zr - s2 (c - c0) beyond. Returns dict(c0, zr, s1, s2, n, inliers, rms)."""
        u0, v0, u1, v1 = rect
        m = self.hard & (self.u > u0) & (self.u < u1) & (self.v > v0) & (self.v < v1) & (self.z > zmin)
        if exclude is not None:
            m &= ~shapely.contains_xy(exclude, self.u, self.v)
        c = self.v[m] if ridge_axis == "u" else self.u[m]; z = self.z[m]
        lo, hi = (v0, v1) if ridge_axis == "u" else (u0, u1)
        best = None
        for c0 in np.arange(lo + 0.2 * (hi - lo), hi - 0.2 * (hi - lo), 0.05):
            A = np.c_[np.ones(len(c)), -np.clip(c0 - c, 0, None), -np.clip(c - c0, 0, None)]
            k = np.ones(len(c), bool)
            for _ in range(4):
                coef, *_ = np.linalg.lstsq(A[k], z[k], rcond=None)
                r = z - A @ coef; k = np.abs(r) < 0.35
            sc = np.sum(np.minimum(np.abs(r), 0.35))
            if best is None or sc < best[0]:
                best = (sc, c0, coef, float(np.mean(k)), float(np.sqrt(np.mean(r[k] ** 2))))
        _, c0, coef, inl, rms = best
        return {"c0": round(float(c0), 2), "zr": round(float(coef[0]), 2), "s1": round(float(coef[1]), 3), "s2": round(float(coef[2]), 3),
                "n": int(m.sum()), "inliers": round(inl, 2), "rms": round(rms, 3)}

    def gable(self, poly, ridge_axis, g, z0, roof=SLATE, wall=STONE):
        """a gable solid over poly from fit_gable's g: ridge along ridge_axis, gable-end walls rising to it"""
        lo, hi = (poly.bounds[1], poly.bounds[3]) if ridge_axis == "u" else (poly.bounds[0], poly.bounds[2])
        s1, s2 = g.get("s1", g.get("s")), g.get("s2", g.get("s"))
        prof = [(lo - 0.01, g["zr"] - s1 * (g["c0"] - lo + 0.01)), (g["c0"], g["zr"]), (hi + 0.01, g["zr"] - s2 * (hi + 0.01 - g["c0"]))]
        self.prism_profile(poly, "v" if ridge_axis == "u" else "u", prof, z0, roof, wall)

    def add_mesh(self, V_utm_rel, F, anchor_utm, base_navd88, roof=ROOF, wall=STONE):
        """bring in a triangle mesh made elsewhere (lod2.py: metres from anchor_utm, x east, y north,
        z from base_navd88) - into the building axes and heights, every face oriented (roofs up,
        walls outward of the outline), and clamped at zclip for the map's cut."""
        c, s_ = math.cos(-self.ang), math.sin(-self.ang)
        X = V_utm_rel[:, 0] + anchor_utm[0] - self.cx; Y = V_utm_rel[:, 1] + anchor_utm[1] - self.cy
        U = X * c - Y * s_; Vv = X * s_ + Y * c; Z = V_utm_rel[:, 2] + base_navd88 - self.G
        Z = np.maximum(Z, self.zclip)
        for f in F:
            p = [(float(U[q]), float(Vv[q]), float(Z[q])) for q in f]
            n = np.cross(np.subtract(p[1], p[0]), np.subtract(p[2], p[0]))
            if np.linalg.norm(n) < 1e-9: continue
            n = n / np.linalg.norm(n)
            if abs(n[2]) > 0.2:
                self.tri(*p, roof, out=(0, 0, 1))
            else:
                cu = sum(q[0] for q in p) / 3; cv = sum(q[1] for q in p) / 3
                outside = not self.outline.buffer(-0.01).contains(shapely.geometry.Point(cu + n[0] * 0.3, cv + n[1] * 0.3))
                self.tri(*p, wall, out=tuple(n) if outside else tuple(-n))

    # ------------------------------------------------------------ measurements ---
    def roof_level_near(self, a, b, n_in, lo=2.0, hi=5.0):
        du, dv = self.u - a[0], self.v - a[1]
        L = np.linalg.norm(b - a); d = (b - a) / L
        along = du * d[0] + dv * d[1]; inn = du * n_in[0] + dv * n_in[1]
        m = self.hard & (self.z > 2) & (along > 0) & (along < L) & (inn > lo) & (inn < hi)
        return float(np.median(self.z[m])) if m.sum() >= 5 else None

    def measured_parapets(self, outline, chunk=2.0, min_rise=0.3, max_rise=3.0, merge=0.15, skip=None):
        """parapets along every edge of outline, measured in chunks: (strip polygon, top, roof below).
        A chunk's top is the 90th percentile of hard returns within 1.5 m inside the edge that stand
        min_rise above the roof 2-5 m in; thickness, the inward 0.25 m bins where those are >= 1/3.
        Consecutive chunks within merge of each other become one run; skip: geometry to leave out."""
        out = []
        pg = orient(outline, 1.0)
        co = np.array(pg.exterior.coords)
        for k in range(len(co) - 1):
            a0, b0 = co[k], co[k + 1]; L = np.linalg.norm(b0 - a0)
            if L < 1.0:
                continue
            d = (b0 - a0) / L; n_in = np.array([-d[1], d[0]])
            nch = max(1, int(round(L / chunk)))
            runs = []
            for i in range(nch):
                a = a0 + d * L * i / nch; b = a0 + d * L * (i + 1) / nch
                roof = self.roof_level_near(a, b, n_in)
                if roof is None:
                    runs.append(None); continue
                du, dv = self.u - a[0], self.v - a[1]
                along = du * d[0] + dv * d[1]; inn = du * n_in[0] + dv * n_in[1]
                band = self.hard & (along > 0) & (along < np.linalg.norm(b - a)) & (inn > -0.5) & (inn < 1.5)
                hi = band & (self.z > roof + min_rise) & (self.z < roof + max_rise)
                if hi.sum() < 3:
                    runs.append(None); continue
                top = float(np.percentile(self.z[hi], 90)); th = 0.0
                for b_ in np.arange(-0.25, 1.5, 0.25):
                    kk = band & (inn >= b_) & (inn < b_ + 0.25)
                    if kk.sum() and (self.z[kk] > roof + min_rise).mean() >= 1 / 3 and b_ >= 0:
                        th += 0.25
                runs.append((a, b, top, max(th, 0.5), roof))
            # merge
            cur = None
            for r in runs + [None]:
                if r is not None and cur is not None and abs(r[2] - cur[2]) <= merge:
                    n = cur[5] + 1
                    cur = (cur[0], r[1], (cur[2] * cur[5] + r[2]) / n, max(cur[3], r[3]), min(cur[4], r[4]), n)
                    continue
                if cur is not None:
                    strip = self.band_inside(outline, cur[0], cur[1], cur[3])
                    if skip is not None:
                        strip = strip.difference(skip)
                    if not strip.is_empty:
                        out.append((strip, round(cur[2], 2), round(cur[4], 2)))
                cur = None if r is None else (r[0], r[1], r[2], r[3], r[4], 1)
        return out

    def profile(self, axis, a0, a1, c0, c1, step=0.5, tol=0.05, region=None):
        """median height of hard roof returns along axis (bins of step), over c0..c1 on the other
        axis (and inside region if given), simplified to break points within tol"""
        a = self.u if axis == "u" else self.v; c = self.v if axis == "u" else self.u
        m = self.hard & (c >= c0) & (c <= c1) & (self.z > 2)
        if region is not None:
            m &= shapely.contains_xy(region, self.u, self.v)
        xs, zs = [], []
        for x in np.arange(a0, a1, step):
            k = m & (a >= x) & (a < x + step)
            if k.sum() >= 3:
                xs.append(x + step / 2); zs.append(float(np.median(self.z[k])))
        pts = list(zip(xs, zs))
        def dp(p):
            if len(p) < 3: return p
            (x0, y0), (x1, y1) = p[0], p[-1]
            dmax, im = 0, 0
            for i in range(1, len(p) - 1):
                y = y0 + (y1 - y0) * (p[i][0] - x0) / (x1 - x0)
                if abs(p[i][1] - y) > dmax: dmax, im = abs(p[i][1] - y), i
            return dp(p[:im + 1])[:-1] + dp(p[im:]) if dmax > tol else [p[0], p[-1]]
        s = dp(pts)
        s[0] = (a0, s[0][1]); s[-1] = (a1, s[-1][1])
        return [(round(x, 2), round(y, 2)) for x, y in s]

    def detect_units(self, region, level, exclude=None, hmin=0.7, hmax=6.0, min_cells=3, cell=0.5, shape="box", tol=0.4):
        """rooftop units on a roof at 'level' (number, or fz(u, v)) inside region: connected 0.5 m
        cells whose highest hard return stands hmin..hmax above it. shape "box": each boxed on the
        axes. shape "cells": each kept as the union of its cells, and split where neighbouring cells
        differ by more than tol - so plant beside a low curb is two objects at their own heights"""
        reg = region if exclude is None else region.difference(exclude)
        if reg.is_empty: return []
        u0, v0, u1, v1 = reg.bounds
        nu, nv = int((u1 - u0) / cell) + 1, int((v1 - v0) / cell) + 1
        m = self.hard & (self.u >= u0) & (self.u < u0 + nu * cell) & (self.v >= v0) & (self.v < v0 + nv * cell)
        iu = ((self.u[m] - u0) / cell).astype(int); iv = ((self.v[m] - v0) / cell).astype(int)
        G = np.full((nv, nu), np.nan); o = np.argsort(self.z[m]); G[iv[o], iu[o]] = self.z[m][o]
        CU = u0 + (np.arange(nu) + 0.5) * cell; CV = v0 + (np.arange(nv) + 0.5) * cell
        MU, MV = np.meshgrid(CU, CV)
        L = np.full(G.shape, float(level)) if not callable(level) else np.vectorize(level)(MU, MV)
        inside = shapely.contains_xy(reg, MU, MV)
        cand = inside & np.isfinite(G) & (G - L > hmin) & (G - L < hmax)
        if shape == "box":
            lab, n = ndi.label(cand); boxes = []
            for k in range(1, n + 1):
                mm = lab == k
                if mm.sum() < min_cells: continue
                boxes.append((box(MU[mm].min() - cell / 2, MV[mm].min() - cell / 2, MU[mm].max() + cell / 2, MV[mm].max() + cell / 2),
                              round(float(np.median(G[mm])), 2), round(float(np.median(L[mm])), 2)))
            return boxes
        # cells: fill the empty cells of a candidate from its neighbours, then grow regions of one height
        Gf = G.copy()
        if np.isnan(Gf[cand]).any():
            _, (ri, rj) = ndi.distance_transform_edt(np.isnan(Gf), return_indices=True); Gf = Gf[ri, rj]
        Gs = ndi.median_filter(np.where(cand, Gf, np.nan), size=3, mode="nearest")
        Gs = np.where(np.isfinite(Gs), Gs, Gf)
        lab = np.zeros(G.shape, int); n = 0
        for j0, i0 in zip(*np.nonzero(cand)):
            if lab[j0, i0]: continue
            n += 1; st = [(j0, i0)]; lab[j0, i0] = n
            while st:
                j, i = st.pop()
                for dj, di in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                    jj, ii = j + dj, i + di
                    if 0 <= jj < nv and 0 <= ii < nu and cand[jj, ii] and not lab[jj, ii] and abs(Gs[jj, ii] - Gs[j, i]) < tol:
                        lab[jj, ii] = n; st.append((jj, ii))
        out = []
        for k in range(1, n + 1):
            mm = lab == k
            if mm.sum() < min_cells: continue
            bxs = [box(MU[j, i] - cell / 2, MV[j, i] - cell / 2, MU[j, i] + cell / 2, MV[j, i] + cell / 2) for j, i in zip(*np.nonzero(mm))]
            poly = unary_union(bxs).simplify(0.01)
            out.append((poly, round(float(np.median(Gs[mm])), 2), round(float(np.median(L[mm])), 2)))
        return out

    # ------------------------------------------------------------------ output ---
    def to_xy(self, u, v):
        c, s = math.cos(self.ang), math.sin(self.ang)
        return u * c - v * s, u * s + v * c

    def _skm(self, tris, path, base):
        V = np.array([[*self.to_xy(p[0], p[1]), p[2] + self.G - base] for t in tris for p in t[:3]], np.float64)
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

    def write(self, out, stem, build, base=None, check_region=None):
        """build(model) adds triangles. Writes <stem>.skm (map, cut at base), <stem>_full.skm,
        <stem>.ply (scene) and <stem>.json (fit + anchor); returns the stats."""
        import trimesh
        from pyproj import Transformer
        os.makedirs(out, exist_ok=True)
        base = self.G if base is None else base
        self.T = []; self.zclip = -1e9; build(self); full = list(self.T)
        Vf, Ff = self._skm(full, f"{out}/{stem}_full.skm", base)
        trimesh.Trimesh(vertices=Vf, faces=Ff, process=True).export(f"{out}/{stem}.ply")
        self.T = []; self.zclip = base - self.G; build(self); mapt = list(self.T)
        self._skm(mapt, f"{out}/{stem}.skm", base)
        reg = (check_region if check_region is not None else self.outline).buffer(-0.3, join_style="mitre")
        sel = shapely.contains_xy(reg, self.u, self.v) & (self.cls == 1) & (self.rn == 1)
        Vb = np.array([p for t in full for p in t[:3]])
        tm = trimesh.Trimesh(vertices=Vb, faces=np.arange(len(Vb)).reshape(-1, 3), process=False)
        ray = trimesh.ray.ray_triangle.RayMeshIntersector(tm)
        pts = np.c_[self.u[sel], self.v[sel], np.full(sel.sum(), 80.0)]
        loc, idx, _ = ray.intersects_location(pts, np.tile([0, 0, -1.0], (len(pts), 1)), multiple_hits=False)
        top = np.full(len(pts), np.nan); top[idx] = loc[:, 2]
        hit = np.isfinite(top); e = top[hit] - self.z[sel][hit]; inb = np.abs(e) < 6
        lon, lat = Transformer.from_crs(32617, 4326, always_xy=True).transform(self.cx, self.cy)
        st = {"triangles_full": len(full), "triangles_map": len(mapt),
              "height_max_m_above_base": round(float(max(p[2] for t in full for p in t[:3]) + self.G - base), 2),
              "base_navd88_m": round(base, 2), "lidar_points_checked": int(inb.sum()), "points_excluded_trees": int((~inb).sum()),
              "median_abs_m": round(float(np.median(np.abs(e[inb]))), 3),
              "p90_abs_m": round(float(np.percentile(np.abs(e[inb]), 90)), 3),
              "rms_m": round(float(np.sqrt(np.mean(e[inb] ** 2))), 3),
              "points_off_by_over_0.3m_pct": round(float(100 * (np.abs(e[inb]) > 0.3).mean()), 1),
              "points_off_by_over_1m_pct": round(float(100 * (np.abs(e[inb]) > 1.0).mean()), 1),
              "anchor_lonlat": [round(lon, 7), round(lat, 7)]}
        json.dump(st, open(f"{out}/{stem}.json", "w"), indent=1)
        np.savez_compressed(f"{out}/check.npz", u=self.u[sel][hit][inb], v=self.v[sel][hit][inb], e=e[inb])
        return st


def install(site, bid, name, out, stem, source, material="itu_marble"):
    """register out/<stem>.{skm,_full.skm,ply} as the detailed model of bid (backs site.json up)"""
    import shutil, time
    st = json.load(open(f"{out}/{stem}.json"))
    shutil.copyfile(f"{site}/site.json", f"{site}/site.json.bak-{time.strftime('%Y%m%d-%H%M%S')}")
    shutil.copyfile(f"{out}/{stem}.skm", f"{site}/models/{bid}.skm")
    shutil.copyfile(f"{out}/{stem}_full.skm", f"{site}/models/{bid}_full.skm")
    shutil.copyfile(f"{out}/{stem}.ply", f"{site}/models/{bid}.ply")
    s = json.load(open(f"{site}/site.json"))
    det = [d for d in s.get("detailed", []) if d["bid"] != bid]
    det.append({"bid": bid, "bids": [bid], "name": name, "material": material,
                "bin": f"models/{bid}.skm", "bin_terrain": f"models/{bid}_full.skm", "ply": f"models/{bid}.ply",
                "anchor_lonlat": st["anchor_lonlat"], "base_navd88_m": st["base_navd88_m"],
                "height_m": st["height_max_m_above_base"], "triangles": st["triangles_full"],
                "fit": {k: st[k] for k in ("lidar_points_checked", "median_abs_m", "p90_abs_m", "rms_m",
                                           "points_off_by_over_0.3m_pct", "points_off_by_over_1m_pct")},
                "source": source, "kind": "architectural", "textures": []})
    s["detailed"] = sorted(det, key=lambda d: d["name"])
    json.dump(s, open(f"{site}/site.json", "w"), indent=1, default=str)
    return [(d["bid"], d["name"]) for d in s["detailed"]]
