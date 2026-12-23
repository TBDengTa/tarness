"""Build the official Tarness logo avatar tiles (orange / ink).

Source art (user-supplied): H:\\唐博科技-视频图片\\Tarness\\LOGO(背景橙|黑).png
Usage: python build_avatars.py "<logo dir>" "<output dir>"

The rest of the Tarness avatar family (the six animal tiles with the same
"logo face" expression) is built by build_animals.py.
"""
from __future__ import annotations

import sys
from pathlib import Path

from PIL import Image

SIZE = 256
SS = 4  # supersample factor for crisp rounded edges
BIG = SIZE * SS


def official_tile(source: Image.Image) -> Image.Image:
    """Keep the official tile's own rounded silhouette and fill the cut-out mark white."""
    box = source.getchannel("A").getbbox()
    trimmed = source.crop(box) if box else source
    tile = trimmed.resize((BIG, BIG), Image.Resampling.LANCZOS)
    under = Image.new("RGBA", tile.size, (255, 255, 255, 255))
    under.putalpha(tile.getchannel("A"))
    return Image.alpha_composite(under, tile)


def finish(canvas: Image.Image, name: str, out_dir: Path) -> None:
    canvas.resize((SIZE, SIZE), Image.Resampling.LANCZOS).save(out_dir / f"tarness-{name}.png")


def main() -> None:
    logos = Path(sys.argv[1])
    out_dir = Path(sys.argv[2])
    out_dir.mkdir(parents=True, exist_ok=True)
    for name, filename in (("orange", "LOGO(背景橙).png"), ("ink", "LOGO(背景黑).png")):
        source = Image.open(logos / filename).convert("RGBA")
        tile = official_tile(source)
        finish(tile, name, out_dir)
    print("wrote", sorted(path.name for path in out_dir.glob("tarness-*.png")))


if __name__ == "__main__":
    main()