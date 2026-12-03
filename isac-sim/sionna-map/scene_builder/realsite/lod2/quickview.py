# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0

"""quickview.py <skm> <out.png> <azimuth_deg> <elev_deg>: flat-shaded offline render of an SKM2 mesh."""
import json, struct, sys
import numpy as np
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from mpl_toolkits.mplot3d.art3d import Poly3DCollection
b = open(sys.argv[1], "rb").read()
hl = struct.unpack("<I", b[4:8])[0]
arr = np.frombuffer(b[8 + hl:], dtype=[("p", "<f4", 3), ("uv", "<f4", 2), ("n", "i1", 4), ("c", "u1", 4)])
P = arr["p"].reshape(-1, 3, 3); C = arr["c"][::3, :3] / 255.0
n = np.cross(P[:, 1] - P[:, 0], P[:, 2] - P[:, 0]); n /= np.linalg.norm(n, axis=1, keepdims=True) + 1e-12
az, el = np.radians(float(sys.argv[3])), np.radians(float(sys.argv[4]))
light = np.array([np.cos(az + 0.6) * np.cos(0.9), np.sin(az + 0.6) * np.cos(0.9), np.sin(0.9)])
shade = 0.45 + 0.55 * np.clip(np.abs(n @ light), 0, 1)
fig = plt.figure(figsize=(14, 9)); ax = fig.add_subplot(111, projection="3d")
ax.add_collection3d(Poly3DCollection(P, facecolors=C * shade[:, None], edgecolors="none"))
lo, hi = P.reshape(-1, 3).min(0), P.reshape(-1, 3).max(0); c = (lo + hi) / 2; r = (hi - lo).max() / 2
ax.set_xlim(c[0] - r, c[0] + r); ax.set_ylim(c[1] - r, c[1] + r); ax.set_zlim(max(lo[2], -1), max(lo[2], -1) + 2 * r * 0.6)
ax.set_box_aspect((1, 1, 0.6)); ax.view_init(elev=float(sys.argv[4]), azim=float(sys.argv[3])); ax.set_axis_off()
plt.tight_layout(); plt.savefig(sys.argv[2], dpi=80)
