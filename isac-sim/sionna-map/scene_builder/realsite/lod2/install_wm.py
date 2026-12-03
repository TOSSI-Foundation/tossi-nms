# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0

"""Register the War Memorial model as a detailed building of the VT site (backs up site.json)."""
import json, shutil, time
SITE = "/home/master/madhav/sionna_platform/skyline/backend/work/_sites/virginia-tech"
OUT = "/home/master/realsite/lod2/out_wm"
BID = "w49151374"
st = json.load(open(f"{OUT}/wm.json"))
shutil.copyfile(f"{SITE}/site.json", f"{SITE}/site.json.bak-{time.strftime('%Y%m%d-%H%M%S')}")
shutil.copyfile(f"{OUT}/wm.skm", f"{SITE}/models/{BID}.skm")
shutil.copyfile(f"{OUT}/wm.ply", f"{SITE}/models/{BID}.ply")
site = json.load(open(f"{SITE}/site.json"))
det = [d for d in site.get("detailed", []) if d["bid"] != BID]
det.append({"bid": BID, "bids": [BID], "name": "War Memorial Chapel", "material": "itu_marble",
            "bin": f"models/{BID}.skm", "ply": f"models/{BID}.ply",
            "anchor_lonlat": st["anchor_lonlat"], "base_navd88_m": st["base_navd88_m"],
            "height_m": st["height_max_m_above_base"], "triangles": st["triangles_full"],
            "fit": {k: st[k] for k in ("lidar_points_checked", "median_abs_m", "p90_abs_m", "rms_m",
                                       "points_off_by_over_0.3m_pct", "points_off_by_over_1m_pct")},
            "source": "Modelled from USGS 3DEP LiDAR 2017-18 sections in the court's axes (median top-surface error "
                      f"{st['median_abs_m']} m): 8 limestone pylons, cenotaph, court, back terrace, chapel facade",
            "kind": "architectural", "textures": []})
site["detailed"] = sorted(det, key=lambda d: d["name"])
json.dump(site, open(f"{SITE}/site.json", "w"), indent=1, default=str)
print("detailed:", [(d["bid"], d["name"]) for d in site["detailed"]])
