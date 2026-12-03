# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0

"""Animated TOSSI logo (animated WebP) built from the flat PNG.
The swan and the lotus are cut out pixel by pixel, the spots they leave are
inpainted, the sea ripples underneath, then the swan glides/bobs and the lotus
sways on top. The ring and lettering never move."""
import math, sys
import numpy as np, cv2
from PIL import Image

SRC, OUT = sys.argv[1], sys.argv[2]
src = np.array(Image.open(SRC).convert("RGBA"))
H, W = src.shape[:2]
rgb = src[:, :, :3].copy()
CX, CY, R_IN = 252, 253, 200
FRAMES, MS = 24, 90

yy, xx = np.mgrid[0:H, 0:W]
inner = (xx - CX) ** 2 + (yy - CY) ** 2 < R_IN ** 2
notwhite = rgb.min(axis=2) < 228

def poly(pts):
    m = np.zeros((H, W), np.uint8)
    cv2.fillPoly(m, [np.array(pts, np.int32)], 1)
    return m.astype(bool)

# swan: every coloured pixel inside its outline, trimmed at its waterline. The
# waterline per column is the bottom of its white body plus the hull outline and
# shading; without the trim a block of sea moves along with the swan.
swan_zone = poly([(214, 84), (464, 84), (464, 382), (194, 382), (194, 232), (214, 232)]) & inner
swan_obj = cv2.morphologyEx((swan_zone & notwhite).astype(np.uint8), cv2.MORPH_CLOSE, np.ones((5, 5), np.uint8))
cnts, _ = cv2.findContours(swan_obj, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
swan_full = np.zeros((H, W), np.uint8)
cv2.drawContours(swan_full, [c for c in cnts if cv2.contourArea(c) > 2000], -1, 1, thickness=-1)
BODY = (250, 327)                                   # a pixel of the white body
_, lab = cv2.connectedComponents((~notwhite & swan_zone).astype(np.uint8), connectivity=4)
body = lab == lab[BODY[1], BODY[0]]
has = body.any(axis=0)
bottom = np.where(has, H - 1 - np.argmax(body[::-1], axis=0), 0)
water = np.where(has, bottom + 16, 300)[None, :]
swan_full = cv2.dilate(swan_full, np.ones((3, 3), np.uint8)).astype(bool) & swan_zone & (yy <= water)

lotus_zone = poly([(88, 100), (216, 100), (216, 224), (172, 224), (172, 266), (134, 266), (134, 224), (88, 224)])
lotus_obj = cv2.dilate((lotus_zone & notwhite).astype(np.uint8), np.ones((3, 3), np.uint8)).astype(bool) & lotus_zone
PIVOT = (153.0, 266.0)

# background with both objects removed
hole = (swan_full | lotus_obj).astype(np.uint8) * 255
hole = cv2.dilate(hole, np.ones((3, 3), np.uint8))
base = cv2.inpaint(rgb, hole, 7, cv2.INPAINT_TELEA)

def layer(mask):
    a = np.zeros((H, W, 4), np.uint8)
    a[:, :, :3] = rgb
    a[:, :, 3] = cv2.GaussianBlur(mask.astype(np.uint8) * 255, (3, 3), 0)
    return a

swan_l, lotus_l = layer(swan_full), layer(lotus_obj)

def over(dst, lay):
    a = lay[:, :, 3:4].astype(np.float32) / 255.0
    return (lay[:, :, :3] * a + dst * (1 - a)).astype(np.uint8)

# sea: the wave lines are horizontal, so a sideways shift is invisible; a swell
# that lifts and drops each column, travelling along the sea, makes them move
SEA0, SEA1, LAMBDA, AMP = 318, 470, 126.0, 4.2
sea = inner & (yy >= SEA0) & (yy < SEA1)
dist = np.sqrt((xx - CX) ** 2 + (yy - CY) ** 2)
# calm where the sea meets the sky and where it meets the ring
ramp = (np.clip((yy - SEA0) / 18.0, 0, 1) * np.clip((R_IN - 3 - dist) / 16.0, 0, 1)).astype(np.float32)

frames = []
for f in range(FRAMES):
    t = f / FRAMES
    fr = base.copy()
    ph = 2 * math.pi * (xx / LAMBDA - t) + yy / 34.0
    my = (yy + AMP * ramp * np.sin(ph)).astype(np.float32)
    mx = (xx + 1.6 * ramp * np.cos(ph)).astype(np.float32)
    moved = cv2.remap(base, mx, my, cv2.INTER_CUBIC, borderMode=cv2.BORDER_REFLECT)
    # never pull ring pixels into the sea
    ok = sea & inner[np.clip(my.round().astype(int), 0, H - 1), np.clip(mx.round().astype(int), 0, W - 1)]
    fr[ok] = moved[ok]
    # lotus sway around the stem
    ang = 2.6 * math.sin(2 * math.pi * t + 0.8)
    M = cv2.getRotationMatrix2D(PIVOT, ang, 1.0)
    fr = over(fr, cv2.warpAffine(lotus_l, M, (W, H), flags=cv2.INTER_CUBIC, borderValue=(0, 0, 0, 0)))
    # swan glide + bob
    dx, dy = 3.0 * math.sin(2 * math.pi * t), 1.8 * math.sin(4 * math.pi * t)
    M = np.float32([[1, 0, dx], [0, 1, dy]])
    fr = over(fr, cv2.warpAffine(swan_l, M, (W, H), flags=cv2.INTER_CUBIC, borderValue=(0, 0, 0, 0)))
    # ring, lettering and outside stay exactly as the original
    out = src.copy()
    out[:, :, :3][inner] = fr[inner]
    frames.append(Image.fromarray(out, "RGBA"))

frames[0].save(OUT, save_all=True, append_images=frames[1:], duration=MS, loop=0, quality=90, method=6)
frames[0].save(OUT.replace(".webp", "-f0.png")); frames[6].save(OUT.replace(".webp", "-f6.png"))
print("frames", len(frames))
