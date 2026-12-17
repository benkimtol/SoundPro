"""Draws the SoundPro app icons as PNG (no extra libraries needed)."""
import struct, zlib, sys, os

BG = (11, 13, 16)
BAR = (76, 201, 240)
# bars: (x centre, half height) in a 24-unit grid, same as the header logo
BARS = [(3, 2), (7, 6), (11, 9), (15, 4), (19, 1)]

def draw(size, pad):
    px = bytearray()
    s = size - 2 * pad
    r = s * 0.22
    for y in range(size):
        px.append(0)
        for x in range(size):
            # rounded square background (full bleed when pad == 0 -> maskable)
            lx, ly = x - pad, y - pad
            inside = 0 <= lx < s and 0 <= ly < s
            if inside and pad:
                cx = min(max(lx, r), s - r); cy = min(max(ly, r), s - r)
                inside = (lx - cx) ** 2 + (ly - cy) ** 2 <= r * r
            col = BG if (inside or pad == 0) else None
            if col:
                # bars drawn in the central 60 % of the icon
                u = (x - size * 0.2) / (size * 0.6) * 24
                v = (y - size * 0.2) / (size * 0.6) * 24
                for bx, hh in BARS:
                    if abs(u - bx) <= 1.1 and abs(v - 12) <= hh + 1.1:
                        col = BAR
                px += bytes(col) + b'\xff'
            else:
                px += b'\x00\x00\x00\x00'
    raw = zlib.compress(bytes(px), 9)
    def chunk(t, d):
        return struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)
    return b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', size, size, 8, 6, 0, 0, 0)) + chunk(b'IDAT', raw) + chunk(b'IEND', b'')

out = sys.argv[1]
for name, size, pad in [('icon-192.png', 192, 0), ('icon-512.png', 512, 0), ('icon-180.png', 180, 0), ('maskable-512.png', 512, 0)]:
    with open(os.path.join(out, name), 'wb') as f:
        f.write(draw(size, pad))
print('ok')
