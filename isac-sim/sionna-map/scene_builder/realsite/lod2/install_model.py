#!/usr/bin/env python3
# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0
"""install_model.py - put an architectural model of a building into a site.

    install_model.py <site_dir> <bid> <model_dir> <stem> "<sources>"

<model_dir> holds <stem>.skm (map), <stem>.ply (ray tracing) and <stem>_*.jpg (its textures), as
written by e.g. burruss_model.py. They are copied to <site_dir>/models/ (mesh files renamed to
<bid>.*), and the building's site.json "detailed" entry is pointed at them. The entry must
exist (detail_buildings.py made it: anchor, base, the bids whose flat parts it replaces).
"""
import glob
import json
import os
import shutil
import sys

site_dir, bid, mdir, stem, sources = sys.argv[1:6]
sj = os.path.join(site_dir, "site.json")
site = json.load(open(sj))
ent = next((d for d in site.get("detailed", []) if d["bid"] == bid), None)
if ent is None:
    sys.exit(f"{bid} is not a detailed building of this site yet (run detail_buildings.py first)")
md = os.path.join(site_dir, "models")
shutil.copyfile(os.path.join(mdir, f"{stem}.skm"), os.path.join(md, f"{bid}.skm"))
shutil.copyfile(os.path.join(mdir, f"{stem}.ply"), os.path.join(md, f"{bid}.ply"))
tex = []
for f in sorted(glob.glob(os.path.join(mdir, f"{stem}_*.jpg"))):
    shutil.copyfile(f, os.path.join(md, os.path.basename(f)))
    tex.append(os.path.basename(f))
ent.update({"bin": f"models/{bid}.skm", "ply": f"models/{bid}.ply", "kind": "architectural",
            "textures": tex, "source": sources})
json.dump(site, open(sj, "w"), indent=1, default=str)
print(f"installed {stem} for {bid}: {len(tex)} textures")
