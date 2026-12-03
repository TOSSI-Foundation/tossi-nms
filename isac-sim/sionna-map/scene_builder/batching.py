# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0

"""Solve many receiver positions in one call instead of one at a time.

A PathSolver call carries a fixed cost - building acceleration structures, dispatching to the
LLVM backend - that does not grow with the number of receivers in the scene. Solving one
position at a time pays that cost per position. Measured on the 929 m scene at max_depth 3:

      N      total      per position     speedup
      1      0.25 s        247.4 ms         1.0x
      4      0.29 s         73.4 ms         3.4x
     16      3.13 s         28.0 ms
     32      4.15 s         37.1 ms
     64      5.60 s         50.0 ms

Measured over 112 positions on the GPU, best of three runs each, with the ray budget scaled by
the batch so every configuration does the same amount of work. The curve is a broad basin
between 4 and 16 and climbs again after it: at 64 a batched solve is slower than solving one
position at a time. DEFAULT_BATCH sits at 8, the best of the basin by median.

An earlier version of this table showed the opposite - returns still improving at 128 - because
the budget was not scaled then. samples_per_src is rays per transmitter per solve, not per
receiver, so a larger batch split one budget more ways and looked faster for the same reason it
was less accurate: it was doing less work.

With the budget scaled the results are identical. Against the same positions solved one at a
time, over the 23 real positions of the 19 August run: 0.00 dB maximum and 0.00 dB mean, with
every path count and interaction tally matching, at batch 8 and batch 64 alike. Before the
scaling that same comparison was 5.23 dB at the weakest position. An earlier check over only
four positions had reported 1.22e-04 dB and missed it entirely.

This module is the pure part: how to divide the work and where each position's answer sits in
the result. The solving is left to the caller because it needs Sionna, and the indexing is what
actually goes wrong. Every array a solve returns has a receiver axis, and it is not in the same
place in each of them - `a` is [rx, rx_ant, tx, tx_ant, path, time], `tau` is [rx, tx, path],
and `interactions` is [depth, rx, tx, path], where the receiver axis is second. Slicing the
wrong axis produces a full-looking answer for the wrong position, which is the failure this
module exists to make impossible to write by accident.
"""
from __future__ import annotations

from typing import Iterator, Sequence

import numpy as np

# The bottom of the basin. Measured at 28.0 ms per position at 16 and 50.0 ms at 64, against
# 43.0 ms unbatched - past about sixteen a batched solve is slower than no batching at all, so
# this is a floor to sit in rather than a ceiling to approach.
DEFAULT_BATCH = 8

# The receiver axis of each array a solve hands back. Named rather than remembered: getting one
# of these wrong returns a plausible answer for the wrong position.
RX_AXIS = {"a": 0, "tau": 0, "interactions": 1, "vertices": 2}


def budget_for(sp, n_receivers, *, batched=True):
    """The solver parameters for one batch, with the ray budget scaled to its receivers.

    samples_per_src is rays cast per transmitter per solve - not per receiver. A batch of n
    receivers sharing one budget is found by roughly a fraction 1/n of the rays each, discovers
    fewer paths, and reports less energy than the same position solved alone. Scaling by n makes
    a batched solve agree with an unbatched one exactly.

    Scaled by the receivers actually in the batch rather than by the requested batch size: the
    last batch is usually short, and handing it a full batch's budget would make its positions
    disagree with the rest.
    """
    out = dict(sp or {})
    if batched and n_receivers > 1:
        out["samples_per_src"] = int(out.get("samples_per_src", 1000000)) * int(n_receivers)
    return out


def chunks(items: Sequence, size: int = DEFAULT_BATCH) -> Iterator[list]:
    """Split work into batches, preserving order.

    The last batch is short rather than padded. Padding would mean solving positions nobody
    asked about and then remembering to discard them, and forgetting to discard them is a
    silent wrong answer rather than a crash.
    """
    if size < 1:
        raise ValueError(f"batch size must be at least 1, got {size}")
    items = list(items)
    for i in range(0, len(items), size):
        yield items[i:i + size]


def batch_names(count: int, prefix: str = "_b") -> list[str]:
    """Names for a batch's receivers.

    Prefixed so they cannot collide with a scene's own named receiver, which stays in place
    across batches and would otherwise be removed by a cleanup that guessed at names.
    """
    return [f"{prefix}{i}" for i in range(count)]


def slice_rx(array, index: int, kind: str):
    """One receiver's slice of a solve result, keeping the array's rank.

    Rank is preserved because linkkpi's reductions expect the full shape - handing them a
    squeezed array makes them read the transmitter axis as the receiver one and return a
    confident wrong number rather than an error.
    """
    if kind not in RX_AXIS:
        raise ValueError(f"unknown array kind {kind!r}; expected one of {sorted(RX_AXIS)}")
    a = np.asarray(array)
    axis = RX_AXIS[kind]
    if a.ndim <= axis:
        raise ValueError(f"{kind} has {a.ndim} dimensions, too few to hold a receiver axis "
                         f"at {axis}")
    if not 0 <= index < a.shape[axis]:
        raise IndexError(f"receiver {index} is outside {kind} with {a.shape[axis]} receivers")
    return np.take(a, [index], axis=axis)


def plan(n_positions: int, size: int = DEFAULT_BATCH) -> dict:
    """What a batched run will do, before it does it.

    Reported so a long solve can say how long it expects to be rather than going quiet, and so
    the batch size actually in use is visible - a caller that passes 1 has turned batching off
    and should be able to see that they did.
    """
    if n_positions < 0:
        raise ValueError("n_positions must not be negative")
    size = max(1, int(size))
    n_batches = (n_positions + size - 1) // size
    return {
        "positions": n_positions,
        "batch_size": size,
        "batches": n_batches,
        "last_batch": (n_positions % size) or (size if n_positions else 0),
        "batched": size > 1 and n_positions > 1,
    }
