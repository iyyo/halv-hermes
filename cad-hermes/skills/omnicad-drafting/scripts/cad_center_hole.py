"""Check B centre holes against the shaft recipe on both sides of DWG conversion."""

from math import isclose, sqrt

from ezdxf.document import Drawing
from ezdxf.entities import Dimension
from ezdxf.layouts import Modelspace
from ezdxf.math import Vec2

from cad_readback import dimension_readings
from cad_section import dimension_label, js_number, material_boundaries

_DIAMETERS = ('outerDiameter', 'seatDiameter', 'diameter')
_FIELDS = (*_DIAMETERS, 'depth', 'tipDepth')
_DETAIL_IDS = ('main-drill', 'section', 'material', 'axis', 'note-0', 'note-1', 'note-2',
               *(field + '-dimension' for field in _FIELDS))
_EPS = 1e-8


def _stations(segment: dict) -> list[tuple[float, float]]:
    """Axial distance and radius at each change of slope, from the face inward."""
    hole = segment['centerHole']
    if (not isinstance(hole, dict) or hole.get('form') != 'B'
            or any(segment.get(key) is not None for key in ('thread', 'slot', 'square'))):
        raise ValueError('Expected a single B center hole feature')
    if 'original' in hole and (not isinstance(hole['original'], str) or not 1 <= len(hole['original'].strip()) <= 500):
        raise ValueError('Invalid center hole original')
    for field in _FIELDS:
        value = hole.get(field)
        if type(value) not in (int, float) or not 0 < value <= 1e6 or round(value, 3) != value:
            raise ValueError(f'Invalid center hole {field}')
    outer, seat, bore = (hole[key] / 2 for key in _DIAMETERS)
    if not bore < seat < outer < segment['diameter'] / 2:
        raise ValueError('Incorrect center hole diameter order')
    guard_end = (outer - seat) / sqrt(3)
    seat_end = guard_end + (seat - bore) * sqrt(3)
    depth, tip = hole['depth'], hole['tipDepth']
    if depth <= seat_end or round(depth * 1000) + round(tip * 1000) >= round(segment['length'] * 1000):
        raise ValueError('Invalid center hole depth or tip clearance')
    return [(0, outer), (guard_end, seat), (seat_end, bore), (depth, bore), (depth + tip, 0)]


def _dimension(drawing: Drawing, readings: dict, name: str, field: str, value: float) -> Dimension:
    row = readings.get(name)
    if not row or not isclose(row['value'], value, rel_tol=0, abs_tol=_EPS):
        raise ValueError(f'Missing or incorrect center hole dimension {name}')
    dim = drawing.entitydb[row['handle']]
    cached = dim.dxf.get('actual_measurement')
    if cached not in (None, -1) and not isclose(cached, value, rel_tol=0, abs_tol=_EPS):
        raise ValueError(f'Incorrect cached measurement for {name}')
    prefix = 'Ø' if field in _DIAMETERS else ''
    text, post, labels, precision = dimension_label(dim)
    if ((text, post, labels) != ('<>', prefix + '<>', (prefix + js_number(value),))
            or precision[0] != 3 or dim.dxf.layer != 'DIMENSIONS'):
        raise ValueError(f'Incorrect center hole label for {name}')
    return dim


def _same(actual, expected: list[Vec2]) -> bool:
    return len(actual) == len(expected) and all(a.distance(b) <= _EPS for a, b in zip(actual, expected))


def _bore(stations: list[tuple[float, float]], face: Vec2, direction: int) -> list[Vec2]:
    top = [face + Vec2(direction * x, y) for x, y in stations]
    return top + [face + Vec2(direction * x, -y) for x, y in stations[-2::-1]]


def _check_dimensions(drawing: Drawing, rows: dict, items: dict, hole: dict, stations: list,
                      direction: int, path: str, prefix: str) -> Vec2:
    endpoints = {}
    for field in _FIELDS:
        key = f'{prefix}-{field}-dimension'
        item = items.get(key, {})
        if (item.get('type') != 'linear_dimension' or item.get('expected') != hole[field]
                or item.get('source') != f'{path}.{field}'):
            raise ValueError(f'Invalid center hole dimension binding {key}')
        data = _dimension(drawing, rows, key, field, hole[field]).dxf
        endpoints[field] = [Vec2(data.defpoint2), Vec2(data.defpoint3)]
    face = endpoints['outerDiameter'][0].lerp(endpoints['outerDiameter'][1])
    points = _bore(stations, face, direction)
    for field, (a, b) in {'outerDiameter': (0, 8), 'seatDiameter': (1, 7), 'diameter': (3, 5),
                          'depth': (0, 3), 'tipDepth': (5, 4)}.items():
        pair = endpoints[field]
        if not (_same(pair, [points[a], points[b]]) or _same(pair, [points[b], points[a]])):
            raise ValueError(f'Wrong center hole endpoints for {field}')
    return face


def _check_main(space: Modelspace, shaft: Vec2, direction: int, segment: dict, main: list[Vec2]) -> None:
    radius = segment['diameter'] / 2
    end = shaft + Vec2(direction * segment['length'], 0)
    offset = Vec2(0, radius)
    left, right = (shaft, end) if direction == 1 else (end, shaft)
    expected = [left + offset, right + offset, right - offset, left - offset]
    matches = 0
    for profile in space.query('LWPOLYLINE[layer=="OUTLINE"]'):
        if not profile.closed or profile.has_arc or len(profile) < 4:
            continue
        points = [Vec2(p) for p in profile.get_points('xy')]
        middle = len(points) // 2
        edge = points[:2] + points[-2:] if direction == 1 else points[middle - 2:middle + 2]
        if _same(edge, expected):
            matches += 1
    if matches != 1:
        raise ValueError('Center hole does not match the shaft end face')
    hidden = [entity for entity in space.query('LWPOLYLINE[layer=="HIDDEN"]')
              if _same([Vec2(p) for p in entity.get_points('xy')], main)]
    if (len(hidden) != 1 or hidden[0].closed or hidden[0].has_arc
            or hidden[0].dxf.linetype.upper() != 'BYLAYER'
            or space.doc.layers.get('HIDDEN').dxf.linetype.upper() != 'DASHED'):
        raise ValueError('Wrong center hole main view or hidden line')


def _check_geometry(space: Modelspace, items: dict, prefix: str, segment: dict, stations: list,
                    direction: int, face: Vec2, shaft: Vec2, gap: float) -> None:
    main = _bore(stations, shaft, direction)
    _check_main(space, shaft, direction, segment, main)
    radius = segment['diameter'] / 2
    reach = stations[-1][0]
    span = min(segment['length'], reach + gap)
    step = min(gap / 6, radius / 4, (span - reach) / 3)
    stop = span - step

    def at(x: float, y: float) -> Vec2:
        return face + Vec2(direction * x, y)

    contour = [at(0, -radius), at(stop, -radius), at(stop, -2 * step), at(stop - step, -step / 2),
               at(span, step / 2), at(stop, 2 * step), at(stop, radius), at(0, radius),
               *_bore(stations, face, direction)]
    if direction < 0:
        contour.reverse()
    for key, expected in [('main-drill', main), ('section', contour), ('material', contour)]:
        item = items.get(f'{prefix}-{key}', {})
        if not _same([Vec2(p) for p in item.get('points', [])], expected):
            raise ValueError(f'Incorrect center hole {key} contour')
    # A neighbouring keyway may have an open SECTION polyline and a circular rim.
    outlines = space.query('LWPOLYLINE[layer=="SECTION"]')
    loops = ([Vec2(p) for p in entity.get_points('xy')] for entity in outlines if entity.closed and not entity.has_arc)
    if sum(_same(loop, contour) for loop in loops) != 1:
        raise ValueError('Incorrect center hole SECTION geometry')
    if sum(_same(loop, contour) for loop in material_boundaries(space, 'HATCH')) != 1:
        raise ValueError('Incorrect center hole HATCH boundary')
    axis = [at(-gap / 3, 0), at(span + gap / 3, 0)]
    if sum(_same([Vec2(line.dxf.start), Vec2(line.dxf.end)], axis)
           for line in space.query('LINE[layer=="CENTER"]')) != 1:
        raise ValueError('Missing center hole detail axis')


def _check_notes(space: Modelspace, items: dict, prefix: str, index: int, hole: dict) -> None:
    side = '左端' if index == 0 else '右端'
    expected = [f'轴段 {index + 1} · {side}B 型中心孔',
                f"B{js_number(hole['diameter'])}/{js_number(hole['outerDiameter'])} 中心孔",
                '保护锥 120° · 工作锥 60° · 钻尖深度另计']
    texts = space.query('TEXT[layer=="NOTES"]')
    for number, label in enumerate(expected):
        note = items.get(f'{prefix}-note-{number}', {})
        if (note.get('text') != label or note.get('source', {}).get('original') != hole.get('original')
                or sum(t.dxf.text == label and Vec2(t.dxf.insert).distance(note['insert']) <= _EPS
                       for t in texts) != 1):
            raise ValueError(f'Incorrect center hole note {number}')


def check_center_holes(request: dict, drawing: Drawing) -> None:
    """Require each end to have its own hole, material section and five native dimensions."""
    if 'stem' not in request:
        return
    segments = request['stem']['recipe']['segments']
    holes = {i: segment for i, segment in enumerate(segments) if 'centerHole' in segment}
    entities = request['entities']
    details = [item for item in entities if '-centerHole-' in item.get('id', '') and item['id'].startswith('stem-detail-')]
    items = {item['id']: item for item in details}
    expected_ids = {f'stem-detail-{i + 1}-centerHole-{suffix}' for i in holes for suffix in _DETAIL_IDS}
    if len(items) != len(details) or items.keys() != expected_ids:
        raise ValueError('Missing, duplicate or stale center hole entities')
    if not holes:
        return
    dimensions = [item for item in entities if item['type'] in ('linear_dimension', 'radius_dimension', 'angular_dimension')]
    rows = {row['dimensionId']: row for row in dimension_readings(dimensions, drawing)}
    gap = max(10, max(segment['diameter'] for segment in segments) / 6)
    total = sum(round(segment['length'] * 1000) for segment in segments) / 1000
    for index, segment in holes.items():
        if len(segments) < 2 or index not in (0, len(segments) - 1):
            raise ValueError('Center hole must be on a terminal segment')
        stations = _stations(segment)
        direction = 1 if index == 0 else -1
        shaft = Vec2(0 if index == 0 else total, 0)
        prefix = f'stem-detail-{index + 1}-centerHole'
        path = f'stem.segments[{index}].centerHole'
        face = _check_dimensions(drawing, rows, items, segment['centerHole'], stations, direction, path, prefix)
        _check_geometry(drawing.modelspace(), items, prefix, segment, stations, direction, face, shaft, gap)
        _check_notes(drawing.modelspace(), items, prefix, index, segment['centerHole'])
