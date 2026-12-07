"""Draws web/icon.png (home screen icon) with the standard library only.

Run: python3 tools/make_icon.py
"""
import os
import struct
import zlib

SIZE = 180
BG = (22, 24, 27)
TRACK = (5, 5, 6)
CAP = (216, 218, 221)
ACCENT = (255, 154, 46)


def make():
    px = [[BG] * SIZE for _ in range(SIZE)]

    def rect(x0, y0, x1, y1, color):
        for y in range(max(0, y0), min(SIZE, y1)):
            row = px[y]
            for x in range(max(0, x0), min(SIZE, x1)):
                row[x] = color

    # three faders at different levels
    for i, level in enumerate((0.35, 0.65, 0.5)):
        cx = 45 + i * 45
        rect(cx - 3, 30, cx + 3, 150, TRACK)
        cy = int(150 - level * 120)
        rect(cx - 15, cy - 9, cx + 15, cy + 9, ACCENT if i == 1 else CAP)
        rect(cx - 10, cy - 1, cx + 10, cy + 1, BG)
    return px


def write_png(path, px):
    raw = b"".join(b"\x00" + bytes(c for p in row for c in p) for row in px)

    def chunk(tag, data):
        return (struct.pack(">I", len(data)) + tag + data +
                struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF))

    png = (b"\x89PNG\r\n\x1a\n" +
           chunk(b"IHDR", struct.pack(">IIBBBBB", SIZE, SIZE, 8, 2, 0, 0, 0)) +
           chunk(b"IDAT", zlib.compress(raw, 9)) +
           chunk(b"IEND", b""))
    with open(path, "wb") as f:
        f.write(png)


if __name__ == "__main__":
    out = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "web", "icon.png")
    write_png(out, make())
    print("wrote", os.path.normpath(out))
