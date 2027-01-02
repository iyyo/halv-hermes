"""Locate dimension strokes in outlined valve tables and AutoCAD SHX annotations."""

from collections import defaultdict
from itertools import accumulate, pairwise
from math import hypot
import re

from pypdf import PageObject

from cad_valve_connection_pdf import _multiply, _page_paths
from cad_valve_table import point_origin_ratio


# Five samples along each supported CAD pen stroke on a ten-unit em square.
# Restrict matching to table cells. Unsupported fonts or extra strokes invalidate a cell.
STROKES = {
    3: {'L': (0, 10, 0, 10, 0, 0, 10, 0, 10, 0)},
    4: {'N': (0, 0, 0, 10, 10, 0, 10, 0, 10, 10),
        'Z': (0, 10, 10, 10, 0, 0, 0, 0, 10, 0),
        '1': (0, 8, 5, 9, 10, 10, 10, 10, 10, 0)},
    5: {'f': (10, 10, 5, 10, 2, 10, 0, 8, 0, 0)},
    14: {'D': (0, 0, 7, 10, 10, 6, 7, 0, 0, 0),
         '2': (1, 8, 2, 10, 8, 10, 9, 6, 10, 0),
         'b': (0, 8, 6, 10, 10, 6, 6, 0, 0, 2),
         'd': (10, 8, 4, 10, 0, 6, 4, 0, 10, 2)},
    15: {'3': (2, 10, 8, 6, 10, 3, 6, 0, 0, 2)},
    18: {'0': (4, 10, 0, 4, 6, 0, 9, 8, 4, 10)},
    23: {'6': (9, 8, 0, 6, 5, 0, 9, 5, 0, 3)},
    30: {'8': (4, 10, 8, 5, 4, 0, 7, 6, 4, 10)},
}


def _stroke(points: list) -> str:
    if points[0] == points[-1]:
        # Include the pen-close operation in the sample spacing of closed glyphs.
        points = [*points, points[0]]
    xs, ys = zip(*points)
    left, bottom = min(xs), min(ys)
    w, h = max(xs) - left, max(ys) - bottom
    if len(points) == 2:
        return '-' if not h and w else '|' if not w and h else '?'
    if not w or not h:
        return '?'
    samples = [points[round(n * (len(points) - 1) / 4)] for n in range(5)]
    values = [v for x, y in samples for v in ((x - left) * 10 / w, (y - bottom) * 10 / h)]
    matches = [char for char, model in STROKES.get(len(points), {}).items()
               if all(abs(a - b) < 1.55 for a, b in zip(values, model))]
    return matches[0] if len(matches) == 1 else '?'


def _grids(paths: list):
    horizontal, vertical = defaultdict(set), defaultdict(set)
    for path in paths:
        if len(path) != 2:
            continue
        (x, y), (u, v) = path
        if y == v:
            horizontal[min(x, u), max(x, u)].add(y)
        elif x == u:
            vertical[min(y, v), max(y, v)].add(x)
    for (bottom, top), xs in vertical.items():
        if not 6 <= len(xs) <= 16:
            continue
        levels = horizontal.get((min(xs), max(xs)), set())
        mid = (top + bottom) / 2
        if bottom in levels and top in levels and any(abs(y - mid) < (top - bottom) * .02 for y in levels):
            yield sorted(xs), bottom, mid, top


def _path_box(path: list, dx: float = 0, dy: float = 0) -> tuple:
    xs, ys = zip(*path)
    return min(xs) - dx, max(xs) + dx, min(ys) - dy, max(ys) + dy


def _pen_radii(page: PageObject, count: int) -> dict:
    """Match painted subpaths to _page_paths in m/re order, accounting for round pens."""
    contents = page.get_contents()
    if contents is None:
        return {}
    resources = page.get('/Resources', {})
    styles = resources.get('/ExtGState', {})
    state = {b'w': 1, b'J': 0, b'j': 0, b'cm': (1, 0, 0, 1, 0, 0)}
    stack = []
    radii = {}
    start = end = 0
    for args, op in contents.operations:
        if op == b'q':
            stack.append(state.copy())
        elif op == b'Q' and stack:
            state = stack.pop()
        elif op == b'cm':
            state[op] = _multiply(state[op], tuple(map(float, args)))
        elif op in (b'w', b'J', b'j'):
            state[op] = float(args[0])
        elif op == b'gs' and args[0] in styles:
            style = styles[args[0]]
            for key, name in ((b'w', '/LW'), (b'J', '/LC'), (b'j', '/LJ')):
                state[key] = float(style.get(name, state[key]))
        elif op in (b'm', b're'):
            end += 1
        elif op in (b'S', b's', b'B', b'B*', b'b', b'b*', b'f', b'f*', b'F', b'n'):
            if op in (b'S', b's', b'B', b'B*', b'b', b'b*') and state[b'J'] == state[b'j'] == 1:
                a, b, c, d, *_ = state[b'cm']
                radius = state[b'w'] / 2
                # A circular pen becomes an ellipse after the PDF graphics transform.
                padding = radius * hypot(a, c), radius * hypot(b, d)
                for index in range(start, end):
                    radii[index] = padding
            start = end
    return radii if end == count else {}


def _union(boxes: list) -> tuple:
    left, right, bottom, top = zip(*boxes)
    return min(left), max(right), min(bottom), max(top)


def _bounds(page: PageObject, box: tuple) -> dict | None:
    """Opposite corners remain opposite under the PDF crop box's quarter turns."""
    left, right, bottom, top = box
    first = point_origin_ratio(page, left, bottom)
    last = point_origin_ratio(page, right, top)
    if not first or not last or first[0] == last[0] or first[1] == last[1]:
        return None
    return {'left': min(first[0], last[0]), 'top': min(first[1], last[1]),
            'right': max(first[0], last[0]), 'bottom': max(first[1], last[1])}


def shx_strokes(page: PageObject) -> list:
    """Collect path extents once for all SHX rectangles on the sheet."""
    if '/Contents' not in page:
        return []
    paths = _page_paths(page, page.pdf)
    if len(paths) > 50000:
        return []
    radii = _pen_radii(page, len(paths))
    return [_path_box(path, *radii.get(i, (0, 0))) for i, path in enumerate(paths) if len(path) > 1]


def _shx_groups(strokes: list, rect: tuple, counts: list[int]) -> list:
    """Match distinct printed characters along the writing axis to each label."""
    left, right, bottom, top = rect
    middle = (bottom + top) / 2
    inside = [box for box in strokes if left <= box[0] and box[1] <= right
              and bottom <= box[2] and box[3] <= top and box[1] - box[0] <= top - bottom]
    # Derive the type band from the strokes crossing its middle. This excludes
    # dimension lines and arrowheads running just below the SHX baseline.
    body = [box for box in inside if box[2] <= middle <= box[3]]
    if not body:
        return []
    _, _, low, high = _union(body)
    glyphs = []
    for box in sorted(inside):
        if box[2] < low or box[3] > high:
            continue
        if glyphs and box[0] <= glyphs[-1][1]:
            glyphs[-1] = _union([glyphs[-1], box])
        else:
            glyphs.append(box)
    if len(glyphs) != sum(counts):
        return []
    # A multi-label annotation must have a distinct gap at every word-group
    # boundary. Never copy the parent rectangle or guess by character width.
    cuts = list(accumulate(counts, initial=0))
    gaps = [b[0] - a[1] for a, b in pairwise(glyphs)]
    if len(counts) > 1:
        inner = max(gap for i, gap in enumerate(gaps, 1) if i not in cuts)
        if any(gaps[i - 1] <= inner for i in cuts[1:-1]):
            return []
    return [_union(glyphs[start:end]) for start, end in pairwise(cuts)]


def shx_bounds(page: PageObject, rect: tuple, labels: list[str], strokes: list) -> list:
    x1, y1, x2, y2 = rect
    box = min(x1, x2), max(x1, x2), min(y1, y2), max(y1, y2)
    vertical = abs(y2 - y1) > abs(x2 - x1)
    counts = [len(label.replace(' ', '')) for label in labels]
    if vertical:
        strokes = [(b, t, l, r) for l, r, b, t in strokes]
        groups = _shx_groups(strokes, box[2:] + box[:2], counts)
        groups = [(l, r, b, t) for b, t, l, r in groups]
    else:
        groups = _shx_groups(strokes, box, counts)
    if not groups:
        return [_bounds(page, box)] if len(labels) == 1 else [None] * len(labels)
    return [_bounds(page, group) for group in groups]


def _cells(paths: list, grid: tuple) -> list:
    xs, bottom, mid, top = grid
    strokes = []
    for index, path in enumerate(paths):
        if not path or not all(xs[0] < x < xs[-1] and bottom < y < top for x, y in path):
            continue
        strokes.append((*_path_box(path), _stroke(path), index))
    columns = []
    for left, right in pairwise(xs):
        cell = [s for s in strokes if left < s[0] and s[1] < right]
        header = ''.join(s[4] for s in sorted(cell) if s[2] > mid)
        names = {'b|': 'b', '|b': 'b', '-f': 'f', 'Z-d|': 'Z-d'}
        values = [s for s in sorted(cell) if s[3] < mid]
        if not values or any(s[2] <= mid <= s[3] for s in cell):
            return []
        text = ''.join(s[4] for s in values)
        indices = [s[5] for s in values]
        columns.append((names.get(header, header), text, (left + right) / 2, (bottom + mid) / 2, indices))
    return columns


def stroke_dimensions(page: PageObject, *, include_bounds: bool = False) -> list[dict]:
    """Require a complete header sequence and a single value row, never infer missing digits."""
    paths = _page_paths(page, page.pdf)
    if len(paths) > 50000:
        return []
    for sideways in (False, True):
        lines = [[(-y, x) for x, y in path] for path in paths] if sideways else paths
        for grid in _grids(lines):
            cells = _cells(lines, grid)
            if [cell[0] for cell in cells] != ['DN', 'L', 'D', 'D1', 'D2', 'b', 'f', 'Z-d']:
                continue
            result = []
            radii = _pen_radii(page, len(paths)) if include_bounds else {}
            for name, value, x, y, indices in cells:
                pattern = r'[1-9]\d{0,3}-[1-9]\d{0,3}' if name == 'Z-d' else r'[1-9]\d{0,4}'
                if not re.fullmatch(pattern, value):
                    continue
                origin = point_origin_ratio(page, y, -x) if sideways else point_origin_ratio(page, x, y)
                # DN is a nominal size designation, not a measured diameter.
                if origin and name != 'DN':
                    item = {'text': f'{name} {value}', 'x': origin[0], 'y': origin[1]}
                    if include_bounds:
                        # Use only the identified value strokes, in original PDF space.
                        ink = [_path_box(paths[i], *radii.get(i, (0, 0))) for i in indices]
                        bounds = _bounds(page, _union(ink))
                        if bounds:
                            item['bounds'] = bounds
                    result.append(item)
            return result
    return []
