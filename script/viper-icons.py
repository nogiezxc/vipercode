"""Draw the Vipercode viper mark and regenerate every app icon channel.

Geometry matches packages/app/src/shell/ragestar/owl.tsx: one angular strike on a
faceted rounded tile. Rendered once at 1024 and downscaled with Lanczos so every
frame keeps the same edges.

Usage:  python script/viper-icons.py   (from the repository root)
"""
from __future__ import annotations

import math
import struct
from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1]
CHANNELS = [ROOT / "packages" / "desktop" / "icons" / name for name in ("prod", "beta", "dev")]

RENDER = 1024
TILE_RADIUS = 224
TILE_INSET = 64

# --- geometry, on a 256 grid, scaled by 4 ------------------------------------------------
GRID = 4

def g(*points: tuple[float, float]) -> list[tuple[float, float]]:
    return [(x * GRID, y * GRID) for x, y in points]

BODY = g((46, 212), (146, 188), (100, 122), (188, 72))
HEAD = g((168, 52), (228, 62), (184, 98))
EYE = g((212, 66), (224, 68), (216, 76))
TONGUE_A = g((228, 62), (252, 46), (242, 63))
TONGUE_B = g((228, 62), (252, 74), (240, 70))

TILE_A = "#0c130a"
TILE_B = "#142010"
RIM = "#a4e05a"
BODY_FROM = (61, 107, 42)      # #3d6b2a
BODY_MID = (111, 174, 60)      # #6fae3c
BODY_TO = (164, 224, 90)       # #a4e05a
HEAD_FROM = (143, 212, 74)     # #8fd44a
HEAD_TO = (196, 240, 116)      # #c4f074
TONGUE = (224, 36, 22)         # #e02416
BODY_WIDTH = 30 * GRID


def rounded_tile_mask(size: int) -> Image.Image:
    """The tile silhouette, inset like the SVG (64/1024, radius 224/1024)."""
    mask = Image.new("L", (size, size), 0)
    draw = ImageDraw.Draw(mask)
    scale = size / RENDER
    inset = TILE_INSET * scale
    radius = TILE_RADIUS * scale
    draw.rounded_rectangle([inset, inset, size - inset, size - inset], radius=radius, fill=255)
    return mask


def gradient(size: int, stops: list[tuple[float, float, float]]) -> Image.Image:
    """A vertical three-stop gradient strip, resized on demand."""
    strip = Image.new("RGB", (1, len(stops)))
    strip.putdata([stops[i] for i in range(len(stops))])
    return strip.resize((size, size), Image.NEAREST)


def render_base() -> Image.Image:
    """The mark at full render size."""
    image = Image.new("RGBA", (RENDER, RENDER), (0, 0, 0, 0))
    draw = ImageDraw.Draw(image)
    scale = RENDER / RENDER

    inset = TILE_INSET * scale
    radius = TILE_RADIUS * scale

    # Tile: dark base, then the left half slightly lifted, like the SVG's second facet.
    draw.rounded_rectangle([inset, inset, RENDER - inset, RENDER - inset], radius=radius, fill=TILE_A)
    mask = rounded_tile_mask(RENDER)
    facet = Image.new("RGBA", (RENDER, RENDER), (0, 0, 0, 0))
    facet_draw = ImageDraw.Draw(facet)
    facet_draw.rectangle([0, 0, RENDER // 2, RENDER], fill=TILE_B)
    facet.putalpha(Image.composite(facet.getchannel("A"), Image.new("L", (RENDER, RENDER), 0), mask))
    base = Image.new("RGBA", (RENDER, RENDER), (0, 0, 0, 0))
    base.alpha_composite(image)
    base.alpha_composite(facet, (0, 0))

    draw = ImageDraw.Draw(base)

    # Rim light.
    draw.rounded_rectangle(
        [inset, inset, RENDER - inset, RENDER - inset],
        radius=radius,
        outline=RIM,
        width=max(1, int(6 * scale)),
    )

    # Body ribbon: gradient through a thick polyline mask with round joints.
    body_mask = Image.new("L", (RENDER, RENDER), 0)
    body_draw = ImageDraw.Draw(body_mask)
    body_draw.line(BODY, fill=255, width=BODY_WIDTH, joint="curve")
    for point in (BODY[0], BODY[-1]):
        r = BODY_WIDTH // 2
        body_draw.ellipse([point[0] - r, point[1] - r, point[0] + r, point[1] + r], fill=255)

    body_gradient = gradient(RENDER, [BODY_FROM, BODY_MID, BODY_TO]).convert("RGBA")
    body = Image.new("RGBA", (RENDER, RENDER), (0, 0, 0, 0))
    body.paste(body_gradient, (0, 0), body_mask)
    base.alpha_composite(body)

    # Head wedge, eye, tongue.
    head_gradient = gradient(RENDER, [HEAD_FROM, HEAD_TO]).convert("RGBA")
    head = Image.new("RGBA", (RENDER, RENDER), (0, 0, 0, 0))
    ImageDraw.Draw(head).polygon(HEAD, fill=(255, 255, 255, 255))
    head.putalpha(Image.composite(head.getchannel("A"), Image.new("L", (RENDER, RENDER), 0), mask))
    tinted = Image.new("RGBA", (RENDER, RENDER), (0, 0, 0, 0))
    tinted.paste(head_gradient, (0, 0), head)
    base.alpha_composite(tinted)

    draw = ImageDraw.Draw(base)
    draw.polygon(EYE, fill=TILE_A)
    draw.polygon(TONGUE_A, fill=TONGUE)
    draw.polygon(TONGUE_B, fill=TONGUE)
    return base


def frame(size: int, base: Image.Image, *, transparent: bool = True) -> Image.Image:
    """One icon frame; below 48px the facets and tongue drop out and the body thickens."""
    if size < 48:
        # Simplified: tile + body only, heavier, no tongue or rim detail.
        simple = Image.new("RGBA", (RENDER, RENDER), (0, 0, 0, 0))
        draw = ImageDraw.Draw(simple)
        inset = TILE_INSET
        draw.rounded_rectangle([inset, inset, RENDER - inset, RENDER - inset], radius=TILE_RADIUS, fill=TILE_A)
        body_mask = Image.new("L", (RENDER, RENDER), 0)
        ImageDraw.Draw(body_mask).line(BODY, fill=255, width=int(BODY_WIDTH * 1.25), joint="curve")
        for point in (BODY[0], BODY[-1]):
            r = BODY_WIDTH // 2
            ImageDraw.Draw(body_mask).ellipse([point[0] - r, point[1] - r, point[0] + r, point[1] + r], fill=255)
        body = gradient(RENDER, [BODY_FROM, BODY_MID, BODY_TO]).convert("RGBA")
        layer = Image.new("RGBA", (RENDER, RENDER), (0, 0, 0, 0))
        layer.paste(body, (0, 0), body_mask)
        simple.alpha_composite(layer)
        head = Image.new("RGBA", (RENDER, RENDER), (0, 0, 0, 0))
        ImageDraw.Draw(head).polygon(HEAD, fill=HEAD_TO + (255,))
        simple.alpha_composite(head)
        return simple.resize((size, size), Image.LANCZOS)

    if transparent:
        return base.resize((size, size), Image.LANCZOS)
    # Windows Store logos want an opaque square canvas: paint the tile colour behind.
    flat = Image.new("RGBA", (RENDER, RENDER), TILE_A)
    flat.alpha_composite(base)
    return flat.resize((size, size), Image.LANCZOS)


def write_png(target: Path, size: int, base: Image.Image, *, transparent: bool = True) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    frame(size, base, transparent=transparent).save(target, "PNG")


def write_ico(target: Path, base: Image.Image, sizes: list[int]) -> None:
    frames = [frame(size, base) for size in sorted(set(sizes))]
    # Pillow writes 256 as 256; every other frame is scaled in place.
    frames[-1].save(target, format="ICO", sizes=[(s, s) for s in sorted(set(sizes))], append_images=frames[:-1])


def write_icns(target: Path, base: Image.Image) -> None:
    # PNG-compressed entries; the reader on every supported macOS accepts these.
    entries: list[tuple[bytes, bytes]] = [
        (b"icp4", 16), (b"icp5", 32), (b"ic07", 128), (b"ic08", 256), (b"ic09", 512), (b"ic10", 1024),
    ]
    blob = b"icns"
    chunks = b""
    for kind, size in entries:
        png = frame(size, base)
        import io

        out = io.BytesIO()
        png.save(out, "PNG")
        chunks += kind + struct.pack(">I", out.tell() + 8) + out.getvalue()
    blob += struct.pack(">I", len(chunks) + 8) + chunks
    target.write_bytes(blob)


# windows square tile sizes -> logo names
WINDOWS_TILES = {
    30: "Square30x30Logo.png",
    44: "Square44x44Logo.png",
    71: "Square71x71Logo.png",
    89: "Square89x89Logo.png",
    107: "Square107x107Logo.png",
    142: "Square142x142Logo.png",
    150: "Square150x150Logo.png",
    284: "Square284x284Logo.png",
    310: "Square310x310Logo.png",
    50: "StoreLogo.png",
}

IOS_SIZES = {
    "AppIcon-20x20@1x.png": 20,
    "AppIcon-20x20@2x-1.png": 40,
    "AppIcon-20x20@2x.png": 40,
    "AppIcon-20x20@3x.png": 60,
    "AppIcon-29x29@1x.png": 29,
    "AppIcon-29x29@2x-1.png": 58,
    "AppIcon-29x29@2x.png": 58,
    "AppIcon-29x29@3x.png": 87,
    "AppIcon-40x40@1x.png": 40,
    "AppIcon-40x40@2x-1.png": 80,
    "AppIcon-40x40@2x.png": 80,
    "AppIcon-40x40@3x.png": 120,
    "AppIcon-512@2x.png": 1024,
    "AppIcon-60x60@2x.png": 120,
    "AppIcon-60x60@3x.png": 180,
    "AppIcon-76x76@1x.png": 76,
    "AppIcon-76x76@2x.png": 152,
    "AppIcon-83.5x83.5@2x.png": 167,
}

ANDROID_DPI = {
    "mipmap-mdpi": 48,
    "mipmap-hdpi": 72,
    "mipmap-xhdpi": 96,
    "mipmap-xxhdpi": 144,
    "mipmap-xxxhdpi": 192,
}


def write_channel(channel: Path, base: Image.Image) -> None:
    channel.mkdir(parents=True, exist_ok=True)
    write_png(channel / "32x32.png", 32, base)
    write_png(channel / "64x64.png", 64, base)
    write_png(channel / "128x128.png", 128, base)
    write_png(channel / "128x128@2x.png", 256, base)
    write_png(channel / "icon.png", 512, base)
    write_png(channel / "dock.png", 512, base)
    write_ico(channel / "icon.ico", base, [16, 24, 32, 48, 64, 128, 256])
    write_icns(channel / "icon.icns", base)
    (channel / "icon.icon").mkdir(exist_ok=True)

    for size, name in WINDOWS_TILES.items():
        write_png(channel / name, size, base, transparent=False)

    for name, size in IOS_SIZES.items():
        write_png(channel / "ios" / name, size, base, transparent=False)

    for dpi, size in ANDROID_DPI.items():
        write_png(channel / "android" / dpi / "ic_launcher.png", size, base, transparent=False)
        write_png(channel / "android" / dpi / "ic_launcher_round.png", size, base, transparent=False)
        write_png(channel / "android" / dpi / "ic_launcher_foreground.png", size, base, transparent=False)


def main() -> None:
    base = render_base()
    for channel in CHANNELS:
        write_channel(channel, base)
        print(f"wrote {channel}")


if __name__ == "__main__":
    main()
