# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0

"""rf.py — shared RF helpers used by run_scene / orchestrate / coverage.
Keeps the carrier/array/tap logic in one place so every entry point stays consistent.
"""
import math

C = 299_792_458.0  # speed of light (m/s)


def nr_arfcn_to_hz(arfcn):
    """3GPP NR-ARFCN -> Hz (FR1, global raster). 632628 -> 3489.42 MHz."""
    if arfcn < 600000:            # 0..3 GHz raster
        return arfcn * 5000.0
    if arfcn < 2016667:           # FR1 3..24.25 GHz: F = 3000 MHz + 15 kHz*(N-600000)
        return (3000e6 + 15000.0 * (arfcn - 600000))
    return (24250.08e6 + 60000.0 * (arfcn - 2016667))  # FR2


def tx_rf(manifest):
    """Return the RF block for the first gNB/tower (or sane n78 defaults)."""
    for n in manifest.get("nodes", []):
        if n["type"] in ("gnb", "tower") and n.get("rf"):
            return n["rf"]
    return {"band": 78, "freq_hz": 3.48942e9,
            "array": {"rows": 1, "cols": 4, "pattern": "tr38901", "pol": "V"},
            "tx_power_dbm": 43, "azimuth_deg": 0, "downtilt_deg": 6}


def orientation_rad(rf):
    """[yaw, pitch, roll] radians for Sionna from the map's azimuth and downtilt.

    azimuth_deg is a compass bearing, clockwise from north - it is what the map's field says
    ("which way the antenna faces, clockwise from north"). Sionna's yaw is counter-clockwise
    from +x, and the scene's +x is east, so north (0) is a yaw of 90 and east (90) a yaw of 0.
    Passing the bearing straight through pointed a north-facing antenna east and mirrored the
    rest of the compass.

    downtilt_deg is positive down. Sionna's pitch tilts the boresight down when positive
    (orientation [0, 0.1, 0] gives boresight (0.995, 0, -0.1), measured on sionna-rt 2.2), so
    it goes through unchanged. It used to be negated, which tilted a 6 degree downtilt up.
    """
    az = math.radians(90.0 - float(rf.get("azimuth_deg", 0.0) or 0.0))
    dt = math.radians(float(rf.get("downtilt_deg", 0.0) or 0.0))
    return [az, dt, 0.0]


def link_power(a, synthetic_array=True):
    """Received power per link, [rx, tx], from Sionna CIR amplitudes [rx, rx_ant, tx, tx_ant, path, time].

    The transmit power is shared by the array's elements, so summing |a|^2 over the antenna axes
    counted a 1x4 panel as four transmitters and overstated every link by 6.02 dB (10*log10(N)).

    With a synthetic array every element sees the same ray, so the elements are combined
    coherently per path with uniform weights 1/sqrt(N_tx) and 1/sqrt(N_rx) and the paths are then
    added in power. That is RadioMapSolver's default precoding and combining, so a traced link and
    the coverage map at the same spot describe the same panel.

    With an exact array (synthetic_array=False) Sionna traces each element separately and the
    path axis does not line up across elements, so there is nothing to combine coherently; the
    power is averaged over the element pairs instead - what one element would receive.
    """
    import numpy as np
    a = np.asarray(a)
    if a.ndim != 6:
        raise ValueError(f"expected a as [rx, rx_ant, tx, tx_ant, path, time], got shape {a.shape}")
    n_rx, n_tx = a.shape[1], a.shape[3]
    if synthetic_array:
        combined = a.sum(axis=(1, 3)) / np.sqrt(max(n_rx * n_tx, 1))      # [rx, tx, path, time]
        return np.mean(np.sum(np.abs(combined) ** 2, axis=2), axis=-1)
    return np.mean(np.sum(np.abs(a) ** 2, axis=4), axis=(1, 3, 4))   # sum paths, average elements


def apply_scattering(scene, coefficient):
    """Give every radio material in the scene the diffuse scattering coefficient S (0..1).

    Sionna loads every ITU material with S=0, so diffuse_reflection - on by default in the
    scene settings - adds no energy at all until a coefficient is set. Sensing needs it: the
    clutter a radar sees off building faces is mostly diffuse. None leaves the materials alone.
    Returns how many materials were changed. Fixed materials (a sensing target's absorber)
    refuse the setter and are skipped.
    """
    if coefficient is None:
        return 0
    s = float(coefficient)
    if not 0.0 <= s <= 1.0:
        raise ValueError(f"scattering coefficient must be 0..1, got {s}")
    n = 0
    for m in scene.radio_materials.values():
        try:
            m.scattering_coefficient = s
            n += 1
        except (AttributeError, ValueError, TypeError):
            pass
    return n


def scene_diag_m(manifest):
    size = (manifest.get("bbox") or {}).get("size_m")
    if size and len(size) == 2:
        return math.hypot(size[0], size[1])
    return 500.0


# Hard wire-format limit of the OCUDU sionna driver: both the CIR artifact loader
# (lib/channel/sionna/cir_artifact.cpp) and the live update decoder
# (lib/channel/sionna/cir_zmq_receiver.cpp) reject any channel declaring more than
# this many taps. Exceeding it does not degrade the channel — the DU discards every
# update and the RAN keeps running on whatever it had. Never derive more than this.
MAX_TAPS = 64


def taps_info(manifest, srate_hz, mult=2.2, guard=8, cap=MAX_TAPS):
    """Tap budget for this scene/sample rate, and whether the scene outruns the format.

    Returns {taps, wanted, clamped, span_m, scene_diag_m}, where `wanted` is the tap
    count the delay spread actually asks for and `span_m` is the path length `taps`
    can represent. When clamped, echoes beyond `span_m` are truncated — the channel
    stays valid, but the scene's longest multipath is not represented."""
    diag = scene_diag_m(manifest)
    max_path = mult * diag
    wanted = max(16, int(math.ceil((max_path / C) * srate_hz)) + guard)
    taps = min(wanted, cap)
    return {
        "taps": taps,
        "wanted": wanted,
        "clamped": wanted > cap,
        "cap": cap,
        "span_m": (taps / srate_hz) * C,
        "scene_diag_m": diag,
    }


def derive_num_taps(manifest, srate_hz, mult=2.2, guard=8, cap=MAX_TAPS):
    """Taps needed to cover the scene's worst-case delay spread at this sample rate.
    max path length ~ mult * scene diagonal (allows multi-bounce beyond the direct ray).
    Capped at MAX_TAPS because the DU rejects anything larger outright."""
    return taps_info(manifest, srate_hz, mult, guard, cap)["taps"]
