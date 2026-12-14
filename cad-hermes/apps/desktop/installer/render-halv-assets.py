"""Render the HALV installer bitmap variants from the brand team's favicon."""

import argparse
from pathlib import Path

from PIL import Image, ImageOps


def render(favicon, output):
    output.mkdir(parents=True, exist_ok=True)
    with Image.open(favicon) as source:
        icon = source.convert("RGBA")
    icon.save(output / "icon.png")
    icon.save(output / "icon.ico", sizes=[(n, n) for n in (16, 24, 32, 48, 64, 128, 256)])

    mask = ImageOps.invert(icon.convert("L"))
    mask = mask.point(lambda value: min(255, max(0, value - 12) * 255 // 170))
    mask = mask.crop(mask.getbbox())
    for dark in (False, True):
        for scale in (1, 2):
            canvas = Image.new("RGB", (600 * scale, 196 * scale), "#151517" if dark else "#ffffff")
            mark = mask.resize((180 * scale, round(180 * scale * mask.height / mask.width)), Image.Resampling.LANCZOS)
            canvas.paste("#ffffff" if dark else "#0b496d", (210 * scale, (canvas.height - mark.height) // 2), mark)
            suffix = ("-dark" if dark else "") + ("-2x" if scale == 2 else "")
            canvas.save(output / f"brand{suffix}.png")

    sidebar = Image.new("RGB", (164, 314), "#ffffff")
    mark = mask.resize((112, round(112 * mask.height / mask.width)), Image.Resampling.LANCZOS)
    sidebar.paste("#0b496d", (26, (sidebar.height - mark.height) // 2), mark)
    sidebar.save(output / "uninstaller-sidebar.png")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("favicon", type=Path)
    args = parser.parse_args()
    render(args.favicon, Path(__file__).parent / "assets" / "halv")
