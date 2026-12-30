"""Check flange countersinks against native model-space geometry before delivery."""

from collections.abc import Iterator
import math
import sys

from ezdxf.document import Drawing
from ezdxf.entities import Dimension
from ezdxf.layouts import Modelspace
from ezdxf.math import Vec2

from cad_angular import check_angular
from cad_readback import dimension_readings
from cad_group_sections import main_boundaries
from cad_section import check_hole_pattern, circle_linetype, dimension_label, js_number


_EPSILON = 1e-9  # Same coordinate tolerance as native dimension readback, in mm.


def _positive(values: dict, key: str) -> float:
    value = values.get(key)
    if type(value) not in (int, float) or not 0 < value <= 1e6:
        raise ValueError(f'Invalid countersink {key}')
    return value


def countersink_depth(recipe: dict, sink: dict) -> float:
    if recipe.get('counterbore') is not None or sink.get('face') not in ('front', 'back'):
        raise ValueError('Expected one countersink machining face and no counterbore')
    if 'original' in sink:
        original = sink['original']
        if not isinstance(original, str) or not 1 <= len(original.strip()) <= 256:
            raise ValueError('Invalid countersink original notation')
    count = recipe.get('holeCount')
    if type(count) is not int or not 1 <= count <= 1994:
        raise ValueError('Invalid countersink hole count')
    thickness = _positive(recipe, 'thickness')
    radial = (_positive(sink, 'diameter') - _positive(recipe, 'holeDiameter')) / 2
    angle = _positive(sink, 'angleDegrees')
    if angle >= 180 or radial <= 0:
        raise ValueError('Invalid countersink included angle or diameter')
    slope = math.tan(math.radians(angle / 2))
    if slope <= 0:
        raise ValueError('Invalid countersink slope')
    depth = radial if angle == 90 else radial / slope
    if depth <= 0 or thickness - depth <= sys.float_info.epsilon * thickness:
        raise ValueError('Countersink must leave positive thickness')
    return depth


def _check_note(items: list[dict], space: Modelspace, recipe: dict, sink: dict) -> dict | None:
    face = '正面' if sink['face'] == 'front' else '背面'
    expected = (f"{recipe['holeCount']}×{face}锥形沉孔 "
                f"Ø{js_number(sink['diameter'])}×{js_number(sink['angleDegrees'])}°")
    angles = [item for item in items if item.get('id') == 'countersink-angle-dimension']
    notes = [item for item in items if item.get('id') == 'countersink-note']
    if len(angles) != 1:
        raise ValueError('Expected one countersink-angle-dimension')
    angle = angles[0]
    if angle['type'] == 'text' and not notes:
        other = {'pattern-g1-angle-dimension'}
        for group in recipe.get('additionalGroups', []):
            other.add(f"pattern-{group['id']}-angle-dimension")
            if 'countersink' in group:
                other.add(group['id'] + '-countersink-angle-dimension')
        if any(item['type'] == 'angular_dimension' and item.get('id') not in other for item in items):
            raise ValueError('Unexpected angle alongside legacy countersink-angle-dimension')
        notes, angle = angles, None
    elif angle['type'] != 'angular_dimension' or angle.get('layer') != 'DIMENSIONS':
        raise ValueError('Expected countersink-angle-dimension on DIMENSIONS')
    if len(notes) != 1 or notes[0]['type'] != 'text' or notes[0].get('text') != expected:
        raise ValueError(f'Expected countersink-note for countersink-angle-dimension: {expected}')
    actual = [text.dxf for text in space.query('TEXT') if '锥形沉孔' in text.dxf.text]
    if recipe.get('additionalGroups'):
        additional = {item['text'] for item in items if item.get('id', '').endswith('-countersink-note')}
        actual = [text for text in actual if text.text not in additional]
    if (len(actual) != 1 or actual[0].text != expected
            or Vec2(actual[0].insert).distance(notes[0]['insert']) > _EPSILON):
        raise ValueError(f'Expected one countersink angle TEXT: {expected}')
    return angle


def _check_circles(items: list[dict], space: Modelspace, recipe: dict, sink: dict, pitch: float) -> None:
    count = recipe['holeCount']
    holes = [item for item in items if item.get('layer') == 'HOLES' and item['type'] == 'circle']
    mouths = {item.get('id'): item for item in items
              if item.get('layer') == 'COUNTERSINK' and item['type'] == 'circle'}
    if len(holes) != count or len(mouths) != count or space.query('CIRCLE[layer=="COUNTERBORE"]'):
        raise ValueError('Invalid countersink circle count or conflicting counterbore')
    for hole in holes:
        hole_id = hole.get('id')
        if not isinstance(hole_id, str) or not hole_id:
            raise ValueError('Missing countersink through hole ID')
        mouth = mouths.pop('countersink-' + hole_id, None)
        if mouth is None or mouth['center'] != hole['center'] or mouth.get('throughHoleId', hole_id) != hole_id:
            raise ValueError('Countersink must be coaxial with its through hole')

    pattern = 'DASHED' if sink['face'] == 'back' else 'CONTINUOUS'
    check_hole_pattern(space, recipe, 'HOLES', recipe['holeDiameter'], pitch)
    check_hole_pattern(space, recipe, 'COUNTERSINK', sink['diameter'], pitch, pattern)


def check_cone_angle(dim: Dimension, item: dict, sink: dict, axis: float, face: float) -> None:
    """Bind the ordered rays to the two A-A mouths and their projected apex."""
    degrees = sink['angleDegrees']
    if item.get('expected') != degrees:
        raise ValueError('Wrong countersink-angle-dimension expected value')
    check_angular(dim, item)
    override, _, pattern, _ = circle_linetype(dim)
    if pattern != 'CONTINUOUS' or override not in ('BYLAYER', 'CONTINUOUS'):
        raise ValueError('Expected continuous countersink angular dimension lines')
    sign = 1 if sink['face'] == 'front' else -1
    radius = sink['diameter'] / 2
    apex = face + sign * radius / math.tan(math.radians(degrees / 2))
    data = dim.dxf
    if (Vec2(data.defpoint4).distance((axis, apex)) > _EPSILON
            or Vec2(data.defpoint2).distance((axis - sign * radius, face)) > _EPSILON
            or Vec2(data.defpoint3).distance((axis + sign * radius, face)) > _EPSILON
            or abs(item['base'][0] - axis) > _EPSILON or sign * (apex - item['base'][1]) <= 0):
        raise ValueError('Wrong A-A countersink angular dimension or bisector')


def _section_faces(items: list[dict], drawing: Drawing, recipe: dict, sink: dict,
                   pitch: float, angle: dict | None) -> tuple[float, float]:
    dimensions = [item for item in items if item['type'] in ('linear_dimension', 'angular_dimension')]
    readings = {row['dimensionId']: row for row in dimension_readings(dimensions, drawing)}

    def native(name: str, expected: float) -> Dimension:
        row = readings.get(name)
        if not row or abs(row['value'] - expected) > _EPSILON:
            raise ValueError(f'Missing or incorrect native {name}')
        return drawing.entitydb[row['handle']]

    thickness = native('thickness-dimension', recipe['thickness']).dxf
    front, back = sorted((thickness.defpoint2.y, thickness.defpoint3.y))
    if abs(back - front - recipe['thickness']) > _EPSILON:
        raise ValueError('Invalid countersink base thickness')
    face, exit_y = (front, back) if sink['face'] == 'front' else (back, front)
    if angle is not None:
        axis = pitch if recipe['holeCount'] % 2 else -pitch
        check_cone_angle(native(angle['id'], sink['angleDegrees']), angle, sink, axis, face)
    for name, diameter, y in [('countersink-diameter-dimension', sink['diameter'], face),
                              ('hole-dimension', recipe['holeDiameter'], exit_y)]:
        dim = native(name, diameter)
        points = sorted((dim.dxf.defpoint2, dim.dxf.defpoint3), key=lambda point: point.x)
        for point, sign in zip(points, (-1, 1)):
            if Vec2(point).distance((pitch + sign * diameter / 2, y)) > _EPSILON:
                raise ValueError(f'Wrong machining face or diameter endpoints for {name}')
        if name == 'countersink-diameter-dimension':
            text, post, labels, precision = dimension_label(dim)
            label = 'Ø' + f'{diameter:.{precision[0]}f}'.rstrip('0').rstrip('.')
            if (text, post, labels) != ('<>', 'Ø<>', (label,)):
                raise ValueError('Expected editable countersink diameter')
    return face, exit_y


def _wall_segments(points: list[Vec2], face: float) -> Iterator[tuple[Vec2, Vec2, Vec2]]:
    """Walk mouth, cone tip and exit in either winding, including the closing edge."""
    for i, first in enumerate(points):
        last = points[(i + 1) % len(points)]
        if first.x == last.x or first.y == last.y:
            continue
        if abs(first.y - face) < abs(last.y - face):
            yield first, last, points[(i + 2) % len(points)]
        else:
            yield last, first, points[i - 1]


def _check_walls(space: Modelspace, recipe: dict, items: list, sink: dict, pitch: float,
                 face: float, exit_y: float, depth: float) -> None:
    axes = [pitch] if recipe['holeCount'] % 2 else [pitch, -pitch]
    radius = sink['diameter'] / 2
    through = recipe['holeDiameter'] / 2
    for layer in ('SECTION', 'HATCH'):
        pending = [(axis + side * radius, axis + side * through) for axis in axes for side in (-1, 1)]
        for points in main_boundaries(space, layer, items):
            for mouth, tip, end in _wall_segments(points, face):
                if recipe.get('additionalGroups') and all(min(face, exit_y) < p.y < max(face, exit_y)
                                                          for p in (mouth, tip)):
                    continue  # Independent drill tips lie strictly inside the plate.
                wall = next((pair for pair in pending if abs(pair[0] - mouth.x) <= _EPSILON), None)
                if wall is None and any(group.get('countersink') or group.get('taperPin')
                                        for group in recipe.get('additionalGroups', [])):
                    continue  # Additional conical walls are checked against their own A-A profiles.
                if wall is None or abs(mouth.y - face) > _EPSILON:
                    raise ValueError(f'Unexpected A-A countersink mouth in {layer}')
                pending.remove(wall)
                axial = abs(tip.y - mouth.y)
                radial = abs(mouth.x - tip.x)
                angle = 2 * math.degrees(math.atan2(radial, axial))
                tolerance = math.degrees(4 * _EPSILON / math.hypot(radial, axial))
                if (abs(angle - sink['angleDegrees']) > tolerance or abs(axial - depth) > _EPSILON
                        or abs(tip.x - wall[1]) > _EPSILON):
                    raise ValueError(f'Incorrect A-A countersink angle or depth in {layer}')
                if (not min(face, exit_y) < tip.y < max(face, exit_y)
                        or end.distance((wall[1], exit_y)) > _EPSILON
                        or abs(abs(end.y - tip.y) - (recipe['thickness'] - depth)) > _EPSILON):
                    raise ValueError(f'Invalid A-A remaining thickness in {layer}')
        if pending:
            raise ValueError(f'Missing A-A countersink wall in {layer}')


def check_countersinks(request: dict, drawing: Drawing) -> None:
    """Validate the same feature on generated DXF and independently restored DWG."""
    if 'flange' not in request:
        return
    recipe = request['flange']['recipe']
    items = request['entities']
    space = drawing.modelspace()
    if 'countersink' not in recipe:
        if (any(item.get('layer') == 'COUNTERSINK' or item.get('id', '').startswith('countersink-')
                for item in items) or space.query('CIRCLE[layer=="COUNTERSINK"]')):
            raise ValueError('Stale countersink entities')
        return
    sink = recipe['countersink']
    if not isinstance(sink, dict):
        raise ValueError('Invalid countersink recipe')
    depth = countersink_depth(recipe, sink)
    pitch = _positive(recipe, 'pitchDiameter') / 2
    angle = _check_note(items, space, recipe, sink)
    _check_circles(items, space, recipe, sink, pitch)
    face, exit_y = _section_faces(items, drawing, recipe, sink, pitch, angle)
    _check_walls(space, recipe, items, sink, pitch, face, exit_y, depth)
