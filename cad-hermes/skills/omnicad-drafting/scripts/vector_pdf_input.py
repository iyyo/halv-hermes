"""Read supported monochrome PDF sheet paths and glyphs in page coordinates."""

import math
import re
from dataclasses import dataclass
from pathlib import Path

from pypdf import PdfReader


SUPPORTED = set("m l h S f* q Q w gs RG rg j J BT ET Tf Tm TD Tj".split())


@dataclass
class Text:
    value: str
    point: tuple
    height: float
    angle: float
    style: str


def read_fonts(page):
    fonts = {}
    resources = page["/Resources"]
    if "/Font" not in resources:
        return fonts
    for name, ref in resources["/Font"].items():
        font = ref.get_object()
        if font.get("/Encoding") != "/Identity-H":
            raise ValueError("Unsupported font encoding.")
        cmap = font["/ToUnicode"].get_data()
        if b"beginbfrange" in cmap:
            raise ValueError("This PDF uses an unsupported font mapping.")
        mapping = {}
        for group in re.findall(rb"beginbfchar(.*?)endbfchar", cmap, re.S):
            for code, value in re.findall(rb"<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>", group):
                mapping[int(code, 16)] = bytes.fromhex(value.decode()).decode("utf-16-be")
        descendant = font["/DescendantFonts"][0].get_object()
        widths = {}
        values = iter(descendant.get("/W", []))
        for start in values:
            widths_or_end = next(values)
            if isinstance(widths_or_end, list):
                widths.update(enumerate(widths_or_end, start))
            else:
                width = next(values)
                if not 0 <= start <= widths_or_end <= 65535:
                    raise ValueError("Invalid font width range.")
                widths.update(dict.fromkeys(range(start, widths_or_end + 1), width))
        fonts[name] = mapping, widths, descendant.get("/DW", 1000)
    return fonts


def read_sheet(path: Path):
    page, = PdfReader(path).pages
    operations = page.get_contents().operations
    unknown = {op.decode() for _, op in operations} - SUPPORTED
    if unknown:
        raise ValueError(f"Unsupported PDF operators: {sorted(unknown)}")
    if (page.rotation or page["/Resources"].get("/XObject") or page.get("/Annots")
            or page.user_unit != 1 or list(page.cropbox) != list(page.mediabox)
            or any(page.mediabox.lower_left) or len(operations) > 500_000):
        raise ValueError("Unsupported PDF layout.")
    fonts = read_fonts(page)
    vectors, text, subpaths = [], [], []
    width = 0
    stack = []
    for args, op in operations:
        if op in (b"rg", b"RG") and any(args):
            raise ValueError("Only monochrome paths are supported.")
        if op == b"q":
            stack.append(width)
        elif op == b"Q":
            width = stack.pop()
        elif op == b"w":
            width = float(args[0])
        elif op == b"gs":
            state = page["/Resources"]["/ExtGState"][args[0]]
            if any(state.get(name, 1) != 1 for name in ("/CA", "/ca")):
                raise ValueError("Unsupported transparency.")
            width = float(state.get("/LW", width))
        elif op == b"m":
            subpaths.append([tuple(map(float, args))])
        elif op == b"l":
            subpaths[-1].append(tuple(map(float, args)))
        elif op == b"h":
            subpaths[-1].append(subpaths[-1][0])
        elif op in (b"S", b"f*"):
            vectors.append((subpaths, op == b"f*", width))
            subpaths = []
        elif op == b"Tf":
            font_name, size = args[0], float(args[1])
        elif op == b"Tm":
            a, b, c, d, x, y = map(float, args)
            if (a, b) != (d, -c) or not math.isclose(math.hypot(a, b), 1):
                raise ValueError("Unsupported text transform.")
            advance = 0
        elif op == b"TD":
            tx, ty = map(float, args)
            x, y = x + a * tx + c * ty, y + b * tx + d * ty
            advance = 0
        elif op == b"Tj":
            cmap, widths, default = fonts[font_name]
            raw = args[0].original_bytes
            codes = [int.from_bytes(raw[i:i + 2], "big") for i in range(0, len(raw), 2)]
            value = "".join(cmap[code] for code in codes)
            if value.strip():
                text.append(Text(value, (x + a * advance, y + b * advance),
                                 size * math.hypot(a, b), math.degrees(math.atan2(b, a)),
                                 "SYMBOL" if value in ("∅", "°") else "SONG"))
            advance += size * sum(widths.get(code, default) for code in codes) / 1000
    if not vectors:
        raise ValueError("No vector drawing.")
    return vectors, text, float(page.mediabox.width), float(page.mediabox.height)
