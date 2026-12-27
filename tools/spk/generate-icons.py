#!/usr/bin/env python3
"""生成 WsShGo SPK 所需全套 PNG 图标（零第三方依赖）。

图标与 Web 端品牌标记一致：深蓝圆角方块 + 白色终端提示符 ">_"。
输出：spk/icons/PACKAGE_ICON.PNG(72)、PACKAGE_ICON_256.PNG(256)、
      ui/images/icon_{16,24,32,48,64,72,96,128,256}.png
"""
import os
import struct
import sys
import zlib

# 设计画布尺寸：所有尺寸按此比例绘制，避免小尺寸失真。
CANVAS = 256
BG = (26, 111, 179, 255)       # 与 tokens.css --wssh-accent 一致
FG = (240, 246, 252, 255)      # 终端提示符白色
CORNER = 56                    # 圆角半径（相对 256 画布）
STROKE = 20                    # 提示符描边宽度


def write_png(path, width, height, pixels):
    """按 RGBA 字节串写标准 PNG（IHDR + IDAT + IEND）。"""
    def chunk(tag, data):
        return (struct.pack(">I", len(data)) + tag + data
                + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF))

    raw = b"".join(
        b"\x00" + pixels[row * width * 4:(row + 1) * width * 4]
        for row in range(height)
    )
    with open(path, "wb") as handle:
        handle.write(b"\x89PNG\r\n\x1a\n")
        handle.write(chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)))
        handle.write(chunk(b"IDAT", zlib.compress(raw, 9)))
        handle.write(chunk(b"IEND", b""))


def inside_rounded_rect(x, y, size, radius):
    """判断点 (x,y) 是否在圆角矩形内。"""
    if x < radius and y < radius:
        return (x - radius) ** 2 + (y - radius) ** 2 <= radius ** 2
    if x > size - radius and y < radius:
        return (x - (size - radius)) ** 2 + (y - radius) ** 2 <= radius ** 2
    if x < radius and y > size - radius:
        return (x - radius) ** 2 + (y - (size - radius)) ** 2 <= radius ** 2
    if x > size - radius and y > size - radius:
        return (x - (size - radius)) ** 2 + (y - (size - radius)) ** 2 <= radius ** 2
    return 0 <= x < size and 0 <= y < size


def dist_to_segment(px, py, x1, y1, x2, y2):
    """点到线段距离，用于绘制等宽提示符笔画。"""
    dx, dy = x2 - x1, y2 - y1
    length_sq = dx * dx + dy * dy
    if length_sq == 0:
        return ((px - x1) ** 2 + (py - y1) ** 2) ** 0.5
    t = max(0.0, min(1.0, ((px - x1) * dx + (py - y1) * dy) / length_sq))
    return ((px - (x1 + t * dx)) ** 2 + (py - (y1 + t * dy)) ** 2) ** 0.5


def render(size):
    """生成 size×size 的 RGBA 像素串。"""
    scale = size / CANVAS
    half = STROKE / 2
    # 提示符 ">_" 的线段坐标（相对 256 画布）
    segments = [
        (68, 92, 118, 130),    # '>' 上笔
        (118, 130, 68, 168),   # '>' 下笔
        (138, 168, 198, 168),  # '_' 横线
    ]
    pixels = bytearray(size * size * 4)
    for row in range(size):
        cy = (row + 0.5) / scale
        for col in range(size):
            cx = (col + 0.5) / scale
            idx = (row * size + col) * 4
            if not inside_rounded_rect(cx, cy, CANVAS, CORNER):
                continue  # 透明背景
            color = BG
            if any(dist_to_segment(cx, cy, *seg) <= half for seg in segments):
                color = FG
            pixels[idx:idx + 4] = bytes(color)
    return bytes(pixels)


def main():
    out_dir = sys.argv[1] if len(sys.argv) > 1 else os.path.join(
        os.path.dirname(os.path.abspath(__file__)), "icons"
    )
    ui_dir = sys.argv[2] if len(sys.argv) > 2 else os.path.join(
        os.path.dirname(os.path.abspath(__file__)), "ui", "images"
    )
    os.makedirs(out_dir, exist_ok=True)
    os.makedirs(ui_dir, exist_ok=True)

    write_png(os.path.join(out_dir, "PACKAGE_ICON.PNG"), 72, 72, render(72))
    write_png(os.path.join(out_dir, "PACKAGE_ICON_256.PNG"), 256, 256, render(256))
    for size in (16, 24, 32, 48, 64, 72, 96, 128, 256):
        write_png(os.path.join(ui_dir, f"icon_{size}.png"), size, size, render(size))
    print(f"图标已生成: {out_dir}, {ui_dir}")


if __name__ == "__main__":
    main()
