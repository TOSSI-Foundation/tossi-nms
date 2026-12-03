# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0

# python3 sionna-map/test/test_comm_live_channel.py : a link's taps for the DU, from a synthetic channel export
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scene_builder"))
from comm_live_channel import kpis, link, taps_from, within  # noqa: E402
from isac_live_channel import HEADER, MAGIC, encode  # noqa: E402

fs = 61.44e6
# two receivers, one transmitter, 3 path slots; rx 1: a LOS path at 100 ns and an echo 10 dB down 10 samples later, a padded slot
a = np.zeros((2, 1, 1, 1, 3, 1), dtype=np.complex64)
tau = -np.ones((2, 1, 1, 1, 3))
a[1, 0, 0, 0, :2, 0] = [1e-4, 1e-4 / np.sqrt(10) * 1j]
tau[1, 0, 0, 0, :2] = [100e-9, 100e-9 + 10 / fs]
c, t = link(a, tau, 1, 0)
assert len(c) == 2, "padded path kept"
taps = taps_from(c, t, fs, 64)
assert taps.shape == (1, 1, 1, 64)
mag = np.abs(taps[0, 0, 0])
assert abs(mag.max() - 1) < 1e-9, "strongest not at 0 dB"
assert int(mag.argmax()) == 3, f"first arrival not at tap half-1: {mag.argmax()}"
assert abs(mag[13] / mag[3] - 1 / np.sqrt(10)) < 0.02, "echo not 10 dB down, 10 taps later"
k = kpis(c, t)
assert k["paths"] == 2 and abs(k["gain_db"] - 10 * np.log10(1.1e-8)) < 0.01 and k["rms_delay_spread_s"] > 0
# [rx, tx, path] delays work too; a link that is not there is refused
assert len(link(a, tau[:, 0, :, 0, :], 1, 0)[0]) == 2
try:
    link(a, tau, 5, 0)
    raise AssertionError("missing link accepted")
except ValueError:
    pass
# no path: a flat channel, not silence; the wire header is the DU's
assert np.abs(taps_from(np.array([]), np.array([]), fs, 8)[0, 0, 0, 0]) == 1
h = HEADER.unpack(encode(taps, fs, 7, 0.5, True)[:HEADER.size])
assert h[0] == MAGIC and h[2] == 7 and h[3:7] == (1, 1, 1, 64)
# a path past the taps is dropped from them and from the numbers beside them
assert within(np.array([0.0, 50 / fs, 70 / fs]), fs, 64).tolist() == [True, True, False]
print("ok")
