"""Generate a cozy, fluffy purple wool ball icon (512x512 RGBA PNG) using pure Python stdlib."""
import math
import os
import struct
import zlib

SIZE = 512
SAMPLES = 2


def clamp(v, lo=0.0, hi=1.0):
    return lo if v < lo else hi if v > hi else v


def lerp(a, b, t):
    return a + (b - a) * t


def mix_rgb(c1, c2, t):
    t = clamp(t)
    return (
        lerp(c1[0], c2[0], t),
        lerp(c1[1], c2[1], t),
        lerp(c1[2], c2[2], t),
    )


def sdf_round_rect(px, py, cx, cy, hw, hh, r):
    dx = abs(px - cx) - hw + r
    dy = abs(py - cy) - hh + r
    return math.hypot(max(dx, 0.0), max(dy, 0.0)) + min(max(dx, dy), 0.0) - r


def smin(a, b, k=26.0):
    h = clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0)
    return lerp(b, a, h) - k * h * (1.0 - h)


# Fluffy cloud-like scalloped wool puffs arranged organically in a ball
PUFFS = [
    (256, 256, 118),
    # Ring of soft outer wool bumps
    (256, 146, 62),
    (326, 166, 60),
    (368, 224, 58),
    (362, 294, 58),
    (316, 348, 60),
    (256, 366, 62),
    (194, 348, 60),
    (148, 294, 58),
    (144, 224, 58),
    (186, 166, 60),
    # Soft inner puff texture lobes
    (220, 212, 46),
    (294, 210, 44),
    (214, 290, 46),
    (298, 292, 46),
    (256, 250, 50),
]


def wool_sdf(x, y):
    d = 1e9
    for cx, cy, r in PUFFS[:11]:
        di = math.hypot(x - cx, y - cy) - r
        d = smin(d, di, 18.0)
    return d


def strand_curl(x, y, cx, cy, rx, ry, rot, thickness=5.2):
    """Distance to an arc segment simulating soft woven yarn curl."""
    ca, sa = math.cos(rot), math.sin(rot)
    dx, dy = x - cx, y - cy
    lx = dx * ca + dy * sa
    ly = -dx * sa + dy * ca
    # Evaluate arc sampled smoothly
    best = 1e9
    for i in range(13):
        t = -1.05 + (i / 12.0) * 2.1
        px = math.cos(t) * rx
        py = math.sin(t) * ry
        dist = math.hypot(lx - px, ly - py)
        if dist < best:
            best = dist
    return best - thickness


CURLS = [
    (226, 206, 46, 34, -0.45, 5.0),
    (286, 200, 42, 32, 0.55, 4.8),
    (258, 254, 56, 38, -0.15, 5.5),
    (208, 286, 44, 30, 0.4, 4.8),
    (302, 290, 46, 32, -0.5, 4.8),
    (256, 330, 44, 22, 0.12, 4.5),
]


def sample_pixel(x, y):
    bg_dist = sdf_round_rect(x, y, 256, 256, 224, 224, 108)
    if bg_dist > 1.0:
        return (0, 0, 0, 0)

    # Cozy deep obsidian-plum gradient background
    gt = clamp((x * 0.3 + y * 0.7) / SIZE)
    r, g, b = mix_rgb((42, 34, 58), (20, 18, 28), gt)

    # Soft dreamy lavender halo behind the wool ball
    gd = math.hypot(x - 256, y - 248)
    halo = math.exp(-(gd * gd) / (2.0 * 165.0 * 165.0)) * 0.42
    r, g, b = mix_rgb((r, g, b), (168, 138, 252), halo)

    # Subtle outer rounded frame bevel
    if bg_dist > -4.5:
        bt = clamp((bg_dist + 4.5) / 3.0)
        r, g, b = mix_rgb((r, g, b), (148, 126, 215), 0.36 * (1.0 - bt * 0.45))

    # Soft drop shadow under fluffy wool ball
    sd = wool_sdf(x - 4, y - 14)
    if sd < 42.0:
        shadow = clamp(1.0 - (sd + 6.0) / 48.0)
        r, g, b = mix_rgb((r, g, b), (10, 6, 20), shadow * shadow * 0.55)

    # Fluffy wool body
    wd = wool_sdf(x, y)
    if wd < 2.2:
        # Soft pillowy spherical shading (light from upper-left)
        nx = (x - 236.0) / 145.0
        ny = (y - 224.0) / 145.0
        nz_sq = max(0.0, 1.0 - (nx * nx + ny * ny) * 0.68)
        nz = math.sqrt(nz_sq)
        light = clamp(nx * -0.45 + ny * -0.5 + nz * 0.85, 0.0, 1.0)

        # Delicate fluffy fiber rim glow
        rim = clamp(1.0 - max(0.0, -wd) / 28.0)
        edge_fluff = (rim ** 2.2) * (0.55 + 0.45 * clamp(-ny * 0.8 + 0.3))

        # Lush lavender-to-royal-violet wool colors
        base = mix_rgb((88, 62, 168), (186, 162, 255), light ** 0.92)
        base = mix_rgb(base, (226, 212, 255), edge_fluff * 0.46)

        # Subtle inner puff pillowing
        puff_shade = 0.0
        for cx, cy, pr in PUFFS[11:]:
            pd = math.hypot(x - cx, y - cy) / pr
            if pd < 1.35:
                puff_shade += (1.0 - clamp(pd / 1.35)) * 0.16
        base = mix_rgb(base, (238, 228, 255), clamp(puff_shade, 0.0, 0.34))

        # Cozy soft yarn strand grooves + sunlit top edge highlights
        for cx, cy, rx, ry, rot, thick in CURLS:
            cd = strand_curl(x, y, cx, cy, rx, ry, rot, thick)
            if cd < 3.5:
                groove = clamp(1.0 - abs(cd) / 3.5)
                base = mix_rgb(base, (66, 44, 134), groove * 0.34)
            # Highlight right above strand groove
            cd_hi = strand_curl(x + 2.5, y + 4.0, cx, cy, rx, ry, rot, thick * 0.65)
            if cd_hi < 3.2:
                hi = clamp(1.0 - abs(cd_hi) / 3.2)
                base = mix_rgb(base, (242, 234, 255), hi * 0.32)

        # Soft velvety micro-grain (deterministic trig noise for wool texture!)
        grain = (
            math.sin(x * 0.29 + y * 0.17) * math.cos(y * 0.31 - x * 0.13)
            + 0.5 * math.sin(x * 0.61 - y * 0.53)
        ) * 0.028
        base = (
            clamp(base[0] + grain * 255.0, 0, 255),
            clamp(base[1] + grain * 255.0, 0, 255),
            clamp(base[2] + grain * 255.0, 0, 255),
        )

        # Anti-aliased outer fluffy blend
        cov = clamp((2.0 - wd) / 2.6)
        r, g, b = mix_rgb((r, g, b), base, cov)

    # Subtle cute tiny trailing yarn tail curling down-right
    tail_d = strand_curl(x, y, 368, 362, 34, 22, 0.85, 5.5)
    if tail_d < 2.2:
        tcov = clamp((2.2 - tail_d) / 2.4)
        # Shade slightly so tail feels plush & dimensional
        tcol = mix_rgb((128, 98, 224), (218, 200, 255), clamp((385 - y) / 55.0))
        r, g, b = mix_rgb((r, g, b), tcol, tcov)

    alpha = clamp(1.0 - bg_dist)
    return (r, g, b, alpha * 255.0)


def write_png(path, w, h, rgba_bytes):
    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    raw = bytearray()
    stride = w * 4
    for y in range(h):
        raw.append(0)
        raw.extend(rgba_bytes[y * stride:(y + 1) * stride])

    with open(path, "wb") as f:
        f.write(b"\x89PNG\r\n\x1a\n")
        f.write(chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0)))
        f.write(chunk(b"IDAT", zlib.compress(bytes(raw), 6)))
        f.write(chunk(b"IEND", b""))


def main():
    out = os.path.join(os.path.dirname(__file__), "icon.png")
    buf = bytearray(SIZE * SIZE * 4)
    idx = 0
    inv = 1.0 / (SAMPLES * SAMPLES)
    for y in range(SIZE):
        for x in range(SIZE):
            sr = sg = sb = sa = 0.0
            for sy in range(SAMPLES):
                for sx in range(SAMPLES):
                    px = x + (sx + 0.5) / SAMPLES
                    py = y + (sy + 0.5) / SAMPLES
                    r, g, b, a = sample_pixel(px, py)
                    wa = a / 255.0
                    sr += r * wa
                    sg += g * wa
                    sb += b * wa
                    sa += a
            sa *= inv
            if sa > 0.5:
                w = sa / 255.0 * (SAMPLES * SAMPLES)
                buf[idx] = int(clamp(sr / w, 0, 255))
                buf[idx + 1] = int(clamp(sg / w, 0, 255))
                buf[idx + 2] = int(clamp(sb / w, 0, 255))
                buf[idx + 3] = int(clamp(sa, 0, 255))
            idx += 4
    write_png(out, SIZE, SIZE, buf)
    print(f"Generated fluffy Wool icon: {out} ({os.path.getsize(out)} bytes)")


if __name__ == "__main__":
    main()
