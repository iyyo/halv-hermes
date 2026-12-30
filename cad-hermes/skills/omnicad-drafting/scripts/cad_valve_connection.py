"""Extract conservative valve connection-end evidence from explicit millimetre layers."""

from collections import defaultdict
from math import atan2, degrees, dist, isclose

from ezdxf.document import Drawing

from cad_external_views import _continuous, _visible


EPS = 1e-6
GEOMETRY_LAYER = 'CONNECTION_GEOMETRY_MM'
NOTES_LAYER = 'CONNECTION_NOTES'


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
    dimensions = [
        ('D', _number(2 * outer.dxf.radius), [outer.dxf.handle]),
        ('D2', _number(2 * bore.dxf.radius), [bore.dxf.handle]),
        ('D1', _number(2 * radial), [pitch.dxf.handle] if pitch else [item['handle'] for item in hole_rows]),
        ('holeDiameter', _number(2 * holes[0][1].dxf.radius), [item['handle'] for item in hole_rows]),
        ('holeCount', float(len(hole_rows)), [item['handle'] for item in hole_rows]),
    ]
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
                        'bounds': section_bounds},
        'projectionCandidates': [{
            'sourceView': 'connection-end-A', 'targetView': 'section-view',
            'relation': 'orthographic', 'axis': 'x',
            'evidence': {'sourceHandles': end_handles, 'targetHandles': [item.dxf.handle for item in lines]},
            'needsConfirmation': True,
            'reason': '同层几何确认了端视与剖视候选，原图没有提供可直接绑定的投影标记。',
        }] if lines else [],
        'dimensions': [{'name': name, 'value': value, 'handles': handles} for name, value, handles in dimensions],
        'tableChecks': _table_checks(dimensions, table),
    }
