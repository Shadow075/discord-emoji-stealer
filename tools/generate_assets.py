"""Generate crisp PNG icons for the Discord Emoji Stealer extension using pure Python stdlib."""
from pathlib import Path
import math
import struct
import zlib

OUT_DIR = Path(__file__).resolve().parent.parent / "extension" / "icons"
SIZES = [16, 32, 48, 96, 128]


def png_chunk(chunk_type: bytes, data: bytes) -> bytes:
    crc = zlib.crc32(chunk_type + data) & 0xFFFFFFFF
    return struct.pack(">I", len(data)) + chunk_type + data + struct.pack(">I", crc)


def write_png(path: Path, width: int, height: int, rgba: bytes) -> None:
    raw = bytearray()
    stride = width * 4
    for y in range(height):
        raw.append(0)  # filter type None
        raw.extend(rgba[y * stride : (y + 1) * stride])
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    idat = zlib.compress(bytes(raw), level=9)
    png = b"\x89PNG\r\n\x1a\n" + png_chunk(b"IHDR", ihdr) + png_chunk(b"IDAT", idat) + png_chunk(b"IEND", b"")
    path.write_bytes(png)


def clamp(v: float, lo: float = 0.0, hi: float = 1.0) -> float:
    return lo if v < lo else hi if v > hi else v


def smoothstep(edge0: float, edge1: float, x: float) -> float:
    t = clamp((x - edge0) / (edge1 - edge0))
    return t * t * (3.0 - 2.0 * t)


def mix(a: float, b: float, t: float) -> float:
    return a + (b - a) * t


def blend(dst: list[float], color: tuple[float, float, float], alpha: float) -> None:
    a = clamp(alpha)
    if a <= 0.0:
        return
    inv = 1.0 - a
    da = dst[3]
    out_a = a + da * inv
    if out_a <= 1e-6:
        return
    for i in range(3):
        dst[i] = (color[i] * a + dst[i] * da * inv) / out_a
    dst[3] = out_a


def sd_rounded_box(px: float, py: float, cx: float, cy: float, hx: float, hy: float, r: float) -> float:
    qx = abs(px - cx) - hx + r
    qy = abs(py - cy) - hy + r
    outside = math.hypot(max(qx, 0.0), max(qy, 0.0))
    inside = min(max(qx, qy), 0.0)
    return outside + inside - r


def sd_circle(px: float, py: float, cx: float, cy: float, r: float) -> float:
    return math.hypot(px - cx, py - cy) - r


def sd_segment(px: float, py: float, ax: float, ay: float, bx: float, by: float) -> float:
    pax, pay = px - ax, py - ay
    bax, bay = bx - ax, by - ay
    denom = bax * bax + bay * bay
    h = 0.0 if denom == 0 else clamp((pax * bax + pay * bay) / denom)
    return math.hypot(pax - bax * h, pay - bay * h)


def sample_pixel(u: float, v: float, aa: float) -> tuple[int, int, int, int]:
    # u, v in [0, 1]
    dst = [0.0, 0.0, 0.0, 0.0]

    # Rounded squircle background tile
    d_bg = sd_rounded_box(u, v, 0.5, 0.5, 0.455, 0.455, 0.24)
    a_bg = smoothstep(aa, -aa, d_bg)
    if a_bg > 0:
        # Discord Blurple -> Zen Indigo-Coral subtle diagonal gradient
        grad_t = clamp(u * 0.55 + v * 0.55 - 0.05)
        r = mix(0.345, 0.48, grad_t)
        g = mix(0.396, 0.29, grad_t)
        b = mix(0.949, 0.90, grad_t)

        # Subtle top glow
        glow = math.exp(-((u - 0.35) ** 2 + (v - 0.22) ** 2) / 0.16) * 0.22
        r = clamp(r + glow * 0.85)
        g = clamp(g + glow * 0.88)
        b = clamp(b + glow)
        blend(dst, (r, g, b), a_bg)

        # Soft inner rim highlight
        rim = smoothstep(0.032, 0.0, abs(d_bg + 0.012)) * (1.0 - v * 0.6) * 0.28
        blend(dst, (1.0, 1.0, 1.0), rim * a_bg)

    # Emoji face circle (upper-center, slightly tilted left)
    fcx, fcy, fr = 0.485, 0.45, 0.285
    d_face = sd_circle(u, v, fcx, fcy, fr)
    a_face = smoothstep(aa, -aa, d_face)
    if a_face > 0:
        fy = clamp((v - (fcy - fr)) / (2 * fr))
        # Warm vibrant emoji gold gradient
        er = mix(1.0, 0.98, fy)
        eg = mix(0.89, 0.67, fy)
        eb = mix(0.32, 0.16, fy)
        # Soft drop shadow offset below face inside tile
        blend(dst, (er, eg, eb), a_face)

        # Rosy cheeks
        d_cl = sd_circle(u, v, fcx - 0.155, fcy + 0.075, 0.052)
        d_cr = sd_circle(u, v, fcx + 0.155, fcy + 0.075, 0.052)
        blend(dst, (1.0, 0.48, 0.42), smoothstep(0.06, -0.02, min(d_cl, d_cr)) * 0.42 * a_face)

        # Expressive happy eyes
        d_el = sd_circle(u, v, fcx - 0.098, fcy - 0.04, 0.038)
        d_er = sd_circle(u, v, fcx + 0.098, fcy - 0.04, 0.038)
        eye_a = smoothstep(aa, -aa, min(d_el, d_er)) * a_face
        blend(dst, (0.20, 0.13, 0.09), eye_a)
        # Eye sparkle
        d_sl = sd_circle(u, v, fcx - 0.11, fcy - 0.053, 0.014)
        d_sr = sd_circle(u, v, fcx + 0.086, fcy - 0.053, 0.014)
        blend(dst, (1.0, 1.0, 1.0), smoothstep(aa, -aa, min(d_sl, d_sr)) * 0.92 * a_face)

        # Smile arc (lower half of a ring)
        scx, scy = fcx, fcy + 0.03
        d_ring = abs(math.hypot(u - scx, v - scy) - 0.115) - 0.022
        if v > scy + 0.015:
            smile_a = smoothstep(aa, -aa, d_ring) * a_face
            blend(dst, (0.20, 0.13, 0.09), smile_a)
        # Rounded smile endpoints
        cap_l = sd_circle(u, v, scx - 0.113, scy + 0.018, 0.022)
        cap_r = sd_circle(u, v, scx + 0.113, scy + 0.018, 0.022)
        blend(dst, (0.20, 0.13, 0.09), smoothstep(aa, -aa, min(cap_l, cap_r)) * a_face)

    # Small emerald download badge in bottom-right corner
    bcx, bcy, br = 0.725, 0.725, 0.215
    d_badge_ring = sd_circle(u, v, bcx, bcy, br + 0.032)
    blend(dst, (0.14, 0.15, 0.22), smoothstep(aa, -aa, d_badge_ring) * 0.85 * a_bg)
    d_badge = sd_circle(u, v, bcx, bcy, br)
    a_badge = smoothstep(aa, -aa, d_badge)
    if a_badge > 0:
        gt = clamp((v - (bcy - br)) / (2 * br))
        blend(dst, (mix(0.24, 0.09, gt), mix(0.86, 0.67, gt), mix(0.55, 0.42, gt)), a_badge)

        # Crisp white down arrow inside badge
        d_stem = sd_segment(u, v, bcx, bcy - 0.095, bcx, bcy + 0.055) - 0.032
        d_head_l = sd_segment(u, v, bcx - 0.085, bcy - 0.005, bcx, bcy + 0.08) - 0.029
        d_head_r = sd_segment(u, v, bcx + 0.085, bcy - 0.005, bcx, bcy + 0.08) - 0.029
        d_bar = sd_segment(u, v, bcx - 0.088, bcy + 0.112, bcx + 0.088, bcy + 0.112) - 0.024
        d_arrow = min(d_stem, d_head_l, d_head_r, d_bar)
        blend(dst, (1.0, 1.0, 1.0), smoothstep(aa, -aa, d_arrow) * a_badge)

    return (
        int(round(clamp(dst[0]) * 255)),
        int(round(clamp(dst[1]) * 255)),
        int(round(clamp(dst[2]) * 255)),
        int(round(clamp(dst[3]) * 255)),
    )


def render_icon(size: int) -> bytes:
    # 2x2 supersampling for crisp edges even at 16px
    sub = 2 if size >= 32 else 4
    aa = 1.0 / (size * 1.4)
    buf = bytearray(size * size * 4)
    idx = 0
    for y in range(size):
        for x in range(size):
            sr = sg = sb = sa = 0
            for sy in range(sub):
                for sx in range(sub):
                    u = (x + (sx + 0.5) / sub) / size
                    v = (y + (sy + 0.5) / sub) / size
                    r, g, b, a = sample_pixel(u, v, aa)
                    sr += r * a
                    sg += g * a
                    sb += b * a
                    sa += a
            count = sub * sub
            avg_a = sa / count
            if avg_a > 0:
                buf[idx] = int(round(sr / sa))
                buf[idx + 1] = int(round(sg / sa))
                buf[idx + 2] = int(round(sb / sa))
                buf[idx + 3] = int(round(avg_a))
            idx += 4
    return bytes(buf)


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    for size in SIZES:
        out = OUT_DIR / f"icon-{size}.png"
        write_png(out, size, size, render_icon(size))
        print(f"Generated {out.name} ({out.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
