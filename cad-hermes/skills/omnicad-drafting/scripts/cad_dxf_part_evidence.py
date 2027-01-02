"""Read a visible assembly list and its drawn callouts on the CAD preview page."""

from itertools import islice, pairwise
from math import isfinite

from ezdxf.document import Drawing
from ezdxf.math import Matrix44

from cad_dxf_dimension_candidates import Bounds, _page_bounds, _tokens
from cad_external_frame import MAX_EDGES, _paper_transforms
from cad_external_views import EPS, _continuous, _polyline_edges
from cad_pdf_part_evidence import _IDENTIFIER_HEADERS, _candidate, _grid, _headings, _part_rows
from cad_pdf_part_geometry import part_leaders
from cad_precision_callouts import MAX_TEXTS
from cad_precision_title import MAX_ENTITIES


def _geometry(doc: Drawing, layout) -> tuple[list, list]:
    """Keep polylines intact for shaft tracing. Only triangular fills supply tips."""
    lines, paths = [], []
    remaining = MAX_EDGES
    for entity in layout.query('LINE LWPOLYLINE POLYLINE SOLID'):
        if not _continuous(doc, entity) or entity.dxf.thickness:
            continue
        kind = entity.dxftype()
        if kind in ('LINE', 'SOLID'):
            points = entity.wcs_vertices() if kind == 'SOLID' else (entity.dxf.start, entity.dxf.end)
            if any(abs(p.z) > EPS or not all(map(isfinite, p)) for p in points):
                continue
            path = [(p.x, p.y) for p in points]
            if kind == 'SOLID':
                if len(points) != 3:
                    continue
                a, b, c = points
                if abs((b - a).cross(c - a).z) <= EPS * EPS:
                    continue
                path.append(path[0])
        else:
            # A bulge cannot be replaced with a chord or joined to the next straight run.
            if entity.has_arc:
                continue
            edges = list(_polyline_edges(entity))
            if not edges:
                continue
            path = [edges[0][0], *(edge[1] for edge in edges)]
        remaining -= len(path) - 1
        if remaining < 0:
            raise ValueError('装配明细图元边数超限')
        if kind != 'SOLID':
            lines.extend(pairwise(path))
        if kind == 'SOLID' or len(path) <= 3 or path[0] != path[-1]:
            paths.append(path)
    return lines, paths


def _ratio(point, bounds: Bounds) -> list[float] | None:
    x, y = point
    left, bottom, right, top = bounds
    if left <= x <= right and bottom <= y <= top:
        return [(x - left) / (right - left), (top - y) / (top - bottom)]
    return None


def _model_point(matrix: Matrix44, point) -> list[float]:
    x, y, _ = matrix.transform(point)
    return [x, y]


def _model_token(token: dict, matrix: Matrix44, bounds: Bounds) -> dict | None:
    point = _model_point(matrix, (token['x'], token['y']))
    ratio = _ratio(point, bounds)
    if ratio is not None:
        return {'page': 1, 'text': token['text'], 'x': point[0], 'y': point[1], 'originRatio': ratio}
    return None


def _path_ratios(item: dict, anchors: dict, matrix: Matrix44, bounds: Bounds) -> list[list[float]] | None:
    """Project a complete local shaft, reusing the exact shelf and arrow coordinates."""
    path = item.get('pathPoints')
    if not isinstance(path, list) or not 3 <= len(path) <= 128:
        return None
    if path[:2] != [item['textEnd'], item['bend']] or path[-1] != item['arrowEnd']:
        return None
    for point in path:
        if not isinstance(point, list) or len(point) != 2:
            return None
        if any(type(v) not in (int, float) or not isfinite(v) for v in point):
            return None
    ratios = [anchors['textEnd'], anchors['bend']]
    for point in path[2:-1]:
        ratio = _ratio(_model_point(matrix, point), bounds)
        if ratio is None:
            return None
        ratios.append(ratio)
    ratios.append(anchors['arrowEnd'])
    return ratios


def _leaders(labels: list, paths: list, headings: tuple, matrix: Matrix44, bounds: Bounds) -> list[dict]:
    _, column, row, direction = headings
    # MTEXT is measured at its center for preview, but its edge sits on the shelf.
    above = direction if column == 'x' else -direction
    anchors = {}
    for index, token in enumerate(labels):
        edge = token['box'].extmin if above > 0 else token['box'].extmax
        anchors[index] = {'text': token['text'], column: token[column], row: getattr(edge, row), 'index': index}
    direct, _ = part_leaders(anchors, paths, column)
    result = []
    for item in direct:
        token = _model_token(labels[item['token']['index']], matrix, bounds)
        points = {key: _model_point(matrix, item[key]) for key in ('textEnd', 'bend', 'arrowEnd')}
        ratios = {key: _ratio(point, bounds) for key, point in points.items()}
        if token and all(ratios.values()):
            if path := _path_ratios(item, ratios, matrix, bounds):
                points['pathOriginRatios'] = path
            result.append(_candidate(1, serial=item['serial'], token=token, **points,
                                     arrowOriginRatio=ratios['arrowEnd']))
    return result


def _aligned(token, headings, span, baseline) -> bool:
    """Require the printed identifier to fit its column and share the reference text line."""
    _, column, row, direction = headings
    left, right = span
    box = token['box']
    return (abs(token[row] - baseline) <= token['height'] / 2
            and all(left < direction * getattr(edge, column) < right for edge in (box.extmin, box.extmax)))


def _identifier_sources(tokens, headings, identifiers, matrix, bounds) -> dict:
    """Retain the CAD entities behind the shared reader's ruled identifier columns."""
    headers, column, row, direction = headings
    base = headers['name'][row]
    tolerance = abs(headers['name'][column] - headers['material'][column]) * 0.1
    sources = {}
    for field, span in identifiers.items():
        cells = [t for t in tokens if span[0] <= direction * t[column] < span[1]]
        labels = [t for t in cells if abs(t[row] - base) <= tolerance]
        if labels and all(_aligned(t, headings, span, base) and _model_token(t, matrix, bounds) for t in labels):
            for token in cells:
                sources[token['x'], token['y']] = field, token
    return sources


def _layout_evidence(doc, layout, tokens, headings, matrix, bounds) -> dict | None:
    headers, column, row, direction = headings
    if not all(_model_token(header, matrix, bounds) for header in headers.values()):
        return None
    lines, paths = _geometry(doc, layout)
    grid = _grid(*headings, lines, pdf_tokens=dict(enumerate(tokens)))
    if not grid:
        return None
    columns, (low, high) = grid
    first = columns['serial'][0]
    last = columns.get('quantity', columns['material'])[1]
    identifiers = {field: columns[field] for field in _IDENTIFIER_HEADERS.values() if field in columns}
    identifier_tokens = []
    table = {}
    anchors = set()
    outside = []
    for token in tokens:
        if not (low <= token[row] <= high and first <= direction * token[column] <= last):
            outside.append(token)
            continue
        # Keep even identical overprints separate: an identifier requires one source entity.
        if any(left <= direction * token[column] < right for left, right in identifiers.values()):
            identifier_tokens.append(token)
            continue
        # Equal overprints at one anchor are one reading. Conflicting text has no unique value.
        key = (token['x'], token['y'])
        if key in table:
            if table[key]['text'] != token['text']:
                return None
            continue
        # Left-aligned overprints can have different centers but the same insertion point.
        entity = token['entity']
        anchor = entity.dxf.insert if entity.dxftype() == 'MTEXT' else entity.get_placement()[1]
        if anchor in anchors:
            return None
        anchors.add(anchor)
        table[key] = token

    sources = _identifier_sources(identifier_tokens, headings, identifiers, matrix, bounds)
    local = [{key: t[key] for key in ('text', 'x', 'y')} for t in [*table.values(), *identifier_tokens]]
    rows = []
    # Read in block-local coordinates, then fingerprint the visible model-space evidence.
    for item in _part_rows(1, local, headings, columns, []):
        cells = [_model_token(token, matrix, bounds) for token in item['tokens']]
        if not all(cells):
            continue
        fields = {}
        baseline = item['tokens'][0][row]  # The serial column is first in reading order.
        for cell in item['tokens']:
            source = sources.get((cell['x'], cell['y']))
            if source:
                field, token = source
                if item.get(field) == token['text'] and _aligned(token, headings, identifiers[field], baseline):
                    fields[field] = token['text']
        rows.append(_candidate(1, serial=item['serial'], name=item['name'], material=item['material'],
                               quantity=item['quantity'], tokens=cells, **fields))
    if not rows:
        return None
    serials = {item['serial'] for item in rows}
    labels = [token for token in outside if token['text'] in serials]
    leaders = _leaders(labels, paths, headings, matrix, bounds)
    return _candidate(1, partRows=rows, leaderCandidates=leaders, closedContours=[])


def _scan(doc: Drawing, bounds: Bounds | None) -> dict | None:
    root = doc.modelspace()
    remaining_entities = MAX_ENTITIES
    remaining_texts = MAX_TEXTS
    result = None
    for path, matrix in _paper_transforms(doc, root):
        layout = doc.entitydb[path[-1]].block() if path else root
        remaining_entities -= len(layout)
        if remaining_entities < 0:
            return None
        tokens = list(islice(_tokens(doc, layout), remaining_texts + 1))
        remaining_texts -= len(tokens)
        if remaining_texts < 0:
            return None
        headings = _headings(tokens)
        if not headings:
            continue
        if bounds is None:
            bounds = _page_bounds(doc, None)
        if not bounds:
            return None
        evidence = _layout_evidence(doc, layout, tokens, headings, matrix, bounds)
        if evidence:
            if result is not None:
                return None
            result = evidence
    return result


def dxf_part_evidence(doc: Drawing, *, sheet: Bounds | None = None) -> dict | None:
    """Return one review-only partEvidence object for the render_pdf model-space page.

    Supply the same sheet as the preview. Text and arrow coordinates are in model
    space, and ratios start at the top left. Never join labels across insert instances.
    """
    bounds = _page_bounds(doc, sheet) if sheet is not None else None
    try:
        return _scan(doc, bounds)
    except (ValueError, ArithmeticError):
        # A partial geometry or insert traversal cannot establish a unique assembly.
        return None
