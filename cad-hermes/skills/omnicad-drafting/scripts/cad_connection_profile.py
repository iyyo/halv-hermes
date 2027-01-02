"""Verify complete section profiles in the fixed connection-end projection."""

from collections import defaultdict
from itertools import pairwise
from math import floor, isfinite


_TOLERANCE = .2  # PDF points, per endpoint
_MAX_SEGMENTS = 50_000
_MAX_VERTICES = 257  # _pdf_section_paths stores only the first 257 points.


def _point(values):
    x, y = values
    if not isfinite(x) or not isfinite(y):
        raise ValueError('Invalid point')
    return complex(x, y)


def _key(point):
    return round(point.real, 6), round(point.imag, 6)


def _edge(start, end):
    # Use the same unordered endpoint precision as the DWG graph and PDF path reader.
    return frozenset((_key(start), _key(end)))


def _ring(row):
    points = row['points']
    if row.get('closed', True) is not True or row.get('truncated') or not 4 <= len(points) < _MAX_VERTICES:
        raise ValueError('Incomplete contour')
    vertices = [_point(p) for p in points]
    if abs(vertices[0] - vertices[-1]) > 1e-6:
        raise ValueError('Open contour')
    # Reject collapsed loops. Matching below uses vertices and edges only.
    base = vertices[0]
    if not any(((a - base).conjugate() * (b - base)).imag for a, b in pairwise(vertices)):
        raise ValueError('Collinear contour')
    vertices.pop()
    if len(set(map(_key, vertices))) != len(vertices):
        raise ValueError('Repeated contour vertex')
    return vertices


def _candidate_rings(contours, projections):
    # Even a reversed or cyclically shifted match must share projected vertices.
    # Index the tolerance neighbourhood so unrelated paths need no topology checks.
    grid = defaultdict(list)
    for polygon in projections:
        for point in polygon:
            x, y = floor(point.real), floor(point.imag)
            for i in range(x - 1, x + 2):
                for j in range(y - 1, y + 2):
                    grid[i, j].append(point)

    def near_vertex(point):
        nearby = grid.get((floor(point.real), floor(point.imag)), ())
        return any(abs(point - target) <= _TOLERANCE for target in nearby)

    for index, contour in enumerate(contours):
        points = contour['points']
        # An omitted suffix could contain a target vertex.
        if not points or contour.get('truncated') or len(points) >= _MAX_VERTICES:
            raise ValueError('Incomplete PDF contour')
        if any(near_vertex(_point(point)) for point in points):
            yield index, _ring(contour)


def _aligned(expected, vertices):
    """Compare all cyclic starts and both traversal directions at the given scale."""
    count = len(expected)
    if len(vertices) != count:
        return None
    match = None
    for start, point in enumerate(vertices):
        if abs(point - expected[0]) > _TOLERANCE:
            continue
        for step in (1, -1):
            ordered = [vertices[(start + step * i) % count] for i in range(count)]
            if all(abs(a - b) <= _TOLERANCE for a, b in zip(expected, ordered)):
                if match is not None:
                    raise ValueError('Ambiguous contour traversal')
                match = ordered
    return match


def _segment_grid(segments):
    grid = defaultdict(list)
    for index, segment in enumerate(segments):
        start, end = _point(segment['start']), _point(segment['end'])
        midpoint = (start + end) / 2
        grid[floor(midpoint.real), floor(midpoint.imag)].append((index, start, end))
    return grid


def _unique_segment(grid, start, end):
    # An endpoint match also places the midpoint within tolerance in both axes.
    midpoint = (start + end) / 2
    x, y = floor(midpoint.real), floor(midpoint.imag)
    match = None
    for i in range(x - 1, x + 2):
        for j in range(y - 1, y + 2):
            for index, a, b in grid.get((i, j), ()):
                forward = abs(a - start) <= _TOLERANCE and abs(b - end) <= _TOLERANCE
                reverse = abs(b - start) <= _TOLERANCE and abs(a - end) <= _TOLERANCE
                if forward or reverse:
                    if match is not None or forward == reverse:
                        raise ValueError('Ambiguous segment')
                    match = index
    return match


def _match(segments, contours, anchor, geometry):
    if anchor['method'] != 'vector-hole-pattern':
        return None
    scale = anchor['pointsPerUnit']
    origin = _point(anchor['modelCenter'])
    target = _point(anchor['pdfCenter'])
    if not isfinite(scale) or scale <= 0:
        return None
    if 'connectionEnd' in geometry and abs(_point(geometry['connectionEnd']['center']) - origin) > 1e-6:
        return None

    def project(point):
        return target + scale * (point - origin)

    section = geometry['sectionView']
    lines, regions = section['segments'], section['regions']
    if section.get('truncated') or not 2 <= len(regions) <= min(64, len(contours)):
        return None
    if not 6 <= len(lines) <= min(2000, len(segments)) or len(segments) > _MAX_SEGMENTS:
        return None
    handles = [line.get('handle') for line in lines]
    if 'handles' in section and sorted(section['handles']) != sorted(handles):
        return None
    if any(handles) and (not all(handles) or len(set(handles)) != len(lines)):
        return None

    grid = _segment_grid(segments)
    used_segments = set()
    edges = {}
    for line in lines:
        a, b = _point(line['start']), _point(line['end'])
        key = _edge(a, b)
        index = _unique_segment(grid, project(a), project(b))
        if len(key) != 2 or key in edges or index is None or index in used_segments:
            return None
        used_segments.add(index)
        edges[key] = index, line.get('handle')

    models = [_ring(region) for region in regions]
    projections = [[project(point) for point in model] for model in models]
    rings = list(_candidate_rings(contours, projections))
    used_vertices = set()
    selected = []
    for region, model, expected in zip(regions, models, projections):
        vertices = set(map(_key, model))
        if used_vertices.intersection(vertices):
            return None
        used_vertices.update(vertices)
        candidates = [(i, order) for i, vertices in rings
                      if (order := _aligned(expected, vertices)) is not None]
        if len(candidates) != 1:
            return None
        index, ordered = candidates[0]
        if index in selected:
            return None
        selected.append(index)

        # A matching outline and nearby independent lines are insufficient. Each
        # contour edge must be the very PDF segment paired to its DWG edge.
        region_handles = []
        for i, point in enumerate(model):
            edge_index, handle = edges[_edge(model[i - 1], point)]
            region_handles.append(handle)
            line = segments[edge_index]
            if _edge(_point(line['start']), _point(line['end'])) != _edge(ordered[i - 1], ordered[i]):
                return None
        if 'handles' in region and sorted(region['handles']) != sorted(region_handles):
            return None
    # Each unique edge was inserted in sectionView.segments order.
    return [index for index, _ in edges.values()], selected


def aligned_profile(segments, contours, anchor, geometry) -> tuple[list[int], list[int]] | None:
    """Return original PDF indices in DWG sectionView.segments and regions order."""
    try:
        return _match(segments, contours, anchor, geometry)
    except (KeyError, TypeError, ValueError, ArithmeticError, AttributeError):
        return None
