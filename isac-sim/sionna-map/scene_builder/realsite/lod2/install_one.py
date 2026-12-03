# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0

"""install_one.py <bid> "<name>" <out_dir> <stem> "<what was modelled>" - register one measured model as a
detailed building of the VT site (lod2lib.install: backs up site.json, copies map / full / scene meshes)."""
import json, sys
sys.path.insert(0, "/home/master/realsite/lod2")
from lod2lib import install
SITE = "/home/master/madhav/sionna_platform/skyline/backend/work/_sites/virginia-tech"
bid, name, out, stem, what = sys.argv[1:6]
st = json.load(open(f"{out}/{stem}.json"))
src = f"Modelled from USGS 3DEP LiDAR 2017-18 in the building's axes (median roof error {st['median_abs_m']} m): {what}"
print(install(SITE, bid, name, out, stem, src))
