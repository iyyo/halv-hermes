"""Match horizontal feature control frames from vector geometry and cell labels."""

from bisect import bisect_left, bisect_right
from dataclasses import dataclass
from itertools import pairwise
from math import isfinite
import re

from ezdxf.enums import TextEntityAlignment
from ezdxf.layouts import BaseLayout
from ezdxf.math import BoundingBox2d, Matrix44, Vec2, Vec3

from cad_dxf_dimension_limits import MAGNITUDE
from cad_external_views import _visible
from cad_pdf_part_evidence import _candidate


_VALUE = re.compile(rf'([Ø⌀∅Φφ]?)\s*({MAGNITUDE})')
_DATUM = re.compile('[A-Z]{1,2}')
_EPS = .002  # Allow rounded vector coordinates relative to the row height.


@dataclass(frozen=True)
class Frame:
    text: str
    value: float
    center: Vec3
    box: BoundingBox2d

    def candidate(self, handle: str, path: tuple, transform: Matrix44, sheet: tuple) -> dict | None:
        """Anchor the composite reading at the value cell, independent of font metrics."""
        x, y, _ = transform.transform(self.center)
        left, bottom, right, top = sheet
        if left <= x <= right and bottom <= y <= top:
            ratio = [(x - left) / (right - left), (top - y) / (top - bottom)]
            return _candidate(1, source='frame', handle=handle, insertPath=list(path),
                              text=self.text, value=self.value, originRatio=ratio)
        return None

    def model_box(self, transform: Matrix44) -> BoundingBox2d:
        return BoundingBox2d(transform.transform_vertices(Vec3(p) for p in self.box.rect_vertices()))


def _coordinates(token: dict) -> tuple[float, float]:
    entity = token['entity']
    if entity.dxftype() == 'TEXT':
        alignment, point, _ = entity.get_placement()
        if alignment == TextEntityAlignment.MIDDLE_CENTER:
            return point.x, point.y
    elif entity.dxf.attachment_point == 5:
        return entity.dxf.insert.x, entity.dxf.insert.y
    return token['x'], token['y']


def quadrilateral(points: list[Vec2], closed: bool) -> tuple[BoundingBox2d, str, bool] | None:
    """Classify an outer rectangle or a closed, slanted flatness symbol in path order."""
    if len(points) != 4 or not all(isfinite(v) for p in points for v in p):
        return None
    box = BoundingBox2d(points)
    if box.size.y <= 0 or box.size.x <= 0:
        return None
    eps = box.size.y * _EPS
    a, b, c, d = points
    if (a + c).distance(b + d) > eps:
        return None
    if abs(a.y - b.y) > eps:
        a, b, c, d = b, c, d, a
    if abs(a.y - b.y) > eps or abs(c.y - d.y) > eps:
        return None
    offset = abs(b.x - c.x)
    if offset <= eps and box.size.x > box.size.y:
        return box, 'outer', closed
    if closed and .15 < offset / box.size.y < 1.5 and abs(a.x - b.x) > box.size.y:
        return box, 'flatness', True
    return None


def _quadrilaterals(layout):
    for poly in layout.query('LWPOLYLINE'):
        if len(poly) != 4 or poly.has_arc or not _visible(layout.doc, poly):
            continue
        points = [Vec2(p) for p in poly.vertices_in_wcs()]
        if shape := quadrilateral(points, poly.closed):
            yield shape


def _position(center, size, circles, lines):
    """A circle alone or an ordinary pair of centerlines cannot establish position."""
    eps = size * .04
    radii = [r for p, r in circles if p.distance(center) <= eps and .12 * size < r < .4 * size]
    if len(radii) != 1:
        return False
    horizontal = vertical = False
    for a, b in lines:
        if (a + b).distance(center * 2) > 2 * eps or not radii[0] < a.distance(b) / 2 < size / 2:
            continue
        horizontal |= abs(a.y - b.y) <= eps
        vertical |= abs(a.x - b.x) <= eps
    return horizontal and vertical


def _reading(box, edges, labels, lines, circles, slants):
    if not 3 <= len(edges) <= 6 or len(labels) != len(edges) - 2:
        return None
    height = box.size.y
    cy = box.center.y
    for (left, right), (x, y, token) in zip(pairwise(edges[1:]), labels, strict=True):
        if not left < x < right or abs(x - (left + right) / 2) > height * .15:
            return None
        if abs(y - cy) > height * .15 or token['height'] > height:
            return None
    match = _VALUE.fullmatch(labels[0][2]['text'])
    if not match:
        return None
    number = match[2].replace(',', '.')
    value = float(number)
    if value <= 0 or not isfinite(value):
        return None
    symbol = Vec2((edges[0] + edges[1]) / 2, cy)
    size = min(edges[1] - edges[0], height)
    position = _position(symbol, size, circles, lines)
    flatness = [p for p in slants if p.center.distance(symbol) < .06 * size
                and .35 * size < p.size.x < size and .15 * size < p.size.y < .7 * size]
    datums = [token['text'] for _, _, token in labels[1:]]
    if match[1]:
        if not position or flatness or not datums or len(set(datums)) != len(datums):
            return None
        if not all(_DATUM.fullmatch(datum) for datum in datums):
            return None
        text = ' '.join(['位置度', 'Ø' + number, *datums])
    else:
        if position or len(flatness) != 1 or datums:
            return None
        text = '平面度 ' + number
    return Frame(text, value, Vec3((edges[1] + edges[2]) / 2, cy), box)


def dimension_frames(layout: BaseLayout, tokens: list[dict]) -> dict[str, Frame | None]:
    """Claim value handles per layout. Damaged tolerance cells cannot become hole diameters."""
    if not any(_VALUE.fullmatch(t['text']) for t in tokens):
        return {}
    outlines, slants = [], []
    for box, kind, closed in _quadrilaterals(layout):
        if kind == 'outer':
            outlines.append((box, closed))
        else:
            slants.append(box)
    if not outlines and not any(t['text'].startswith(tuple('Ø⌀∅Φφ')) for t in tokens):
        return {}
    labels = [(*_coordinates(t), {'handle': t['entity'].dxf.handle, 'height': t['height'], 'text': t['text']})
              for t in tokens]
    lines = [(Vec2(e.dxf.start), Vec2(e.dxf.end)) for e in layout.query('LINE') if _visible(layout.doc, e)]
    circles = [(Vec2(e.dxf.center), e.dxf.radius) for e in layout.query('CIRCLE') if _visible(layout.doc, e)]
    return match_frames(outlines, slants, labels, lines, circles)


def _damaged_values(box, dividers, inside, circles):
    """Only reserve a diameter beside a symbol or an empty symbol cell followed by datums."""
    left, cy = box.extmin.x, box.center.y
    height = box.size.y
    first = dividers[0]
    has_datum = any(_DATUM.fullmatch(t['text']) for _, _, t in inside)
    empty_symbol = all(x > first for x, _, _ in inside)
    for x, y, token in inside:
        match = _VALUE.fullmatch(token['text'])
        if not match or not match[1] or abs(y - cy) > height * .25:
            continue
        symbol = any(left < p.x < min(x, first) and abs(p.y - cy) < height * .15
                     and .1 * height < r < height * .45 for p, r in circles)
        if symbol or (empty_symbol and has_datum and len(dividers) >= 2 and first < x < dividers[1]):
            yield token['handle']


def _unboxed_values(labels, lines, circles, claimed):
    """A missing outline can leave the crosshair and both walls of a tolerance cell."""
    if not circles:
        return
    walls = [(a.x, (a.y + b.y) / 2, abs(a.y - b.y)) for a, b in lines
             if abs(a.x - b.x) <= abs(a.y - b.y) * _EPS and a.y != b.y]
    for x, y, token in labels:
        match = _VALUE.fullmatch(token['text'])
        if not match or not match[1] or token['handle'] in claimed:
            continue
        for left, cy, height in walls:
            if not left < x or abs(cy - y) > height * .15 or token['height'] > height:
                continue
            center = Vec2(left - height / 2, cy)
            if not _position(center, height, circles, lines):
                continue
            if any(abs(right - (2 * x - left)) < height * .15 and abs(ry - cy) < height * _EPS
                   and abs(h - height) < height * _EPS for right, ry, h in walls):
                yield token['handle']
                break


def match_frames(outlines: list[tuple[BoundingBox2d, bool]], slants: list[BoundingBox2d],
                 labels: list[tuple[float, float, dict]], lines: list[tuple[Vec2, Vec2]],
                 circles: list[tuple[Vec2, float]]) -> dict[str, Frame | None]:
    """Match in one coordinate system. A None entry reserves a damaged tolerance value."""
    labels = sorted(labels, key=lambda item: item[0])
    xs = [x for x, _, _ in labels]
    claimed = {}
    for box, closed in outlines:
        left, bottom = box.extmin
        right, top = box.extmax
        inside = [item for item in labels[bisect_right(xs, left):bisect_left(xs, right)]
                  if bottom < item[1] < top]
        if not inside or not any(_VALUE.fullmatch(t['text']) for _, _, t in inside):
            continue
        eps = box.size.y * _EPS
        dividers = sorted(a.x for a, b in lines if left + eps < a.x < right - eps and abs(a.x - b.x) <= eps
                          and abs(min(a.y, b.y) - bottom) <= eps and abs(max(a.y, b.y) - top) <= eps)
        if not dividers:
            continue
        edges = [left, *dividers, right]
        reading = _reading(box, edges, inside, lines, circles, slants) if closed else None
        if reading:
            handle = inside[0][2]['handle']
            claimed[handle] = reading if handle not in claimed else None
        else:
            for handle in _damaged_values(box, dividers, inside, circles):
                claimed[handle] = None
    for handle in _unboxed_values(labels, lines, circles, claimed):
        claimed[handle] = None
    return claimed
