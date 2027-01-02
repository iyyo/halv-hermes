"""Locate printed dimensions on dimension lines and in ruled dimension tables."""

import re
from collections import defaultdict
from collections.abc import Iterator
from itertools import pairwise, product

from pypdf import PageObject

from cad_pdf_dimension_text import (
    DIAMETER,
    Line,
    Run,
    positioned_runs,
    reading,
    resolve_shaft_overprints,
    stacked_limits,
    table_value,
)
from cad_pdf_part_geometry import _arrows
from cad_valve_connection_pdf import _multiply, _transform
from cad_valve_table import FIELDS, point_origin_ratio

_HOLE = re.compile(rf'Z[-×xX]{DIAMETER}?d')
_FIELDS = {*FIELDS, 'd', 'H', 'L1', 'D3', 'Z-d'}
_PARTS = {'序号', '件号', '名称及规格', '零件名称', '材料', '数量', 'ITEM', 'PARTNO', 'MATERIAL', 'QTY'}
_TITLE = {'图号', '图样代号', '比例', '日期', 'DWGNO', 'DRAWINGNO', 'SCALE', 'DATE'}
_MARKERS = _PARTS | _TITLE
_STROKE = re.compile(rb'(?<!\S)(?:[Ss]|[Bb]\*?)(?!\S)')


def _read(page: PageObject) -> tuple[list[Run], list[Line], list]:
    """Keep painted straight paths and text-show positions in the same PDF space."""
    runs, lines, triangles = [], [], []
    paths, shows, modes = [], [], []
    mode = 0
    positioned = False

    def before(op, args, cm, tm):
        nonlocal mode, positioned
        if op == b'q':
            modes.append(mode)
        elif op == b'Q' and modes:
            mode = modes.pop()
        elif op == b'Tr':
            mode = int(args[0])
        elif op == b'BT':
            shows.clear()
        elif op in (b'Tm', b'Td', b'TD', b'T*'):
            positioned = True
        elif op in (b'Tj', b'TJ'):
            chunks = args[0] if op == b'TJ' and args else args
            length = sum(len(getattr(chunk, 'original_bytes', b'')) for chunk in chunks)
            matrix = _multiply(cm, tm)
            # Consecutive shows advance the text cursor without changing pypdf's tm.
            if not positioned and shows and shows[-1][:2] == (matrix, mode):
                length += shows.pop()[2]
            shows.append((matrix, mode, length))
            positioned = False
        elif op == b'm':
            paths.append([_transform(cm, args)])
        elif op == b'l' and paths:
            paths[-1].append(_transform(cm, args))
        elif op == b're':
            x, y, w, h = map(float, args)
            paths.append([_transform(cm, pt) for pt in (
                (x, y), (x + w, y), (x + w, y + h), (x, y + h), (x, y))])
        elif op in (b'c', b'v', b'y') and paths:
            paths.append([_transform(cm, args[-2:])])
        elif op == b'h' and paths and paths[-1][-1] != paths[-1][0]:
            paths[-1].append(paths[-1][0])
        elif op == b'n':
            paths.clear()
        elif op in (b'S', b's', b'f', b'F', b'f*', b'B', b'B*', b'b', b'b*'):
            for path in paths:
                if len(path) == 3 and op != b'S':
                    path.append(path[0])
                if len(path) == 4 and path[0] == path[-1]:
                    triangles.append(path)
                elif op not in (b'f', b'F', b'f*'):
                    lines.extend((complex(*a), complex(*b)) for a, b in pairwise(path) if a != b)
            paths.clear()

    def visit(text, cm, tm, font, size):
        value = text.strip()
        if not value:
            return
        positions = shows.copy()
        shows.clear()
        if not positions or any(render in (3, 7) for _, render, _ in positions):
            return
        runs.extend(positioned_runs(value, positions, font, size))

    page.extract_text(visitor_operand_before=before, visitor_text=visit)
    return runs, lines, _arrows(triangles)


def _labels(runs: list[Run], paired: set[Line], rules: list[Line]) -> Iterator[Run]:
    """Resolve explicit offset pairs before joining adjacent fragments on each baseline."""
    groups = defaultdict(list)
    for run in dict.fromkeys(runs):
        groups[run.axis].append(run)
    for axis, items in groups.items():
        merged = {item: item for item in items}
        for base, upper, lower, label in stacked_limits(items):
            if base.separated(upper, rules) or base.separated(lower, rules):
                continue
            merged[base] = label
            del merged[upper], merged[lower]
        rows = []
        for item in sorted(merged.values(), key=lambda t: (t.origin / axis).imag, reverse=True):
            if not rows or abs(rows[-1][0].local(item.origin).imag) > 0.18:
                rows.append([])
            rows[-1].append(item)
        for row in rows:
            row.sort(key=lambda t: (t.origin / axis).real)
            current = row[0]
            for previous, item in pairwise(row):
                joined = current.join(previous.text, item, paired)
                if joined is None:
                    yield current
                current = joined or item
            yield current


def _bounds(rules, x: float, y: float) -> tuple[float, float] | None:
    crossing = [pos for pos, low, high in rules if low < y < high]
    left = max((pos for pos in crossing if pos < x), default=None)
    right = min((pos for pos in crossing if pos > x), default=None)
    if left is not None and right is not None:
        return left, right
    return None


def _header_bands(cells, horizontal):
    """Keep a whole contiguous band so a subset of BOM columns cannot pass."""
    edges = defaultdict(list)
    for y, start, end in sorted(horizontal):
        if edges[y] and start <= edges[y][-1][1] + .01:
            start, previous = edges[y].pop()
            end = max(end, previous)
        edges[y].append((start, end))
    rows = defaultdict(list)
    for (left, right, top), entries in cells.items():
        bottom = entries[0][0]
        name = ''.join(''.join(label.text for _, label in entries).split())
        if len(entries) > 1 and name.upper().rstrip('.:：') not in _MARKERS:
            name = ''
        rows[bottom, top].append((left, right, 'Z-d' if _HOLE.fullmatch(name) else name))
    for (bottom, top), row in rows.items():
        fields = []
        for field in sorted(row):
            # Empty columns only connect tables if both printed rules span the gap.
            if fields and fields[-1][1] != field[0] and not all(
                any(lo <= fields[-1][1] + .01 and hi >= field[0] - .01 for lo, hi in edges[y])
                for y in (bottom, top)
            ):
                yield bottom, top, fields
                fields = []
            fields.append(field)
        yield bottom, top, fields


def _table_cells(labels: list[Run], lines: list[Line], axis: complex):
    horizontal, vertical = [], []
    for start, end in lines:
        a, b = start / axis, end / axis
        if abs(a.imag - b.imag) < 0.05:
            horizontal.append((round(a.imag, 2), min(a.real, b.real), max(a.real, b.real)))
        elif abs(a.real - b.real) < 0.05:
            vertical.append((round(a.real, 2), min(a.imag, b.imag), max(a.imag, b.imag)))
    cells = defaultdict(list)
    for item in labels:
        point = item.origin / axis
        x, y = point.real + item.width / 2, point.imag + item.size * 0.3
        column = _bounds(vertical, x, y)
        row = _bounds(horizontal, y, x)
        if column and row and column[0] < point.real < column[1] and row[0] < point.imag < row[1]:
            cells[(*column, row[1])].append((row[0], item))
    return cells, horizontal


def _dimension_headers(cells, horizontal, selected):
    """Reserve BOM and title rows before following dimension columns."""
    headers = []
    above = {(left, right, entries[0][0]): top for (left, right, top), entries in cells.items()}
    crossings = {(left, right) for (left, right, _), entries in cells.items()
                 if any(item in selected for _, item in entries)}
    for border, top, fields in _header_bands(cells, horizontal):
        names = {name for _, _, name in fields}
        if len(names) >= 3 and len(names) == len(fields) and names <= _FIELDS:
            if all(a[1] == b[0] for a, b in pairwise(fields)):
                headers.append((border, fields))
            continue
        markers = {name.upper().rstrip('.:：') for name in names} & _MARKERS
        if not markers:
            continue
        for left, right, _ in fields:
            # Stop every dimension column at this row, including numeric title cells.
            for _, value in cells.pop((left, right, top)):
                selected.pop(value, None)
        if len(markers) < 2 and not markers & _PARTS:
            continue
        # A parts list may grow either way and may have unlabelled columns.
        for left, right in crossings:
            if left < fields[0][0] or right > fields[-1][1]:
                continue
            for upward in (False, True):
                edge = top if upward else border
                while True:
                    ceiling = above.get((left, right, edge)) if upward else edge
                    entries = cells.get((left, right, ceiling))
                    if not entries or any(item.text in _FIELDS for _, item in entries):
                        break
                    for _, item in entries:
                        selected.pop(item, None)
                    edge = ceiling if upward else entries[0][0]
    return headers


def _table(labels: list[Run], lines: list[Line], axis: complex, selected: dict) -> bool:
    """Pair only cells sharing column borders under adjacent dimension headings."""
    cells, horizontal = _table_cells(labels, lines, axis)
    incomplete = False
    for border, fields in _dimension_headers(cells, horizontal, selected):
        for left, right, name in fields:
            top = border
            while entries := cells.get((left, right, top)):
                top = entries[0][0]
                # A crossing shaft must not reclaim a value rejected by its column.
                for _, item in entries:
                    selected.pop(item, None)
                if any(bottom != top or (item.last_origin is not None and (item.last_origin / axis).real >= right)
                       for bottom, item in entries):
                    incomplete |= len(entries) > 1
                    break
                value, conflict = table_value([item for _, item in entries], name)
                if conflict:
                    incomplete = True
                    continue
                if value is None:
                    break
                selected[value] = name
    return incomplete


def _nearby(index, point):
    # Printed triangle corners and shaft coordinates can differ by a plotter step.
    xs = {round(point.real - 0.15), round(point.real + 0.15)}
    ys = {round(point.imag - 0.15), round(point.imag + 0.15)}
    for key in product(xs, ys):
        for contact, value in index.get(key, ()):
            if abs(contact - point) <= 0.15:
                yield value


def _dimension_lines(lines: list[Line], arrows: list) -> tuple[set[Line], list[Line]]:
    """Trace opposed heads on one shaft, including outside arrows and bent shelves."""
    ends = defaultdict(list)
    for base, tip, _ in arrows:
        base, tip = complex(*base), complex(*tip)
        for point in (base, tip):
            ends[round(point.real), round(point.imag)].append((point, (base, tip)))

    paired = set()
    anchors = defaultdict(list)
    for a, b in lines:
        axis = (b - a) / abs(b - a)
        for base, tip in _nearby(ends, a):
            arrow = tip - base
            if abs((arrow / axis).imag) > abs(arrow) * 0.1:
                continue
            for other, target in _nearby(ends, b):
                if abs(arrow + target - other) > 0.2 * abs(arrow):
                    continue
                paired.add((a, b))
                for point, outward in ((base, -axis), (tip, -axis), (other, axis), (target, axis)):
                    anchors[round(point.real), round(point.imag)].append((point, outward))
    shafts = list(paired)
    if not anchors:
        return paired, shafts
    bends = set()
    for a, b in lines:
        for start, end in ((a, b), (b, a)):
            direction = (end - start) / abs(end - start)
            if any(abs(direction - axis) < 0.1 for axis in _nearby(anchors, start)):
                shafts.append((start, end))
                bends.add(end)
    for a, b in lines:
        if a in bends or b in bends:
            shafts.append((a, b))
    return paired, shafts


def dimension_candidates(page: PageObject, *, report: dict | None = None,
                         content_data: bytes | None = None) -> list[dict]:
    """Return dimension labels at first-glyph origins in normalized, rotated crop coordinates.

    The origin is the display's top left. Only table values carry their column
    name in field, including DN and Z-d. Equal labels keep distinct positions.
    A conflicting cell marks the optional page report incomplete.
    """
    if content_data is None:
        contents = page.get_contents()
        content_data = contents.get_data() if contents is not None else b''
    if b'BT' not in content_data or not _STROKE.search(content_data):
        return []
    runs, lines, arrows = _read(page)
    if not runs or not lines:
        return []
    paired, shafts = _dimension_lines(lines, arrows)
    rules = [line for line in lines if line not in paired]
    labels = list(_labels(runs, paired, rules))
    selected: dict[Run, str | None] = {
        item: None for item in labels if reading(item.text) and any(item.supporting(shafts))
    }
    incomplete = False
    for axis in (1, -1, 1j, -1j):
        row_labels = [item for item in labels if item.axis == axis]
        headings = ''.join(''.join(item.text for item in row_labels).split()).upper()
        if sum(t.text in _FIELDS for t in row_labels) >= 2 or any(marker in headings for marker in _MARKERS):
            incomplete |= _table(row_labels, rules, axis, selected)
    incomplete |= resolve_shaft_overprints(selected)
    if incomplete and report is not None:
        report['incomplete'] = True

    results = []
    for item, field in selected.items():
        ratio = point_origin_ratio(page, item.origin.real, item.origin.imag)
        if ratio is not None:
            candidate = {'text': item.text, 'x': ratio[0], 'y': ratio[1]}
            if field:
                candidate['field'] = field
            results.append(candidate)
    return results
