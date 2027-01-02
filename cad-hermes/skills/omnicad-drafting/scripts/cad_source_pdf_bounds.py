"""Measure embedded TrueType dimension glyphs on the source PDF preview."""

from copy import copy
from dataclasses import dataclass
from io import BytesIO
from itertools import product
from struct import error as StructError

from fontTools.ttLib import TTFont, TTLibError
from pypdf import PageObject
from pypdf.errors import PdfReadError
from pypdf.generic import ContentStream, NameObject

from cad_pdf_dimension_text import Run, compatible_size, stacked_limits
from cad_valve_connection_pdf import _multiply, _transform
from cad_valve_table import point_origin_ratio


def text_extraction_page(page: PageObject, contents: ContentStream | None) -> PageObject:
    """Share parsed text instructions across visitors while preserving the original page stream."""
    if contents is None:
        return page
    text_page = copy(page)
    # pypdf uses bytes for text extraction so each font can decode its own strings.
    text_page[NameObject('/Contents')] = ContentStream(contents, page.pdf, 'bytes')
    return text_page


@dataclass
class _Fragment:
    text: str
    matrix: tuple
    size: float
    codes: bytes
    font: dict

    @property
    def origin(self) -> complex:
        return complex(*self.matrix[4:])

    @property
    def baseline(self) -> complex:
        return complex(*self.matrix[:2]) * self.size


def _advance(font: dict, cid: int) -> float:
    """PDF widths override the font program's advances for multi-glyph Tj."""
    widths = iter(font.get('/W', []))
    for first in widths:
        end = next(widths, None)
        if isinstance(end, list):
            if first <= cid < first + len(end):
                return float(end[cid - first]) / 1000
        else:
            width = next(widths, None)
            if first <= cid <= end:
                return float(width) / 1000
    return float(font.get('/DW', 1000)) / 1000


def _corners(part: _Fragment, fonts: dict):
    font = part.font['/DescendantFonts'][0].get_object()
    if font.get('/Subtype') != '/CIDFontType2' or font.get('/CIDToGIDMap', '/Identity') != '/Identity':
        return []
    key = id(font)
    if key not in fonts:
        data = font['/FontDescriptor']['/FontFile2'].get_data()
        fonts[key] = TTFont(BytesIO(data), lazy=True)
    face = fonts[key]
    units = face['head'].unitsPerEm
    offset = 0.0
    points = []
    for index in range(0, len(part.codes), 2):
        cid = int.from_bytes(part.codes[index:index + 2], 'big')
        glyph = face['glyf'][face.getGlyphName(cid)]
        if not glyph.numberOfContours and not part.text[index // 2].isspace():
            return []
        if glyph.numberOfContours:
            for x, y in product((glyph.xMin, glyph.xMax), (glyph.yMin, glyph.yMax)):
                points.append(_transform(part.matrix, ((offset + x / units) * part.size, y / units * part.size)))
        if index + 2 < len(part.codes):
            offset += _advance(font, cid)
    return points


class TextBounds:
    """Collect original Tj positions during the source reader's orientation pass."""

    def __init__(self, page: PageObject):
        self.page = page
        self._shows = []
        self._parts = {}
        self._fonts = {}
        self._state = {b'Tz': 100, b'Tc': 0, b'Ts': 0, b'Tr': 0}
        self._stack = []

    def before(self, op, args, cm, tm) -> None:
        if op == b'q':
            self._stack.append(self._state.copy())
        elif op == b'Q' and self._stack:
            self._state = self._stack.pop()
        elif op in self._state and args:
            self._state[op] = args[0]
        elif op == b'BT':
            self._shows.clear()
        elif op in (b'Tj', b'TJ'):
            # Omit uncertain geometry, including kerning arrays and shifted text.
            state = self._state
            supported = (op == b'Tj' and state[b'Tz'] == 100 and state[b'Tc'] == state[b'Ts'] == 0
                         and state[b'Tr'] == 0)
            codes = getattr(args[0], 'original_bytes', None) if supported and args else None
            self._shows.append((_multiply(cm, tm), codes))

    def visit(self, text: str, font: dict | None, size: float) -> None:
        value = text.strip()
        if not value:
            return
        shows, self._shows = self._shows, []
        if not font or font.get('/Encoding') != '/Identity-H' or not size or not shows:
            return
        if any(not codes or len(codes) % 2 for _, codes in shows):
            return
        if sum(len(codes) for _, codes in shows) != 2 * len(value):
            return
        start = 0
        for matrix, codes in shows:
            end = start + len(codes) // 2
            origin = point_origin_ratio(self.page, *matrix[4:])
            if origin:
                self._parts[tuple(origin)] = _Fragment(value[start:end], matrix, size, codes, font)
            start = end

    def _match(self, first: _Fragment, text: str) -> list[_Fragment]:
        """A separately drawn diameter sign may appear after the digits in stream order."""
        if first.text == text:
            return [first]
        if not text.startswith(first.text):
            return []
        if ' ' in text and '/' in text:
            fragments = {run: part for part in self._parts.values()
                         if (run := Run.from_pdf(part.text, part.matrix, part.size))}
            for base, upper, lower, merged in stacked_limits(list(fragments)):
                if text.endswith(merged.text):
                    nominal = text.removesuffix(merged.text) + base.text
                    parts = self._inline(first, nominal)
                    if parts and parts[-1] is fragments[base]:
                        return [*parts, fragments[upper], fragments[lower]]
        return self._inline(first, text)

    def _inline(self, first: _Fragment, text: str) -> list[_Fragment]:
        if first.text == text:
            return [first]
        nearby = []
        for part in self._parts.values():
            delta = (part.origin - first.origin) / first.baseline
            direction = part.baseline / first.baseline
            if (0 < delta.real < len(text) and abs(delta.imag) <= .18
                    and .5 <= direction.real <= 1.5 and abs(direction.imag) < .04):
                nearby.append((delta.real, part))
        parts = [first]
        joined = first.text
        # Match the candidate reader's half-em advance and baseline gap limit.
        # A missing symbol cannot be supplied by another cell on the same line.
        end = len(first.text) * .5
        for offset, part in sorted(nearby, key=lambda entry: entry[0]):
            if not compatible_size((part.baseline / first.baseline).real, joined, part.text):
                continue
            if not -.35 <= offset - end <= .45:
                break
            joined += part.text
            if not text.startswith(joined):
                break
            parts.append(part)
            if joined == text:
                return parts
            end = offset + len(part.text) * .5 * abs(part.baseline / first.baseline)
        return []

    def bounds(self, item: dict) -> dict[str, float] | None:
        """Return glyph edges in rotated crop coordinates, before the viewer's sideways turn."""
        first = self._parts.get((item['x'], item['y']))
        if not first or not first.baseline:
            return None
        points = []
        for part in self._match(first, item['text']):
            try:
                corners = _corners(part, self._fonts)
            except (LookupError, TypeError, ValueError, ArithmeticError, AssertionError,
                    OSError, StructError, TTLibError, PdfReadError):
                # Missing or invalid embedded metrics must not discard the reading.
                return None
            if not corners:
                return None
            for x, y in corners:
                ratio = point_origin_ratio(self.page, x, y)
                if not ratio:
                    return None
                points.append(ratio)
        if not points:
            return None
        xs, ys = zip(*points)
        if min(xs) < max(xs) and min(ys) < max(ys):
            return {'left': min(xs), 'top': min(ys), 'right': max(xs), 'bottom': max(ys)}
        return None
