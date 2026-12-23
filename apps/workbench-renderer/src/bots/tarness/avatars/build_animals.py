"""Build the Tarness "logo face" animal avatars.

The Tarness T-mark reads like a little face: two half-closed horizontal eye slits
with a gap in the middle, and two slanted parallel strokes below as a lopsided
mouth. These six animal tiles keep that exact flat, rounded-square style — solid
tile color, flat geometric head, slit eyes and double-slash mouth — so they sit
next to the official orange / ink logo tiles as one family.

Raw art (AI-generated 1536x1536, prompts in NOTES.md) is kept out of the repo;
pass the folder holding `<name>.png` files:

    python build_animals.py "<raw dir>" "<output dir>"

Each source is flattened to the exact tile color (flood-fill from the corners),
cut to a rounded square (same corner radius as the official logo) and trimmed to 256px.
"""
from __future__ import annotations

import sys
from pathlib import Path

from PIL import Image, ImageDraw

SIZE = 256
WORK = 768  # work at 3x, then LANCZOS down to 256
RADIUS_RATIO = 0.225  # matches the official LOGO tile corners

# name -> target tile colour (the flat background we snap the generated art onto)
ANIMALS: dict[str, tuple[int, int, int]] = {
    "cat": (245, 196, 90),       # #F5C45A warm butter
    "shiba": (232, 154, 87),     # #E89A57 brand orange
    "panda": (168, 216, 185),    # #A8D8B9 mint
    "penguin": (126, 196, 232),  # #7EC4E8 ice blue
    "rabbit": (243, 183, 198),   # #F3B7C6 soft pink
    "frog": (220, 239, 208),     # #DCEFD0 pale grass green
}


def rounded_mask(size: int) -> Image.Image:
    mask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(mask).rounded_rectangle(
        (0, 0, size - 1, size - 1), radius=round(size * RADIUS_RATIO), fill=255
    )
    return mask


def build_one(source: Path, target: tuple[int, int, int], out_path: Path) -> None:
    image = Image.open(source).convert("RGB")
    image = image.resize((WORK, WORK), Image.Resampling.LANCZOS)
    # Snap the slightly noisy generated background to the exact flat tile colour.
    # Four corner seeds cover any vignette; threshold 30 only catches background pixels.
    for seed in ((0, 0), (WORK - 1, 0), (0, WORK - 1), (WORK - 1, WORK - 1)):
        ImageDraw.floodfill(image, seed, target, thresh=30)
    image = image.convert("RGBA")
    image.putalpha(rounded_mask(WORK))
    image = image.resize((SIZE, SIZE), Image.Resampling.LANCZOS)
    image.save(out_path)


def main() -> None:
    raw_dir = Path(sys.argv[1])
    out_dir = Path(sys.argv[2])
    out_dir.mkdir(parents=True, exist_ok=True)
    for name, color in ANIMALS.items():
        source = raw_dir / f"{name}.png"
        if not source.exists():
            raise SystemExit(f"missing raw avatar: {source}")
        build_one(source, color, out_dir / f"tarness-{name}.png")
    print("wrote", sorted(f"tarness-{name}.png" for name in ANIMALS))


if __name__ == "__main__":
    main()