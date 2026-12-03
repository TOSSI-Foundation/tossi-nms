# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0

import sys, numpy as np
from shapely.geometry import box
from shapely.ops import unary_union
sys.path.insert(0, "/home/master/realsite/lod2")
from lod2lib import Model
M = Model("/home/master/realsite/lod2/work/campbell")
u, v, z, h = M.u, M.v, M.z, M.hard
C1, C2 = box(3.1, -14.8, 13.4, -0.2), box(43.0, -15.0, 53.2, 0.0)
print("MAIN", M.fit_gable2((-24.0, -13.8, 67.5, -1.0), "u", exclude=unary_union([C1.buffer(1.0), C2.buffer(1.0)])))
for nm, r in (("MAIN W part", (-24.0, -13.8, 3.0, -1.0)), ("MAIN mid", (14.0, -13.8, 42.0, -1.0)), ("MAIN E", (54.0, -13.8, 67.5, -1.0))):
    print(nm, M.fit_gable2(r, "u"))
print("CROSS1", M.fit_gable2((3.1, -14.8, 13.4, -9.5), "v"))
print("CROSS2", M.fit_gable2((43.0, -15.0, 53.2, -9.5), "v"))
print("CROSS2 back", M.fit_gable2((43.0, -5.0, 53.2, 0.0), "v"))
print("CROSS1 back", M.fit_gable2((3.1, -5.0, 13.4, -0.2), "v"))
print("ridge profile along the west wing (u -34..-31): v: max z")
print(" ".join(f"{a}:{np.percentile(z[h & (u > -34) & (u < -31) & (v >= a) & (v < a + 1)], 95):.1f}" for a in range(-18, 43) if (h & (u > -34) & (u < -31) & (v >= a) & (v < a + 1)).sum() > 2))
for nm, r in (("WS", (-39.3, -18.3, -26.2, 9.5)), ("WN", (-39.3, 17.5, -26.2, 43.0))):
    print(nm, M.fit_gable2(r, "v"))
print("WN transverse? ridge along u in v 12..20", M.fit_gable2((-39.3, 11.0, -26.2, 20.0), "u"))
k = h & (u > -26.4) & (u < -10.6) & (v > -17.0) & (v < -13.7)
print("corner strip z by u (p50, p90):", " ".join(f"{a}:{np.median(z[k & (u >= a) & (u < a + 2)]):.1f}/{np.percentile(z[k & (u >= a) & (u < a + 2)], 90):.1f}" for a in range(-26, -11, 2) if (k & (u >= a) & (u < a + 2)).sum() > 2))
k = h & (u > -26.2) & (u < -10) & (v > -13.8) & (v < -1)
print("main wing west of u -10: ridge-ish p95 z by u:", " ".join(f"{a}:{np.percentile(z[k & (u >= a) & (u < a + 2)], 95):.1f}" for a in range(-26, -10, 2) if (k & (u >= a) & (u < a + 2)).sum() > 2))
print("ground: main front", np.median(z[(M.cls == 2) & (u > 0) & (u < 60) & (v < -16)]).round(2), "west wing west side", np.median(z[(M.cls == 2) & (u < -40) & (v > 10)]).round(2),
      "north end", np.median(z[(M.cls == 2) & (v > 44)]).round(2), "inside L", np.median(z[(M.cls == 2) & (u > -24) & (u < 0) & (v > 2)]).round(2))
