"""Native leaders, editable surface texture symbols and their DWG geometry."""

import math
from pathlib import Path
import re

from ezdxf.entities import Leader
from ezdxf.layouts import Modelspace
from ezdxf.math import Vec2

from cad_section import circle_linetype


_EPSILON = 1e-8
_ARROW = 'HALV_LEADER_ARROW'


def finish_text(item: dict) -> str:
    """Return the model-space TEXT content in ordinary decimal notation."""
    parameter, value = item.get('parameter'), item.get('value')
    if parameter not in ('Ra', 'Rz') or item.get('unit') != 'μm':
        raise ValueError('Expected Ra or Rz in μm')
    if type(value) not in (int, float) or not 0 < value <= 1e6 or round(value, 6) != value:
        raise ValueError('Invalid surface finish value or precision')
    return f'{parameter} {value:.6f}'.rstrip('0').rstrip('.')


def _right(item: dict) -> Vec2:
    height = item['height']
    return Vec2(item['base']) + Vec2(2 * height + 2 * height / math.sqrt(3), 2 * height)


def text_insert(item: dict) -> tuple[float, float]:
    """Return the left baseline insertion point of the editable roughness label."""
    right, height = _right(item), item['height']
    return right.x + 0.4 * height, right.y + 0.5 * height


def _number(value: object) -> bool:
    return type(value) in (int, float) and -1e6 <= value <= 1e6


def _point(values: object) -> Vec2:
    if not isinstance(values, (list, tuple)) or len(values) != 2 or not all(map(_number, values)):
        raise ValueError('Invalid LEADER point')
    return Vec2(values)


def _check_target(item: dict, target: dict, point: Vec2, direction: Vec2) -> None:
    kind = target['type']
    if kind != 'polyline' and 'edgeIndex' in item:
        raise ValueError('Only a polyline LEADER target accepts edgeIndex')
    if kind in ('arc', 'circle'):
        ray = point - _point(target.get('center'))
        radius = target.get('radius')
        if not _number(radius) or radius <= 0 or abs(ray.magnitude - radius) > _EPSILON:
            raise ValueError('LEADER arrow misses the circular contour')
        if kind == 'arc':
            start, end = target.get('start_angle'), target.get('end_angle')
            if not _number(start) or not _number(end):
                raise ValueError('Invalid LEADER arc angles')
            sweep = (end - start) % 360
            offset = (ray.angle_deg - start) % 360
            if not sweep or sweep + 1e-9 < offset < 360 - 1e-9:
                raise ValueError('LEADER arrow misses the target arc')
        if abs(ray.dot(direction)) <= _EPSILON * radius:
            raise ValueError('LEADER is tangent to the target')
        return
    if kind == 'line':
        first, last = _point(target.get('start')), _point(target.get('end'))
    elif kind == 'polyline':
        index, points = item.get('edgeIndex'), target['points']
        count = len(points) if target.get('closed') else len(points) - 1
        if type(index) is not int or not 0 <= index < count:
            raise ValueError('Invalid LEADER polyline edgeIndex')
        first, last = _point(points[index]), _point(points[(index + 1) % len(points)])
    else:
        raise ValueError('Expected a line, polyline, circle or arc LEADER target')
    length = first.distance(last)
    if length <= _EPSILON:
        raise ValueError('Empty LEADER target edge')
    axis, delta = (last - first) / length, point - first
    if (abs(axis.det(delta)) > _EPSILON or not -_EPSILON <= axis.dot(delta) <= length + _EPSILON
            or abs(axis.det(direction)) <= _EPSILON):
        raise ValueError('LEADER arrow misses or overlaps the target edge')


def _check_stem(segments: list[dict], finishes: dict[str, dict]) -> None:
    """Match each specified finish to the round land of the correct axial segment."""
    end = 0
    for index, segment in enumerate(segments):
        start = end
        end += segment['length']
        if 'roughness' not in segment:
            continue
        spec = segment['roughness']
        name = f"segment-{segment.get('id', index + 1)}-roughness"
        item = finishes.pop(name, None)
        if not item or not isinstance(spec, dict):
            raise ValueError(f'Missing stem roughness specification or callout: {name}')
        if 'original' in spec:
            original = spec['original']
            if not isinstance(original, str) or not 1 <= len(original.strip()) <= 500:
                raise ValueError('Invalid stem roughness original')
        if (item.get('source') != f'stem.segments[{index}].roughness.value'
                or item.get('targetId') != 'stem-profile' or 'edgeIndex' not in item
                or finish_text(item) != finish_text(spec)
                or item.get('removal', 'unspecified') != spec.get('removal', 'unspecified')):
            raise ValueError(f'Wrong stem roughness binding: {name}')
        thread = segment.get('thread', {})
        cut = segment.get('square', {}).get('length', 0)
        if thread.get('kind') == 'external':
            cut = thread['length']
        left, right = (start + cut, end) if index == 0 else (start, end - cut)
        point = _point(item.get('point'))
        if not left < point.x < right or abs(point.y - segment['diameter'] / 2) > _EPSILON:
            raise ValueError(f'Expected the outer cylindrical surface of {name}')
    if finishes:
        raise ValueError('Unexpected stem roughness callout')


def callout_ends(request: dict) -> dict[str, Vec2]:
    """Resolve contour and frame references before rendering, independent of entity order."""
    items = request['entities']
    callouts = [item for item in items if item['type'] in ('leader', 'surface_finish')]
    if 'stem' in request:
        finishes = {item.get('id'): item for item in callouts if item['type'] == 'surface_finish'}
        _check_stem(request['stem']['recipe']['segments'], finishes)
    if not callouts:
        return {}
    unique = {}
    for entity in items:
        key = entity.get('id')
        if isinstance(key, str) and key.strip():
            unique[key] = None if key in unique else entity
    ends = {}
    for item in callouts:
        name, height = item.get('id'), item.get('height')
        if unique.get(name) is not item or item.get('layer') != 'DIMENSIONS':
            raise ValueError('Expected a unique LEADER ID on DIMENSIONS')
        target = unique.get(item.get('targetId'))
        if target is None or not _number(height) or height <= 0:
            raise ValueError('Invalid LEADER target or height')
        point, base = _point(item.get('point')), _point(item.get('base'))
        if point.distance(base) < height or abs(point.y - base.y) <= _EPSILON:
            raise ValueError('Invalid LEADER bend')
        _check_target(item, target, point, base - point)
        if item['type'] == 'surface_finish':
            if item.get('removal', 'unspecified') not in ('unspecified', 'required', 'prohibited'):
                raise ValueError('Invalid surface finish removal')
            ends[name] = base + Vec2(2 * height, 0)
        else:
            frame = unique.get(item.get('annotationId'))
            if not frame or frame['type'] != 'feature_control_frame':
                raise ValueError('Expected a unique LEADER feature control frame')
            anchor = _point(frame['insert']) + Vec2(0, frame['height'] / 2)
            if anchor.x - base.x < height or abs(anchor.y - base.y) > _EPSILON:
                raise ValueError('LEADER must end at the left midpoint of its frame')
            ends[name] = anchor
    return ends


def draw_callout(space: Modelspace, item: dict, end: Vec2) -> None:
    """Use one native LEADER and a shared filled arrow block with a 0.8h by 0.3h head."""
    height = item['height']
    attrs = {'layer': item['layer']}
    if _ARROW not in space.doc.blocks:
        arrow = space.doc.blocks.new(_ARROW)
        half = 0.15 / 0.8
        arrow.add_solid([(0, 0), (-1, half), (-1, -half)], dxfattribs={'color': 0})
    space.add_leader(
        [item['point'], item['base'], end], dimstyle='Standard',
        override={'dimasz': 0.8 * height, 'dimldrblk': _ARROW},
        dxfattribs={**attrs, 'has_arrowhead': 1, 'has_hookline': 0},
    )
    if item['type'] == 'leader':
        return
    label = finish_text(item)
    span = height / math.sqrt(3)
    left = end + Vec2(-span, height)
    right = _right(item)
    space.add_line(end, left, dxfattribs=attrs)
    space.add_line(end, right, dxfattribs=attrs)
    space.add_line(right, right + Vec2((len(label) * 0.8 + 0.8) * height, 0), dxfattribs=attrs)
    if item.get('removal') == 'required':
        space.add_line(left, end + Vec2(span, height), dxfattribs=attrs)
    elif item.get('removal') == 'prohibited':
        space.add_circle(end + Vec2(0, 0.6 * height), 0.3 * height, dxfattribs=attrs)
    space.add_text(label, dxfattribs={**attrs, 'style': 'CADSymbols', 'height': height,
                                     'insert': text_insert(item)})


def explicit_arrowheads(dxf: Path) -> None:
    """ezdxf omits default group 71=1. LibreDWG reads the omitted value as no arrow."""
    data = dxf.read_bytes()
    converted = re.sub(
        rb'(^100(\r?\n)AcDbLeader\2  3\2Standard\2)(?= 7[23]\2)',
        rb'\g<1> 71\g<2>1\g<2>', data, flags=re.MULTILINE,
    )
    if data != converted:
        dxf.write_bytes(converted)


def leader_signature(leader: Leader) -> tuple:
    """Compare the native path and actual transformed arrow geometry, including block edits."""
    def point(values) -> tuple:
        return tuple(round(value, 9) for value in values)

    data = leader.dxf
    vertices = tuple(map(point, leader.vertices))
    if not data.has_arrowhead or data.path_type != 0 or len(vertices) != 3:
        raise ValueError('Invalid LEADER arrow or path')
    parts = list(leader.virtual_entities())
    if [part.dxftype() for part in parts] != ['LINE', 'LINE', 'SOLID']:
        raise ValueError('Unexpected LEADER geometry or arrowhead')
    triangle = tuple(sorted(point(vertex) for vertex in parts[-1].wcs_vertices()))
    return (vertices, triangle, data.annotation_type, point(data.normal_vector),
            circle_linetype(leader), round(leader.doc.header['$LTSCALE'], 6))
