#!/usr/bin/env python3
"""comm_link.py - communication metrics of the scene's UEs from the ray-traced channel (comm_channel.py).

Defined, step by step:
  * Transmitted data: random information bits, 5G NR LDPC coded (Sionna PHY LDPC5GEncoder), QAM mapped.
  * Channel: the ray-traced power gain from every gNB to the UE at every resource block (comm_channel.py), the
    serving gNB the strongest one at each position; every other gNB interferes at full load on the same carrier.
  * Noise: thermal, kT x the UE noise figure per subcarrier.
  * SINR per resource element = serving EPRE x gain / (noise + sum of interferers' EPRE x gain).
  * Link adaptation, BLER, throughput: Sionna SYS. PHYAbstraction maps the per-RE SINR to an effective SINR (EESM)
    and to the transport-block error rate of the MCS (NR PDSCH, 64QAM table) from Sionna's precomputed BLER
    tables; OuterLoopLinkAdaptation chooses the MCS for a 10% BLER target from the ACK/NACK history. The UE is
    given every resource block of the slot (one UE at a time; scheduling between UEs is not modelled).
  * BER: a link-level simulation with Sionna PHY at the MCS link adaptation chose: coded bits mapped to QAM,
    sent one resource element each through its own SINR (per-subcarrier flat channel - the cyclic prefix covers
    the delay spread - perfect channel knowledge, interference as Gaussian noise), soft-demapped and LDPC decoded;
    the errors are counted before decoding (uncoded BER) and after it (coded BER).
One route position is one slot: the UE moves between slots, and link adaptation follows it from one to the next.

    python comm_link.py --channel channel.npz --out comm.json --epre-dbm 15.2 [--noise-figure-db 9] [--seed 1]
"""
import argparse
import json
import math
import time
from pathlib import Path

import numpy as np
import torch

K_B = 1.380649e-23
DATA_SYMBOLS = 12          # OFDM symbols carrying data in a 14-symbol slot (2 for DMRS)
CW_BITS = 3072             # coded bits per LDPC codeword in the BER simulation (a multiple of 2, 4, 6 and 8)
CW_PER_SLOT = 4


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--channel", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--epre-dbm", type=float, required=True, help="each gNB's energy per resource element")
    ap.add_argument("--epre-source", default="")
    ap.add_argument("--noise-figure-db", type=float, default=9.0)
    ap.add_argument("--bler-target", type=float, default=0.1)
    ap.add_argument("--seed", type=int, default=1)
    a = ap.parse_args()
    t0 = time.time()
    torch.manual_seed(a.seed)
    rng = np.random.default_rng(a.seed)
    dev = "cuda:0" if torch.cuda.is_available() else "cpu"

    import sionna
    import sionna.phy
    sionna.phy.config.seed = a.seed          # Sionna's own random draws (HARQ outcomes, noise) follow the run's seed
    from sionna.phy.fec.ldpc import LDPC5GDecoder, LDPC5GEncoder
    from sionna.phy.mapping import Demapper, Mapper
    from sionna.phy.nr.utils import MCSDecoderNR
    from sionna.sys import OuterLoopLinkAdaptation, PHYAbstraction

    z = np.load(a.channel)
    meta = json.loads(Path(a.channel).with_suffix(".json").read_text())
    g = z["gain"]                                                # [ue, step, gnb, prb]
    U, S, T, F = g.shape
    scs = float(meta["scs_hz"])
    n_sc = F * 12
    slot_s = 1e-3 * 15e3 / scs
    p_re = 10 ** ((a.epre_dbm - 30.0) / 10.0)
    n0 = K_B * 290.0 * 10 ** (a.noise_figure_db / 10.0) * scs
    mean_g = g.mean(axis=3)                                      # [ue, step, gnb]
    serving = mean_g.argmax(axis=2)                              # [ue, step]
    sig = np.take_along_axis(g, serving[:, :, None, None], axis=2)[:, :, 0, :] * p_re
    intf = g.sum(axis=2) * p_re - sig
    sinr_prb = np.maximum(sig / (n0 + intf), 1e-6)               # [ue, step, prb], linear
    no_path = mean_g.max(axis=2) <= 0.0

    phy = PHYAbstraction(device=dev)
    olla = OuterLoopLinkAdaptation(phy, num_ut=U, bler_target=a.bler_target, device=dev)
    mcs_dec = MCSDecoderNR()
    n_re = torch.full((U,), DATA_SYMBOLS * n_sc, dtype=torch.int32, device=dev)
    harq = torch.full((U,), -1, dtype=torch.int32, device=dev)
    sinr_eff_prev = None
    rows = {k: np.zeros((U, S)) for k in ("sinr_eff_db", "sinr_mean_db", "mcs", "se", "shannon", "tbler", "nack",
                                          "throughput_mbps", "ber_uncoded", "ber_coded", "bits")}
    codecs = {}
    t_ber = 0.0
    for s in range(S):
        mcs = olla(n_re, harq_feedback=harq, sinr_eff=sinr_eff_prev, mcs_table_index=1, mcs_category=1)
        sinr_re = np.repeat(sinr_prb[:, s, :], 12, axis=1)       # [ue, subcarrier]
        sinr_t = torch.tensor(np.broadcast_to(sinr_re.T[None, :, :, None], (DATA_SYMBOLS, n_sc, U, 1)).copy(),
                              dtype=torch.float32, device=dev)
        num_dec, harq, sinr_eff, tbler, _bler = phy(mcs, sinr=sinr_t, mcs_table_index=1, mcs_category=1)
        sinr_eff_prev = sinr_eff
        m_ord, rate = mcs_dec(mcs, torch.ones_like(mcs), torch.ones_like(mcs))
        se_ = (m_ord.float() * rate.float()).cpu().numpy()
        seff = sinr_eff.float().cpu().numpy()
        rows["sinr_eff_db"][:, s] = 10 * np.log10(np.maximum(seff, 1e-12))
        rows["sinr_mean_db"][:, s] = 10 * np.log10(np.mean(sinr_re, axis=1))
        rows["mcs"][:, s] = mcs.cpu().numpy()
        rows["se"][:, s] = se_
        rows["shannon"][:, s] = np.log2(1.0 + seff)
        rows["tbler"][:, s] = tbler.float().cpu().numpy()
        rows["nack"][:, s] = (harq.cpu().numpy() == 0).astype(float)
        rows["throughput_mbps"][:, s] = num_dec.float().cpu().numpy() / slot_s / 1e6
        # BER: the link-level chain at the chosen MCS.
        tb = time.time()
        for u in range(U):
            m = int(m_ord[u]); r = float(rate[u])
            k = int(min(max(round(r * CW_BITS), 24), CW_BITS - 1))
            key = (k, m)
            if key not in codecs:
                enc = LDPC5GEncoder(k, CW_BITS, device=dev)
                codecs[key] = (enc, LDPC5GDecoder(enc, hard_out=True, num_iter=20, device=dev),
                               Mapper("qam", m, device=dev), Demapper("app", "qam", m, device=dev))
            enc, dec, mapper, demapper = codecs[key]
            b = torch.randint(0, 2, (CW_PER_SLOT, k), device=dev, dtype=torch.float32)
            c = enc(b)
            x = mapper(c)                                        # [cw, n/m]
            n_sym = x.numel()
            sinr_sym = torch.tensor(sinr_re[u][np.arange(n_sym) % n_sc].reshape(x.shape), dtype=torch.float32, device=dev)
            no = 1.0 / sinr_sym
            noise = torch.complex(torch.randn_like(no), torch.randn_like(no)) * torch.sqrt(no / 2.0)
            llr = demapper(x + noise, no)
            rows["ber_uncoded"][u, s] = float(((llr > 0).float() != c).float().mean())
            rows["ber_coded"][u, s] = float((dec(llr) != b).float().mean())
            rows["bits"][u, s] = CW_PER_SLOT * k
        t_ber += time.time() - tb

    def stat(v):
        v = np.asarray(v, float)
        return {"mean": round(float(np.mean(v)), 4), "median": round(float(np.median(v)), 4),
                "p10": round(float(np.percentile(v, 10)), 4), "p90": round(float(np.percentile(v, 90)), 4)}
    ues = []
    for u in range(U):
        ach = np.cumsum(rows["nack"][u]) / np.arange(1, S + 1)
        ues.append({
            "name": meta["ues"][u]["name"], "route": meta["ues"][u]["route"], "route_length_m": meta["ues"][u]["route_length_m"],
            "lonlat": meta["lonlat"][u], "serving": [meta["gnbs"][int(i)]["name"] for i in serving[u]],
            "series": {"sinr_eff_db": np.round(rows["sinr_eff_db"][u], 2).tolist(), "sinr_mean_db": np.round(rows["sinr_mean_db"][u], 2).tolist(),
                       "mcs": rows["mcs"][u].astype(int).tolist(), "se": np.round(rows["se"][u], 3).tolist(),
                       "shannon": np.round(rows["shannon"][u], 3).tolist(), "tbler": np.round(rows["tbler"][u], 4).tolist(),
                       "tbler_achieved": np.round(ach, 4).tolist(), "nack": rows["nack"][u].astype(int).tolist(),
                       "throughput_mbps": np.round(rows["throughput_mbps"][u], 3).tolist(),
                       "ber_uncoded": rows["ber_uncoded"][u].tolist(), "ber_coded": rows["ber_coded"][u].tolist(),
                       "no_path": no_path[u].astype(int).tolist()},
            "summary": {"sinr_eff_db": stat(rows["sinr_eff_db"][u]), "throughput_mbps": stat(rows["throughput_mbps"][u]),
                        "bler_achieved": round(float(rows["nack"][u].mean()), 4),
                        "ber_uncoded": round(float(rows["ber_uncoded"][u].mean()), 6), "ber_coded": round(float(rows["ber_coded"][u].mean()), 6),
                        "spectral_efficiency": stat(rows["se"][u]), "shannon": stat(rows["shannon"][u]),
                        "no_path_share": round(float(no_path[u].mean()), 3)}})
    out = {"ok": True, "ues": ues, "steps": S, "slot_s": slot_s,
           "config": {"carrier_hz": meta["carrier_hz"], "prb": F, "scs_hz": scs, "bandwidth_hz": n_sc * scs, "panel": meta["panel"],
                      "gnbs": meta["gnbs"], "epre_dbm": a.epre_dbm, "epre_source": a.epre_source, "noise_figure_db": a.noise_figure_db,
                      "noise_dbm_per_re": round(10 * math.log10(n0) + 30, 2), "bler_target": a.bler_target, "seed": a.seed,
                      "data_symbols_per_slot": DATA_SYMBOLS, "mcs_table": "NR PDSCH, table 1 (64QAM)", "ber_codewords_per_slot": CW_PER_SLOT,
                      "ber_codeword_bits": CW_BITS, "solver": meta.get("solver")},
           "assumptions": [
               "Serving gNB: the strongest at each position; every other gNB interferes at full load on the same carrier.",
               f"UE noise figure {a.noise_figure_db:g} dB; noise {10 * math.log10(n0) + 30:.1f} dBm per resource element.",
               "Each UE is given every resource block of the slot (no scheduling between UEs); one route position is one slot.",
               "BER: per-subcarrier flat channel (the cyclic prefix covers the delay spread), perfect channel knowledge, interference as Gaussian noise.",
               "Sionna SYS BLER tables cover SINR -5 to 30 dB: the effective SINR is limited to that range."],
           "versions": {"sionna": getattr(sionna, "__version__", "?"), "torch": torch.__version__},
           "timing_s": {"channel": meta.get("seconds"), "link": round(time.time() - t0, 1), "ber": round(t_ber, 1)}}
    out["summary"] = {"sinr_eff_db_median": round(float(np.median(rows["sinr_eff_db"])), 2),
                      "throughput_mbps_mean": round(float(rows["throughput_mbps"].mean()), 2),
                      "bler_achieved": round(float(rows["nack"].mean()), 4),
                      "ber_coded": round(float(rows["ber_coded"].mean()), 6), "ber_uncoded": round(float(rows["ber_uncoded"].mean()), 6)}
    Path(a.out).write_text(json.dumps(out))
    print(json.dumps({"ok": True, **out["summary"], "timing_s": out["timing_s"]}))


if __name__ == "__main__":
    main()
