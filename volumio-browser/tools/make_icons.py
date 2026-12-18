"""Generate the Android launcher icons from tools/icon-source.png.

The source is a square 320x320 image with a circular badge on a white
background. Legacy launcher icons use the square image; the adaptive
foreground layer scales the badge so its dark ring fits the 66dp safe zone.
"""

from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
RES = ROOT / "app" / "src" / "main" / "res"
SOURCE = ROOT / "tools" / "icon-source.png"

LEGACY_SIZES = {
    "mdpi": 48,
    "hdpi": 72,
    "xhdpi": 96,
    "xxhdpi": 144,
    "xxxhdpi": 192,
}

ADAPTIVE_LAYER_SIZES = {
    "mdpi": 108,
    "hdpi": 162,
    "xhdpi": 216,
    "xxhdpi": 324,
    "xxxhdpi": 432,
}

# The dark ring occupies about 299 of the 320 source pixels. 70.6dp keeps the
# ring just inside the 66dp adaptive-icon safe zone.
ICON_DP_IN_LAYER = 70.6


def circular_mask(size: int) -> Image.Image:
    mask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(mask).ellipse((0, 0, size - 1, size - 1), fill=255)
    return mask


def load_source() -> Image.Image:
    return Image.open(SOURCE).convert("RGB")


def save_legacy(source: Image.Image) -> None:
    for density, size in LEGACY_SIZES.items():
        folder = RES / f"mipmap-{density}"
        folder.mkdir(parents=True, exist_ok=True)
        image = source.resize((size, size), Image.Resampling.LANCZOS)
        image.save(folder / "ic_launcher.png")

        round_image = image.convert("RGBA")
        round_image.putalpha(circular_mask(size))
        round_image.save(folder / "ic_launcher_round.png")


def save_adaptive_foreground(source: Image.Image) -> None:
    source_rgba = source.convert("RGBA")
    source_rgba.putalpha(circular_mask(source.width))

    for density, layer_size in ADAPTIVE_LAYER_SIZES.items():
        folder = RES / f"mipmap-{density}"
        folder.mkdir(parents=True, exist_ok=True)

        icon_size = round(layer_size * ICON_DP_IN_LAYER / 108)
        image = source_rgba.resize((icon_size, icon_size), Image.Resampling.LANCZOS)

        layer = Image.new("RGBA", (layer_size, layer_size), (0, 0, 0, 0))
        offset = (layer_size - icon_size) // 2
        layer.alpha_composite(image, (offset, offset))
        layer.save(folder / "ic_launcher_foreground.png")


def main() -> None:
    source = load_source()
    save_legacy(source)
    save_adaptive_foreground(source)

    preview_folder = ROOT / "docs"
    preview_folder.mkdir(exist_ok=True)
    source.resize((512, 512), Image.Resampling.LANCZOS).save(preview_folder / "icon-512.png")


if __name__ == "__main__":
    main()
