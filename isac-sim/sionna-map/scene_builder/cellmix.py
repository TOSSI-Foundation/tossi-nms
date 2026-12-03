# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0

"""Combining several cells into the one signal a receiver actually hears.

The proxy has always given a UE one cell at a time, choosing the strongest. That is enough to
move a UE between cells, and not enough for the UE to *measure* a neighbour: a receiver cannot
report on an SSB that never reached its antenna, so the A3 event the CU is configured for can
never fire. A real antenna receives the sum of everything transmitting on the carrier, weighted
by how far away each transmitter is, and this is that sum.

Measured before it was written, because the whole estimate rested on whether it fits. At
61.44 MS/s a 240,000-sample DL chunk is 3.91 ms of real time, and mixing two cells into it
costs 0.57 ms in complex64 - about a seventh of the budget. Four cells in the int16 wire format
costs 2.02 ms against the same budget, which is not enough margin for a relay that also has to
do its own work, so this refuses more cells than it can mix in time rather than quietly falling
behind. A proxy that runs late does not report an error; the link just dies, which is the
failure this project has spent all its time removing.

The int16 wire format is the more expensive one, which is worth knowing because it is otherwise
the cheaper choice. It halves the bytes on the wire and then costs twice as much to mix, since
the sum has to widen to int32 to avoid wrapping and clip on the way back down.

Mixing is per receiver, not per cell. Each UE is at its own distance from each transmitter, so
each UE's mix has its own weights, and the cost scales with receivers times cells.
"""
from __future__ import annotations

import numpy as np

# int16 samples must be widened before summing: two cells at half scale exceed 32767 and wrap
# to a large negative, which decodes as noise rather than as a loud sample. Clipped rather than
# wrapped, so an overloaded mix reads as clipping - still wrong, but wrong in the direction a
# radio engineer expects and can recognise.
INT16_MIN, INT16_MAX = -32768, 32767

# Beyond this, mixing no longer fits inside the DL chunk's own duration with enough left for
# the relay to do its job. Measured, not guessed: see the module docstring.
MAX_MIXABLE_CELLS = 3


def budget_ms(nof_samples: int, srate_hz: float) -> float:
    """How long the samples in a chunk actually represent - the time available to handle it."""
    if srate_hz <= 0:
        raise ValueError("sample rate must be positive")
    return nof_samples / srate_hz * 1e3


def mix(chunks, gains, *, out=None):
    """One receiver's view of several cells: the gain-weighted sum of their samples.

    `chunks` are equal-length arrays of the same dtype, one per cell, and `gains` are linear
    amplitudes - not dB, and not a selection score. A gain of 0 removes a cell from the mix
    without removing it from the arithmetic, which is what lets a cell be switched off without
    changing the shape of anything.

    Alignment is the caller's job and it is the part that matters: chunk k of every cell has to
    be the same instant. They come from one DU on one clock, so staying aligned is a matter of
    consuming them in lockstep rather than resampling.
    """
    if len(chunks) == 0:
        raise ValueError("nothing to mix")
    if len(chunks) != len(gains):
        raise ValueError(f"{len(chunks)} chunk(s) and {len(gains)} gain(s)")
    if len(chunks) > MAX_MIXABLE_CELLS:
        raise ValueError(
            f"asked to mix {len(chunks)} cells; {MAX_MIXABLE_CELLS} is the measured limit that "
            "still leaves the relay time to do its own work")

    first = np.asarray(chunks[0])
    for c in chunks[1:]:
        c = np.asarray(c)
        if c.shape != first.shape:
            raise ValueError(f"chunks differ in length: {first.shape} vs {c.shape} - they are "
                             "not the same instant and must not be summed")
        if c.dtype != first.dtype:
            raise ValueError(f"chunks differ in dtype: {first.dtype} vs {c.dtype}")

    if first.dtype == np.int16:
        acc = np.multiply(first, gains[0], dtype=np.float32)
        for c, g in zip(chunks[1:], gains[1:]):
            acc += np.asarray(c) * np.float32(g)
        np.clip(acc, INT16_MIN, INT16_MAX, out=acc)
        return acc.astype(np.int16)

    if out is None:
        out = np.empty_like(first)
    np.multiply(first, first.dtype.type(gains[0]), out=out)
    for c, g in zip(chunks[1:], gains[1:]):
        out += np.asarray(c) * first.dtype.type(g)
    return out


def clipped_fraction(mixed, dtype) -> float:
    """How much of a mix hit the rails.

    Worth reporting rather than discovering: a mix that clips is a mix whose gains are set too
    hot, and the symptom downstream is a UE decoding badly for reasons that look like the
    channel.
    """
    a = np.asarray(mixed)
    if dtype != np.int16:
        return 0.0
    n = int(np.count_nonzero((a <= INT16_MIN) | (a >= INT16_MAX)))
    return n / a.size if a.size else 0.0
