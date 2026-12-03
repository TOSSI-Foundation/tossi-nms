#!/bin/bash
# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0
# survey.sh "<OSM name>" <dir> - the standard first look at one building: LiDAR cut, axes, level map,
# roof regions, edge parapets, a plan view of the hard returns. Writes into work/<dir>.
set -e
L=/home/master/realsite/lod2; PY=/home/master/realsite/env/bin/python; W=$L/work/$2
cd /tmp
$PY $L/extract_bldg.py "$1" $W 15 | tail -4
$PY $L/sections.py $W | tail -2
$PY $L/bldg_levels.py $W | tail -2
$PY $L/bldg_seg.py $W 0.6 3 | head -24
$PY $L/edge_parapets.py $W
B=$($PY -c "import json;a=json.load(open('$W/axes.json'));fp=a['footprint_local'];us=[p[0] for p in fp];vs=[p[1] for p in fp];print(f'{min(us)-2:.0f},{max(us)+2:.0f},{min(vs)-2:.0f},{max(vs)+2:.0f}')")
$PY $L/bldg_plan.py $W $W/plan.png $B
echo "plan window $B"
