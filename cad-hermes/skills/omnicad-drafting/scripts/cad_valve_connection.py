"""Extract conservative valve connection-end evidence from explicit millimetre layers."""

from collections import defaultdict
import hashlib
import json
from math import atan2, degrees, dist, isclose

from ezdxf.document import Drawing

from cad_external_views import _continuous, _visible


EPS = 1e-6
GEOMETRY_LAYER = 'CONNECTION_GEOMETRY_MM'
NOTES_LAYER = 'CONNECTION_NOTES'
ENGINEERING_KINDS = ('material', 'void', 'shaft', 'fastener', 'adjacent-part')
_KIND_ALIASES = {'axis': 'shaft', 'bolt': 'fastener', 'nut': 'fastener', 'washer': 'fastener',
                 '轴': 'shaft', '阀杆': 'shaft', '螺栓': 'fastener', '螺母': 'fastener', '垫片': 'fastener'}


def _point(value):
    return [round(float(value.x), 9), round(float(value.y), 9)]


def _bounds(points):
    values = [point for point in points if point is not None]
    if not values:
        return None
    return [round(min(point[0] for point in values), 9),
            round(min(point[1] for point in values), 9),
            round(max(point[0] for point in values), 9),
            round(max(point[1] for point in values), 9)]


def _number(value):
    return round(float(value), 9)


def _canonical_kind(kind):
    value = str(kind).casefold()
    return _KIND_ALIASES.get(value, value)


def _hatch_allowed(kind):
    return _canonical_kind(kind) == 'material'


def _kind_candidates():
    return [{'kind': kind, 'hatchAllowed': _hatch_allowed(kind), 'needsConfirmation': True}
            for kind in ENGINEERING_KINDS]


def _uniform_holes(center, circles):
    buckets = defaultdict(list)
    for circle in circles:
        radius = float(circle.dxf.radius)
        radial = dist(circle.dxf.center, center)
        if radial <= EPS:
            continue
        buckets[(round(radius, 7), round(radial, 7))].append(circle)
    candidates = []
    for holes in buckets.values():
        if len(holes) < 3:
            continue
        angles = sorted((degrees(atan2(item.dxf.center.y - center.y,
                                      item.dxf.center.x - center.x)) % 360, item)
                        for item in holes)
        step = 360 / len(angles)
        if all(isclose((angles[index][0] - angles[index - 1][0]) % 360, step,
                       rel_tol=0, abs_tol=1e-5) for index in range(len(angles))):
            candidates.append((len(holes), angles))
    return max(candidates, key=lambda item: item[0], default=(0, []))[1]


def _pitch_circle(doc, center, radial):
    for item in doc.modelspace().query('CIRCLE'):
        if item.dxf.layer.casefold() != NOTES_LAYER.casefold() or not _visible(doc, item):
            continue
        if dist(item.dxf.center, center) <= EPS and isclose(item.dxf.radius, radial,
                                                            rel_tol=0, abs_tol=EPS):
            return item
    return None


def _line_evidence(doc, layer):
    lines = [item for item in doc.modelspace().query('LINE')
             if item.dxf.layer.casefold() == layer.casefold() and _visible(doc, item)
             and _continuous(doc, item)]
    points = [[float(item.dxf.start.x), float(item.dxf.start.y)] for item in lines]
    points.extend([float(item.dxf.end.x), float(item.dxf.end.y)] for item in lines)
    return lines, _bounds(points)


def _point_key(point):
    return tuple(round(float(value), 6) for value in point)


def _polygon_area(points):
    return abs(sum(left[0] * right[1] - right[0] * left[1]
                   for left, right in zip(points, [*points[1:], points[0]])) / 2)


def _point_in_polygon(point, polygon):
    x, y = point
    inside = False
    for left, right in zip(polygon, [*polygon[1:], polygon[0]]):
        crosses = (left[1] > y) != (right[1] > y)
        if crosses and x < (right[0] - left[0]) * (y - left[1]) / (right[1] - left[1]) + left[0]:
            inside = not inside
    return inside


def _contains_region(outer, inner):
    if inner['area'] >= outer['area'] - EPS:
        return False
    outer_bounds = outer['bounds']
    inner_bounds = inner['bounds']
    if (inner_bounds[0] < outer_bounds[0] - EPS or inner_bounds[1] < outer_bounds[1] - EPS or
            inner_bounds[2] > outer_bounds[2] + EPS or inner_bounds[3] > outer_bounds[3] + EPS):
        return False
    return all(_point_in_polygon(point, outer['points'][:-1]) for point in inner['points'][:-1])


def _classify_regions(regions):
    for region in regions:
        depth = sum(_contains_region(outer, region) for outer in regions if outer is not region)
        region['kind'] = 'void' if depth % 2 else 'material'
        region['category'] = region['kind']
        region['hatchAllowed'] = _hatch_allowed(region['kind'])
    return regions


def _section_regions(lines):
    """Return closed line components as reviewable section-region candidates."""
    edges = []
    graph = defaultdict(list)
    for item in lines:
        start = _point(item.dxf.start)
        end = _point(item.dxf.end)
        edge = {'handle': item.dxf.handle, 'start': start, 'end': end}
        index = len(edges)
        edges.append(edge)
        graph[_point_key(start)].append(index)
        graph[_point_key(end)].append(index)
    regions = []
    visited = set()
    for first in range(len(edges)):
        if first in visited:
            continue
        component = []
        queue = [first]
        while queue:
            index = queue.pop()
            if index in visited:
                continue
            visited.add(index)
            component.append(index)
            edge = edges[index]
            for point in (edge['start'], edge['end']):
                queue.extend(candidate for candidate in graph[_point_key(point)] if candidate not in visited)
        vertices = defaultdict(int)
        for index in component:
            edge = edges[index]
            vertices[_point_key(edge['start'])] += 1
            vertices[_point_key(edge['end'])] += 1
        if len(component) < 3 or any(count != 2 for count in vertices.values()):
            continue
        ordered = []
        handles = []
        current = component[0]
        start = edges[current]['start']
        point = start
        previous = None
        while True:
            edge = edges[current]
            handles.append(edge['handle'])
            if _point_key(edge['start']) == _point_key(point):
                next_point = edge['end']
            else:
                next_point = edge['start']
            ordered.append(point)
            if _point_key(next_point) == _point_key(start):
                ordered.append(next_point)
                break
            choices = [candidate for candidate in graph[_point_key(next_point)] if candidate != current]
            if len(choices) != 1:
                break
            previous, current, point = current, choices[0], next_point
            if current == component[0] or len(handles) > len(component):
                break
        if len(ordered) < 4 or _point_key(ordered[0]) != _point_key(ordered[-1]):
            continue
        ordered = [[round(float(value), 9) for value in point] for point in ordered]
        regions.append({
            'id': 'section-region-' + min(handles), 'handles': handles, 'points': ordered,
            'bounds': _bounds(ordered), 'area': round(_polygon_area(ordered[:-1]), 9),
            'kind': 'unknown', 'kindCandidates': _kind_candidates(), 'hatchAllowed': False,
            'needsConfirmation': True,
        })
    return _classify_regions(sorted(regions, key=lambda item: (item['bounds'][0], item['bounds'][1], item['id'])))


def _projection_fingerprint(candidate):
    return hashlib.sha256(json.dumps(candidate, ensure_ascii=False, sort_keys=True,
                                     separators=(',', ':')).encode('utf-8')).hexdigest()


def _table_checks(geometry, table):
    if not table:
        return []
    values = {item['name']: item['value'] for item in table.get('fields', [])}
    checks = []
    for name, value, handles in geometry:
        table_value = values.get(name)
        if table_value is None and name == 'holeDiameter':
            table_value = table.get('holePattern', {}).get('diameter')
        if table_value is None and name == 'holeCount':
            table_value = table.get('holePattern', {}).get('count')
        if table_value is None:
            continue
        checks.append({'name': name, 'geometryValue': value, 'tableValue': table_value,
                       'absoluteError': abs(value - table_value),
                       'status': '一致' if isclose(value, table_value, rel_tol=0, abs_tol=EPS) else '差异',
                       'handles': handles})
    return checks


def connection_geometry(doc: Drawing, table=None):
    """Return one explicit connection-end candidate, or ``None`` when evidence is incomplete."""
    if doc.units != 4:
        return None
    circles = [item for item in doc.modelspace().query('CIRCLE')
               if item.dxf.layer.casefold() == GEOMETRY_LAYER.casefold()
               and _visible(doc, item) and _continuous(doc, item)]
    if len(circles) < 5:
        return None
    candidates = []
    for outer in circles:
        concentric = [item for item in circles if item is not outer and
                      dist(item.dxf.center, outer.dxf.center) <= EPS and
                      item.dxf.radius < outer.dxf.radius - EPS]
        if len(concentric) != 1:
            continue
        holes = _uniform_holes(outer.dxf.center, [item for item in circles
                                                  if item is not outer and item not in concentric])
        if len(holes) < 3:
            continue
        candidates.append((outer, concentric[0], holes))
    if len(candidates) != 1:
        return None
    outer, bore, holes = candidates[0]
    center = outer.dxf.center
    radial = dist(holes[0][1].dxf.center, center)
    pitch = _pitch_circle(doc, center, radial)
    hole_rows = []
    for angle, item in holes:
        hole_rows.append({'handle': item.dxf.handle, 'center': _point(item.dxf.center),
                          'radius': round(float(item.dxf.radius), 9),
                          'angleDegrees': round(angle, 9)})
    end_handles = [outer.dxf.handle, bore.dxf.handle]
    if pitch:
        end_handles.append(pitch.dxf.handle)
    end_handles.extend(item['handle'] for item in hole_rows)
    lines, section_bounds = _line_evidence(doc, GEOMETRY_LAYER)
    section_segments = [{'handle': item.dxf.handle, 'start': _point(item.dxf.start),
                         'end': _point(item.dxf.end)} for item in lines]
    regions = _section_regions(lines)
    dimensions = [
        ('D', _number(2 * outer.dxf.radius), [outer.dxf.handle]),
        ('D2', _number(2 * bore.dxf.radius), [bore.dxf.handle]),
        ('D1', _number(2 * radial), [pitch.dxf.handle] if pitch else [item['handle'] for item in hole_rows]),
        ('holeDiameter', _number(2 * holes[0][1].dxf.radius), [item['handle'] for item in hole_rows]),
        ('holeCount', float(len(hole_rows)), [item['handle'] for item in hole_rows]),
    ]
    projection = {
        'id': 'connection-end-A->section-view:x',
        'sourceView': 'connection-end-A', 'targetView': 'section-view',
        'relation': 'orthographic', 'axis': 'x',
        'evidence': {'sourceHandles': end_handles, 'targetHandles': [item.dxf.handle for item in lines],
                     'links': [
                         {'id': 'outer-to-section', 'relation': 'outline', 'sourceHandles': [outer.dxf.handle],
                          'targetHandles': [handle for region in regions for handle in region['handles']],
                          'targetRegionIds': [region['id'] for region in regions], 'confidence': 0.82,
                          'needsConfirmation': True},
                         {'id': 'bore-to-section', 'relation': 'bore', 'sourceHandles': [bore.dxf.handle],
                          'targetHandles': [handle for region in regions for handle in region['handles']],
                          'targetRegionIds': [region['id'] for region in regions], 'confidence': 0.78,
                          'needsConfirmation': True},
                     ]},
        'needsConfirmation': True,
        'reason': '同层几何确认了端视与剖视候选，闭合轮廓和特征投影仍需人工核对。',
    }
    projection['evidenceFingerprint'] = _projection_fingerprint(projection)
    return {
        'version': 1,
        'units': 'mm',
        'sourceLayer': GEOMETRY_LAYER,
        'confidence': 0.99 if pitch else 0.93,
        'connectionEnd': {
            'id': 'connection-end-A', 'view': 'end', 'center': _point(center),
            'bounds': _bounds([[_point(item.dxf.center)[0] + dx * item.dxf.radius,
                                _point(item.dxf.center)[1] + dy * item.dxf.radius]
                               for item in [outer, bore, *[row[1] for row in holes]]
                               for dx, dy in ((-1, -1), (1, 1))]),
            'outer': {'handle': outer.dxf.handle, 'diameter': _number(2 * outer.dxf.radius)},
            'bore': {'handle': bore.dxf.handle, 'diameter': _number(2 * bore.dxf.radius)},
            'pitch': {'handle': pitch.dxf.handle if pitch else None, 'diameter': _number(2 * radial),
                      'source': 'geometry' if pitch else 'hole-centres'},
            'holeDiameter': _number(2 * holes[0][1].dxf.radius),
            'holeCount': len(hole_rows), 'holes': hole_rows, 'entityHandles': end_handles,
        },
        'sectionView': {'id': 'section-view', 'view': 'section', 'layer': GEOMETRY_LAYER,
                        'handles': [item.dxf.handle for item in lines], 'segments': section_segments,
                        'regions': regions,
                        'bounds': section_bounds},
        'projectionCandidates': [projection] if lines else [],
        'dimensions': [{'name': name, 'value': value, 'handles': handles} for name, value, handles in dimensions],
        'tableChecks': _table_checks(dimensions, table),
    }


def connection_view_matches(geometry: dict | None) -> list[dict]:
    """Expose connection-end projection candidates without mixing them into circle matches."""
    if not geometry:
        return []
    connection_end = geometry.get('connectionEnd') or {}
    section_view = geometry.get('sectionView') or {}
    source_handles = list(connection_end.get('entityHandles') or [])
    target_handles = list(section_view.get('handles') or [])
    if not source_handles or not target_handles:
        return []
    target_region_ids = [region['id'] for region in section_view.get('regions', [])
                         if isinstance(region, dict) and region.get('id')]
    rows = []
    for candidate in geometry.get('projectionCandidates', []):
        if not isinstance(candidate, dict):
            continue
        evidence = candidate.get('evidence') or {}
        rows.append({
            'id': candidate.get('id', 'connection-end-A->section-view'),
            'kind': 'connection-projection',
            'sourceView': candidate.get('sourceView', connection_end.get('id', 'connection-end-A')),
            'targetView': candidate.get('targetView', section_view.get('id', 'section-view')),
            'relation': candidate.get('relation', 'orthographic'),
            'axis': candidate.get('axis'),
            'sourceHandles': list(evidence.get('sourceHandles') or source_handles),
            'targetHandles': list(evidence.get('targetHandles') or target_handles),
            'targetRegionIds': target_region_ids,
            'links': list(evidence.get('links') or []),
            'status': 'candidate',
            'needsConfirmation': True,
            'evidenceFingerprint': candidate.get('evidenceFingerprint'),
            'reason': candidate.get('reason', '连接端与剖视候选仍需人工核对。'),
        })
    return rows
