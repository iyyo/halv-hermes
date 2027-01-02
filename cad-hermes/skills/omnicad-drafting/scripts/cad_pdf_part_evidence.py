"""Read a ruled assembly list independently of the valve dimension table."""

from bisect import bisect_right
from collections import Counter, defaultdict
from itertools import pairwise
from math import dist
import re

from pypdf import PageObject, PdfReader

from cad_pdf_part_geometry import part_contours, trace_part_leaders
from cad_valve_connection_pdf import _contour_area, _page_paths
from cad_valve_connection_pdf_views import _fingerprint
from cad_valve_table import point_origin_ratio


_SERIAL = re.compile(r'[1-9][0-9]{0,3}')
_NAMES = ('名称', '名称及规格', '零件名称')
_IDENTIFIER_HEADERS = {'代号': 'partCode', '图号': 'drawingNumber'}
_IDENTIFIER = re.compile(r'[A-Za-z0-9]+(?:[ ._-]+[A-Za-z0-9]+)*')


def _candidate(page: int, **fields) -> dict:
    item = {'page': page, 'status': 'candidate', 'needsConfirmation': True, **fields}
    item['evidenceFingerprint'] = _fingerprint(item)
    return item


def _headings(tokens: list[dict]) -> tuple | None:
    labels = defaultdict(list)
    for token in tokens:
        labels[''.join(token['text'].split())].append(token)
    names = [token for key in _NAMES for token in labels[key]]
    if len(names) != 1 or len(labels['材料']) != 1:
        return None
    name, material = names[0], labels['材料'][0]
    column, row = sorted(('x', 'y'), key=lambda axis: abs(name[axis] - material[axis]), reverse=True)
    span = abs(name[column] - material[column])
    if span < 1 or abs(name[row] - material[row]) > span * 0.1:
        return None
    direction = 1 if name[column] < material[column] else -1

    def nearby(key):
        return [item for item in labels[key] if abs(item[row] - name[row]) < span * 0.2]

    serials = nearby('序号')
    for first in nearby('序'):
        if any(abs(first[column] - second[column]) < span * 0.05 for second in nearby('号')):
            serials.append(first)
    if len(serials) != 1 or direction * (name[column] - serials[0][column]) <= 0:
        return None
    headers = {'serial': serials[0], 'name': name, 'material': material}
    quantities = nearby('数量')
    if len(quantities) == 1:
        headers['quantity'] = quantities[0]
    return headers, column, row, direction


def _identifier_columns(labels: list, spans: list, rules: dict, low: float, high: float) -> dict:
    """Only use distinct, fully ruled cells inside the established assembly table."""
    matches = defaultdict(list)
    edges = sorted(edge for edge in rules if spans[0][1] <= edge <= spans[-1][0])
    for left, right in pairwise(edges):
        if (left, right) in spans or any(rules[x][0] > low or rules[x][1] < high for x in (left, right)):
            continue
        parts = [label for label in labels if left <= label[0] < right]
        if not parts or parts[0][0] <= left + 0.1 or parts[-1][0] >= right - 0.1:
            continue
        if len(parts) == 2:
            (start, first_row, _), (end, last_row, _) = parts
            if start == end or abs(first_row - last_row) > (end - start) * 0.1:
                continue
        field = _IDENTIFIER_HEADERS.get(''.join(text for _, _, text in parts))
        if field:
            matches[field].append((left, right))
    return {field: bounds[0] for field, bounds in matches.items() if len(bounds) == 1}


def _grid(headers: dict, column: str, row: str, direction: int, lines: list,
          *, pdf_tokens: dict | None = None) -> tuple | None:
    """Locate the two printed rules bracketing each column at the header row."""
    along = 0 if row == 'x' else 1
    across = 1 - along
    base = headers['name'][row]
    rules = {}
    for start, end in lines:
        if abs(start[across] - end[across]) > 0.1:
            continue
        low, high = sorted((start[along], end[along]))
        if low <= base <= high:
            rules[direction * start[across]] = (low, high)
    boundaries = sorted(rules)
    columns = {}
    for field, header in headers.items():
        index = bisect_right(boundaries, direction * header[column] + 0.1)
        if not 0 < index < len(boundaries):
            return None
        columns[field] = boundaries[index - 1], boundaries[index]
    spans = list(columns.values())
    if any(left[1] > right[0] for left, right in zip(spans, spans[1:])):
        return None
    limits = [rules[edge] for span in spans for edge in span]
    low, high = max(start for start, _ in limits), min(end for _, end in limits)
    if pdf_tokens:
        tolerance = abs(headers['name'][column] - headers['material'][column]) * 0.1
        labels = sorted((direction * token[column], token[row], ''.join(token['text'].split()))
                        for token in pdf_tokens.values()
                        if low <= token[row] <= high and abs(token[row] - base) <= tolerance)
        columns.update(_identifier_columns(labels, spans, rules, low, high))
    return columns, (low, high)


def _diameter_marks(paths: list, headings: tuple, bounds: tuple) -> list:
    """Find the paired ring and rising slash drawn as separate paths in a CAD name cell."""
    _, column, _, direction = headings
    across = 0 if column == 'x' else 1
    along = 1 - across
    up = direction if column == 'x' else -direction
    low, high = bounds
    marks = []
    for ring, slash in pairwise(paths):
        if not (9 <= len(ring) <= 33 and ring[0] == ring[-1] and len(slash) == 2):
            continue
        bottom, top = sorted(slash, key=lambda point: up * point[along])
        height = up * (top[along] - bottom[along])
        width = direction * (top[across] - bottom[across])
        if not 0.35 * height < width < 0.55 * height:
            continue
        # Normalize to the slash height. A full ring surrounds its midpoint at radius ~1/3.
        center = [(a + b) / 2 for a, b in zip(bottom, top)]
        if not all(low <= direction * p[across] < high and 0.28 * height <= dist(p, center) <= 0.4 * height
                   for p in ring):
            continue
        if 0.28 * height * height <= abs(_contour_area(ring)) <= 0.43 * height * height:
            marks.append((direction * center[across], bottom[along], top[along]))
    return marks


def _part_name(tokens: list[dict], headings: tuple, marks: list, position: float, pitch: float) -> str:
    _, column, row, direction = headings
    prefixes = Counter()
    for center, bottom, top in marks:
        if max(abs(bottom - position), abs(top - position)) > pitch / 2:
            continue
        height = abs(top - bottom)
        matches = [i for i, token in enumerate(tokens)
                   if abs(token[row] - bottom) <= 0.08 * height
                   and 0.5 * height <= direction * token[column] - center <= 0.75 * height]
        if len(matches) == 1:
            prefixes[matches[0]] += 1
    name = ''
    for index, token in enumerate(tokens):
        text = token['text']
        if prefixes[index] == 1 and text[0].isdecimal() and not name.endswith(('Ø', '∅', '⌀', 'Φ', 'φ')):
            name += 'Ø'
        name += text
    return re.sub(r'(?<=[一-鿿])\s+(?=[一-鿿])', '', name)


def _identifiers(fields: dict, columns: dict, column: str, direction: int) -> dict:
    """Keep a single printed run verbatim. Never join a separate revision or infer a missing value."""
    values = {}
    for field in _IDENTIFIER_HEADERS.values():
        tokens = fields.get(field, [])
        if len(tokens) != 1:
            continue
        token = tokens[0]
        left, right = columns[field]
        if left + 0.1 < direction * token[column] < right - 0.1 and _IDENTIFIER.fullmatch(token['text']):
            values[field] = token['text']
    return values


def _part_rows(number: int, table: list[dict], headings: tuple, columns: dict, paths: list) -> list[dict]:
    headers, column, row, direction = headings

    def in_column(token, field):
        low, high = columns[field]
        return low <= direction * token[column] < high

    serials = [token for token in table if in_column(token, 'serial') and _SERIAL.fullmatch(token['text'])]
    if not serials or len(serials) > 200 or len({item['text'] for item in serials}) != len(serials):
        return []
    positions = sorted([headers['name'][row], *(token[row] for token in serials)])
    pitch = min(right - left for left, right in pairwise(positions))
    tolerance = pitch * 0.4
    marks = _diameter_marks(paths, headings, columns['name'])
    rows = []
    for serial in sorted(serials, key=lambda token: int(token['text'])):
        cells = sorted((token for token in table if abs(token[row] - serial[row]) <= tolerance),
                       key=lambda token: direction * token[column])
        if len(cells) > 32 or any(len(token['text'].encode('utf-16-le')) > 512 for token in cells):
            continue
        fields = {field: [token for token in cells if in_column(token, field)] for field in columns}
        if not fields['name'] or fields['serial'] != [serial]:
            continue
        name = _part_name(fields['name'], headings, marks, serial[row], pitch)
        material = ''.join(token['text'] for token in fields['material'])
        quantities = [token['text'] for token in fields.get('quantity', [])]
        quantity = None
        if len(quantities) == 1 and _SERIAL.fullmatch(quantities[0]):
            quantity = int(quantities[0])
        rows.append(_candidate(number, serial=serial['text'], name=' '.join(name.split()),
                               material=material or None, quantity=quantity, tokens=cells,
                               **_identifiers(fields, columns, column, direction)))
    return rows


def _leader_fields(page: PageObject, leader: dict, owner: dict | None = None) -> dict:
    """Project a complete path before fingerprinting, preserving legacy evidence on failure."""
    fields = leader.copy()
    points = fields.pop('pathPoints', None)
    if not isinstance(points, list) or not 3 <= len(points) <= 128:
        return fields
    end = leader['arrowEnd'] if owner is None else leader['joinPoint']
    if points[:2] != [leader['textEnd'], leader['bend']] or points[-1] != end:
        return fields
    # A shared shelf must terminate at the second vertex of a visible primary path.
    if owner is not None and (not owner.get('pathOriginRatios') or end != owner['bend']):
        return fields
    ratios = []
    for point in points:
        if not isinstance(point, list) or len(point) != 2 or any(type(v) not in (int, float) for v in point):
            return fields
        ratio = point_origin_ratio(page, *point)
        if ratio is None:
            return fields
        ratios.append(ratio)
    fields['pathOriginRatios'] = ratios
    return fields


def page_part_evidence(page: PageObject, reader: PdfReader, number: int,
                       tokens: dict[int, dict]) -> tuple[dict | None, set[int]]:
    """Return review candidates and offsets reserved for the assembly list and callouts."""
    visible = {offset: token for offset, token in tokens.items() if 'originRatio' in token}
    headings = _headings(list(visible.values()))
    if not headings:
        return None, set()
    paths = _page_paths(page, reader)
    lines = [(start, end) for path in paths for start, end in zip(path, path[1:])]
    grid = _grid(*headings, lines, pdf_tokens=visible)
    if not grid:
        # Without column rules, a bare number on this page may be a serial or quantity.
        return None, {offset for offset, token in visible.items() if token['text'].isdecimal()}
    columns, (low, high) = grid
    _, column, row, direction = headings
    first = columns['serial'][0]
    last = columns.get('quantity', columns['material'])[1]
    excluded = {offset for offset, token in visible.items()
                if low <= token[row] <= high and first <= direction * token[column] <= last}
    table = [token for offset, token in visible.items() if offset in excluded]
    rows = _part_rows(number, table, headings, columns, paths)
    serials = {item['serial'] for item in rows}
    labels = {offset: token for offset, token in visible.items()
              if offset not in excluded and token['text'] in serials}
    leaders, shared, marked = trace_part_leaders(labels, paths, column)
    excluded.update(marked)
    if not rows:
        return None, excluded
    candidates = []
    for leader in leaders:
        ratio = point_origin_ratio(page, *leader['arrowEnd'])
        if ratio is not None:
            candidates.append(_candidate(number, arrowOriginRatio=ratio, **_leader_fields(page, leader)))
    # Resolve only against visible, independent arrows. The shared shelf ends at the join.
    by_serial = {item['serial']: item for item in candidates}
    joins = []
    for branch in shared:
        owner = by_serial.get(branch['sharedWithSerial'])
        if owner and all(point_origin_ratio(page, *branch[key]) is not None
                         for key in ('textEnd', 'bend', 'joinPoint')):
            joins.append(_candidate(number, leaderFingerprint=owner['evidenceFingerprint'],
                                    **_leader_fields(page, branch, owner)))
    fields = {'partRows': rows, 'leaderCandidates': candidates, 'closedContours': part_contours(page, lines)}
    if joins:
        fields['sharedLeaderCandidates'] = joins
    return _candidate(number, **fields), excluded
