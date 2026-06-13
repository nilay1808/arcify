#!/usr/bin/env python3
"""Generate the Arcify toolbar icons: a white arc on a violet-to-pink
gradient inside a rounded square. Pure stdlib so it runs anywhere.

Usage: python3 scripts/make_icons.py
"""
import math
import os
import struct
import zlib

SIZES = [16, 32, 48, 128]
SUPERSAMPLE = 4

TOP_COLOR = (139, 92, 246)  # violet
BOTTOM_COLOR = (236, 72, 153)  # pink
CORNER_RADIUS = 0.22  # of icon width
RING_INNER, RING_OUTER = 0.20, 0.34  # of icon width
GAP_CENTER_DEG, GAP_HALF_DEG = 45.0, 38.0  # opening faces bottom-right


def png_chunk(kind: bytes, data: bytes) -> bytes:
    chunk = struct.pack(">I", len(data)) + kind + data
    return chunk + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)


def write_png(path: str, size: int, pixels) -> None:
    raw = b"".join(
        b"\x00" + b"".join(struct.pack("4B", *px) for px in row) for row in pixels
    )
    with open(path, "wb") as f:
        f.write(b"\x89PNG\r\n\x1a\n")
        f.write(png_chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)))
        f.write(png_chunk(b"IDAT", zlib.compress(raw, 9)))
        f.write(png_chunk(b"IEND", b""))


def sample(x: float, y: float):
    """Color at normalized point (x, y) in [0, 1)^2, y pointing down."""
    # Rounded-square mask.
    r = CORNER_RADIUS
    cx = min(max(x, r), 1 - r)
    cy = min(max(y, r), 1 - r)
    if (x - cx) ** 2 + (y - cy) ** 2 > r * r:
        return (0, 0, 0, 0)

    # Diagonal gradient background.
    t = (x + y) / 2
    bg = tuple(round(a + (b - a) * t) for a, b in zip(TOP_COLOR, BOTTOM_COLOR))

    # White arc: a ring with a gap opening toward the bottom-right.
    dx, dy = x - 0.5, y - 0.5
    dist = math.hypot(dx, dy)
    if RING_INNER <= dist <= RING_OUTER:
        angle = math.degrees(math.atan2(dy, dx))
        delta = abs((angle - GAP_CENTER_DEG + 180) % 360 - 180)
        if delta > GAP_HALF_DEG:
            return (255, 255, 255, 255)
    return (*bg, 255)


def render(size: int):
    n = SUPERSAMPLE
    rows = []
    for py in range(size):
        row = []
        for px in range(size):
            acc = [0, 0, 0, 0]
            for sy in range(n):
                for sx in range(n):
                    c = sample((px + (sx + 0.5) / n) / size, (py + (sy + 0.5) / n) / size)
                    for i in range(4):
                        acc[i] += c[i]
            row.append(tuple(v // (n * n) for v in acc))
        rows.append(row)
    return rows


def main() -> None:
    out_dir = os.path.join(os.path.dirname(__file__), "..", "icons")
    os.makedirs(out_dir, exist_ok=True)
    for size in SIZES:
        path = os.path.join(out_dir, f"icon{size}.png")
        write_png(path, size, render(size))
        print(f"wrote {os.path.relpath(path)}")


if __name__ == "__main__":
    main()
