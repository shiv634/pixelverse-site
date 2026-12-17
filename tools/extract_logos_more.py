#!/usr/bin/env python3
"""Adds Qube Studios and Annapurna Studios to the client logos, same treatment as the first eight
(extract_logos.py): pixels come from the supplied images, the white/transparent background is removed and the logo
is exported in tonal white. Usage: python3 tools/extract_logos_more.py"""
import os, numpy as np
from PIL import Image
from scipy import ndimage as ndi

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "site", "assets", "img", "logos")
SRC = {"qube-studios": "/mnt/user-data/uploads/47cf6a4e-image.png",
       "annapurna-studios": "/mnt/user-data/uploads/2ec39af3-image.png"}
TARGET_H, TARGET_W = 120, 420

def lum(c):
    c = c.astype(np.float32) / 255.0
    return 0.2126 * c[..., 0] + 0.7152 * c[..., 1] + 0.0722 * c[..., 2]

for name, path in SRC.items():
    im = Image.open(path).convert("RGBA"); a = np.array(im).astype(np.int16)
    rgb, al = a[..., :3], a[..., 3]
    # "ink" = opaque and not near-white (the supplied backgrounds are white or transparent)
    dist_white = (255 - rgb).max(axis=2)
    cov = np.clip(dist_white / 120.0, 0, 1) * (al / 255.0)
    m = cov > .5
    lab, n = ndi.label(ndi.binary_dilation(m, iterations=2))
    sizes = ndi.sum(m, lab, range(1, n + 1))
    m &= np.isin(lab, [i + 1 for i, s in enumerate(sizes) if s > 10])
    ys, xs = np.where(m); pad = 4
    x0, x1 = max(xs.min() - pad, 0), min(xs.max() + 1 + pad, m.shape[1]); y0, y1 = max(ys.min() - pad, 0), min(ys.max() + 1 + pad, m.shape[0])
    c = rgb[y0:y1, x0:x1]; mm = m[y0:y1, x0:x1]
    edge = ndi.binary_dilation(mm, iterations=1) & ~mm
    alpha = np.where(mm, 1.0, np.where(edge, cov[y0:y1, x0:x1], 0.0))
    L = lum(c); lo, hi = np.percentile(L[mm], 3), np.percentile(L[mm], 97)
    Ln = np.clip((L - lo) / max(hi - lo, 1e-3), 0, 1)
    v = 0.60 + 0.40 * Ln
    if hi - lo < 0.2: v = np.full_like(v, 0.80)
    out = np.zeros(c.shape[:2] + (4,), np.uint8)
    out[..., :3] = (v[..., None] * 255).astype(np.uint8); out[..., 3] = (alpha * 255).astype(np.uint8)
    img = Image.fromarray(out, "RGBA")
    r = min((170 if name.startswith("anna") else TARGET_H) / img.height, TARGET_W / img.width, 1.0)
    img = img.resize((max(1, round(img.width * r)), max(1, round(img.height * r))), Image.LANCZOS)
    img.save(f"{OUT}/{name}.png", optimize=True); img.save(f"{OUT}/{name}.webp", quality=90, method=6)
    print(name, img.size, f"L[{lo:.2f},{hi:.2f}]")
sheet = Image.new("RGBA", (1300, 220), (5, 6, 11, 255)); x = 30
for k in ["kaminho", "total", "qube-studios", "annapurna-studios"]:
    lg = Image.open(f"{OUT}/{k}.png"); sheet.alpha_composite(lg, (x, 40)); x += lg.width + 50
sheet.convert("RGB").save("/tmp/logos_sheet.png")
