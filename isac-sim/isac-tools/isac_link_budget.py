# SPDX-FileCopyrightText: 2026 coRAN LABS Private Limited
# SPDX-License-Identifier: Apache-2.0
                      
"""Link budget for the CSI-RS sensing node: how far can this rig actually see?

The range-Doppler tool measures delay and Doppler; it never touches absolute
power. Nothing in it predicts detection range. This does, so the claims about
what limits the rig are reproducible instead of being asserted.

The rig is bistatic with a short baseline: the gNB transmits, a second antenna
`separation` metres away receives. Two powers matter.

    radar return      Pr = Pt Gt Gr lambda^2 sigma / ((4 pi)^3 R^4 L)
    direct coupling   Pd = Pt Gt' Gr' lambda^2 / ((4 pi d)^2 L)

Gt/Gr are the gains towards the target; Gt'/Gr' the gains the two antennas have
towards *each other*, which is a different and usually much smaller number. What
the receiver sees is the ratio, because the direct path is pinned to delay 0 and
everything is measured against it:

    Pr/Pd = sigma d^2 / (4 pi R^4) * (Gt Gr)/(Gt' Gr')

The detection floor is NOT thermal noise on this rig. Measured: the residual
after clutter cancellation is a fixed fraction of the direct coupling - phase and
timing jitter shaking that large signal - which puts it `floor_below_coupling_db`
under Pd. Thermal noise sits about 11 dB below that and is irrelevant here.

Run it for the self-check:  ./isac_link_budget.py
"""

import math

C = 299_792_458.0

def db(x):
    return 10.0 * math.log10(x)

def lin(x_db):
    return 10.0 ** (x_db / 10.0)

def radar_return_db(gt_db, gr_db, rcs_m2, wavelength_m, range_m, loss_db=0.0):
    num = lin(gt_db) * lin(gr_db) * rcs_m2 * wavelength_m**2
    return db(num / ((4 * math.pi) ** 3 * range_m**4)) - loss_db

def coupling_db(gt_db, gr_db, wavelength_m, separation_m, loss_db=0.0):
    num = lin(gt_db) * lin(gr_db) * wavelength_m**2
    return db(num / ((4 * math.pi * separation_m) ** 2)) - loss_db

def margin_db(range_m, *, gt_db, gr_db, gt_coupling_db, gr_coupling_db, rcs_m2,
              wavelength_m, separation_m, floor_below_coupling_db, integration_gain_db=0.0):
    target = radar_return_db(gt_db, gr_db, rcs_m2, wavelength_m, range_m)
    floor = coupling_db(gt_coupling_db, gr_coupling_db, wavelength_m, separation_m)\
        - floor_below_coupling_db - integration_gain_db
    return target - floor

def detection_range_m(**kw):
    m1 = margin_db(1.0, **kw)
                                                                         
    return 10.0 ** (m1 / 40.0)

def calibrate_db(observed_range_m, **kw):
    return margin_db(observed_range_m, **kw)

def predicted_range_m(observed_range_m, improvement_db):
    return observed_range_m * 10.0 ** (improvement_db / 40.0)

def _selfcheck():
    lam = C / 3.4507e9
    ok = 0

    a = radar_return_db(8, 8, 1.0, lam, 2.0)
    b = radar_return_db(8, 8, 1.0, lam, 8.0)
    assert abs((a - b) - 40 * math.log10(4)) < 1e-9, (a, b)
    ok += 1

    a = radar_return_db(8, 8, 1.0, lam, 5.0)
    b = radar_return_db(14, 14, 1.0, lam, 5.0)
    assert abs((b - a) - 12.0) < 1e-9, (a, b)
    ok += 1

    a = radar_return_db(8, 8, 1.0, lam, 5.0)
    b = radar_return_db(8, 8, 10.0, lam, 5.0)
    assert abs((b - a) - 10.0) < 1e-9
    ok += 1

    a = coupling_db(0, 0, lam, 0.5)
    b = coupling_db(0, 0, lam, 1.0)
    assert abs((a - b) - 6.0206) < 1e-3, (a, b)
    ok += 1

    gt, gr, rcs, R = 24.0, 8.0, 1.0, 20.0
    expect = db(lin(gt) * lin(gr) * rcs * lam**2 / ((4 * math.pi) ** 3 * R**4))
    assert abs(radar_return_db(gt, gr, rcs, lam, R) - expect) < 1e-9
    ok += 1

    cfg = dict(gt_db=24, gr_db=8, gt_coupling_db=0, gr_coupling_db=0, rcs_m2=1.0,
               wavelength_m=lam, separation_m=0.65, floor_below_coupling_db=31.4,
               integration_gain_db=6.0)
    r = detection_range_m(**cfg)
    assert abs(margin_db(r, **cfg)) < 1e-6, margin_db(r, **cfg)
    ok += 1

    iso = dict(cfg, gt_coupling_db=-20, gr_coupling_db=-20)
    assert abs(detection_range_m(**iso) / detection_range_m(**cfg) - 10.0) < 1e-6
    ok += 1

    quiet = dict(cfg, floor_below_coupling_db=51.4)
    assert detection_range_m(**quiet) > detection_range_m(**cfg)
    ok += 1

    obs = 4.0
    extra = calibrate_db(obs, **cfg)
    tuned = dict(cfg, floor_below_coupling_db=cfg["floor_below_coupling_db"] - extra)
    assert abs(detection_range_m(**tuned) - obs) < 1e-6, detection_range_m(**tuned)
    ok += 1

    assert abs(predicted_range_m(4.0, 40 * math.log10(2)) - 8.0) < 1e-9
    assert abs(predicted_range_m(4.0, 40.0) - 40.0) < 1e-9                          
    assert abs(predicted_range_m(2.0, 0.2) - 2.0) < 0.03                          
    ok += 1

    print(f"self-check: {ok}/10 passed")
    return ok

if __name__ == "__main__":
    _selfcheck()
    lam = C / 3.4507e9
    print(f"\nlambda = {lam*1000:.1f} mm\n")

    floor = -20 * math.log10(0.0268)

    cfg = dict(gt_db=24, gr_db=8, gt_coupling_db=0, gr_coupling_db=0, rcs_m2=1.0,
               wavelength_m=lam, separation_m=0.65,
               floor_below_coupling_db=floor, integration_gain_db=6.0)

    OBSERVED_M = 4.0                             
    print(f"datasheet parameters alone predict {detection_range_m(**cfg):.1f} m, "
          f"against {OBSERVED_M:.0f} m measured.")
    print(f"unmodelled loss = {calibrate_db(OBSERVED_M, **cfg):.1f} dB - near-field gain never")
    print("realised, coupling through the main lobes, RCS at close range. Do not trust")
    print("the absolute number; anchor on the measurement and use only the scaling.\n")

    print(f"{'change':44s} {'gain':>7s} {'range':>8s}")
    for name, gain in [("recover the 21 dB lost moving the rig", 21.0),
                       ("+ front-to-back 20 dB (mount and tilt)", 20.0),
                       ("+ absorber between the antennas", 15.0),
                       ("all three", 56.0),
                       ("--- for comparison ---", None),
                       ("+6 dB CSI-RS transmit power", 0.2),
                       ("recover the 2 dropped TRS resources", 0.15)]:
        if gain is None:
            print(f"{name:44s}")
            continue
        print(f"{name:44s} {gain:6.1f} dB {predicted_range_m(OBSERVED_M, gain):7.1f} m")

    print(f"\nfloor is {floor:.1f} dB below the direct coupling (measured 2.68%)")
    print("range goes as the 4th root: 12 dB -> 2x, 24 dB -> 4x, 40 dB -> 10x")
