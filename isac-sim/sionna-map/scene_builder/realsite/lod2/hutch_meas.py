# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0

import sys, numpy as np
sys.path.insert(0, "/home/master/realsite/lod2")
from lod2lib import Model
M = Model("/home/master/realsite/lod2/work/hutch_wide")
u, v, z, h = M.u, M.v, M.z, M.hard
print("W/main step: median roof z per 0.5 m u bin (v -12..-2)")
out = []
for a in np.arange(-20, -11, 0.5):
    k = h & (u >= a) & (u < a + .5) & (v > -12) & (v < -2) & (z > 15) & (z < 16.4)
    out.append(f"{a:.1f}:{np.median(z[k]):.2f}" if k.any() else f"{a:.1f}:-")
print(" ".join(out))
k = h & (u > 12.5) & (u < 22) & (v > -15) & (v < -6) & (z > 13) & (z < 18)
print("SE block roof inside tall parapet: z p10/50/90", np.percentile(z[k], [10, 50, 90]).round(2), "n", k.sum())
nan = float("nan")
print("ground in front of the south facade (v -20..-14):", " ".join(
    f"u{a}:{np.median(z[(M.cls == 2) & (u >= a) & (u < a + 4) & (v > -20) & (v < -14)]):.2f}" for a in range(-32, 12, 4)))
k = (M.cls != 7) & (M.nr == 1) & (v > -19) & (v < -13.6) & (u > -30) & (u < 11) & (z > 0.3) & (z < 2.5)
g = {}
for a, b, c in zip(u[k], v[k], z[k]):
    key = (int(np.floor(a)), float(np.floor(b * 2) / 2)); g[key] = max(g.get(key, -9), c)
print("low returns 0.3-2.5 m in front (steps, walls):")
for vv in sorted({q[1] for q in g}, reverse=True):
    print(f"  v {vv}: " + " ".join(f"{q[0]}:{g[q]:.1f}" for q in sorted(g) if q[1] == vv))
