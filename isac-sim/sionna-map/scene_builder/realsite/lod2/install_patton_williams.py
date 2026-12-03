# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0

"""Register the measured Patton Hall and Williams Hall models as detailed buildings of the VT site."""
import json, sys
sys.path.insert(0, "/home/master/realsite/lod2")
from lod2lib import install
SITE = "/home/master/madhav/sionna_platform/skyline/backend/work/_sites/virginia-tech"
L = "/home/master/realsite/lod2"
for bid, name, out, stem in (("w60193996", "Patton Hall", f"{L}/out_patton", "patton"),
                             ("w60193985", "Williams Hall", f"{L}/out_williams", "williams")):
    st = json.load(open(f"{out}/{stem}.json"))
    src = ("Modelled from USGS 3DEP LiDAR 2017-18 in the building's axes (median roof error "
           f"{st['median_abs_m']} m): roof levels and slopes, parapets measured edge by edge, rooftop structures")
    print(install(SITE, bid, name, out, stem, src))
