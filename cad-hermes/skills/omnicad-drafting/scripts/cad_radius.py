"""Editable radial dimensions bound to a manifest circle or arc."""

import math
import re

from ezdxf.entities import Dimension
from ezdxf.layouts import Modelspace
from ezdxf.lldxf.const import DIM_RADIUS
from ezdxf.math import Vec2

from cad_section import circle_linetype, dimension_label


_EPSILON = 1e-9
_SLOT = re.compile(r'stem-detail-([1-9][0-9]*)-slot-radius-dimension')


def _number(value: object) -> bool:
    return type(value) in (int, float) and -1e6 <= value <= 1e6


def _point(item: dict, key: str) -> Vec2:
    point = item.get(key)
    if not isinstance(point, (list, tuple)) or len(point) != 2 or not all(map(_number, point)):
        raise ValueError(f'Invalid radius dimension {key}')
    return Vec2(point)


def _check_arc(target: dict, ray: Vec2) -> None:
    start, end = target.get('start_angle'), target.get('end_angle')
    if not _number(start) or not _number(end):
        raise ValueError('Invalid radius dimension arc angles')
    sweep = (end - start) % 360
    offset = (ray.angle_deg - start) % 360
    if sweep <= 0 or sweep + _EPSILON < offset < 360 - _EPSILON:
        raise ValueError('Radius dimension point is outside the target arc')


def _check_slot(item: dict, target: dict, segments: list[dict]) -> None:
    match = _SLOT.fullmatch(item['id'])
    if not match or int(match[1]) > len(segments):
        raise ValueError('Invalid stem slot radius dimension ID')
    slot = segments[int(match[1]) - 1].get('slot')
    width = slot.get('width') if isinstance(slot, dict) else None
    if (not _number(width) or width <= 0 or abs(width / 2 - item['expected']) > _EPSILON
            or item.get('reference') is not True or target['type'] != 'arc'
            or target['id'] != f'stem-detail-{match[1]}-slot-right-arc-plan'
            or abs(math.remainder(target['start_angle'] - 270, 360)) > _EPSILON
            or abs(math.remainder(target['end_angle'] - 90, 360)) > _EPSILON):
        raise ValueError('Expected reference radius of the right stem slot arc from slot.width / 2')


def validate_targets(request: dict) -> None:
    """Resolve IDs independently of entity order and reject ambiguous targets."""
    items = request['entities']
    dimensions = [item for item in items if item['type'] == 'radius_dimension']
    if not dimensions:
        return
    unique = {}
    for entity in items:
        name = entity.get('id')
        if isinstance(name, str) and name.strip() and len(name) <= 128:
            unique[name] = None if name in unique else entity
    for item in dimensions:
        name, target_id = item.get('id'), item.get('targetId')
        if not isinstance(name, str) or unique.get(name) is not item or item.get('layer') != 'DIMENSIONS':
            raise ValueError('Expected unique radius dimension ID on DIMENSIONS')
        target = unique.get(target_id) if isinstance(target_id, str) else None
        if not target or target['type'] not in ('arc', 'circle'):
            raise ValueError('Expected one circle or arc for radius dimension targetId')
        height, expected, radius = item.get('height'), item.get('expected'), target.get('radius')
        if not _number(height) or height <= 0 or not isinstance(item.get('reference', False), bool):
            raise ValueError('Invalid radius dimension height or reference')
        if (not _number(expected) or expected <= 0 or not _number(radius) or radius <= 0
                or abs(radius - expected) > _EPSILON):
            raise ValueError('Radius dimension must match the target radius')
        center = _point(item, 'center')
        ray = _point(item, 'point') - center
        leader = _point(item, 'base') - center
        if (center.distance(_point(target, 'center')) > _EPSILON
                or abs(ray.magnitude - expected) > _EPSILON or ray.magnitude == 0):
            raise ValueError('Radius dimension must start at the center and touch the target')
        if (leader.dot(ray) <= (ray.magnitude + _EPSILON) * ray.magnitude
                or abs(leader.det(ray)) > _EPSILON * ray.magnitude):
            raise ValueError('Radius dimension base must be outside on the same ray')
        if target['type'] == 'arc':
            _check_arc(target, ray)
        if 'stem' in request:
            _check_slot(item, target, request['stem']['recipe']['segments'])


def draw_radius(space: Modelspace, item: dict, *, stem: bool) -> None:
    """Place the native text midpoint at base. The radius renderer supplies the R."""
    height, expected = item['height'], item['expected']
    places = 4 if stem else 8
    rounded = round(expected, places)
    if rounded <= 0 or expected != rounded:
        raise ValueError(f'Radius dimension requires more than {places} decimal places')
    text = '(<>)' if item.get('reference') else '<>'
    dimension = space.add_radius_dim(
        center=item['center'], radius=expected, location=item['base'], text=text,
        dimstyle='Standard', dxfattribs={'layer': item['layer']},
        override={'dimtxt': height, 'dimasz': height * 0.8, 'dimgap': height * 0.32,
                  'dimtmove': 1, 'dimtad': 0, 'dimtoh': 0, 'dimcen': 0,
                  'dimdsep': ord('.'), 'dimdec': places, 'dimzin': 8},
    )
    dimension.render()
    dim = dimension.dimension
    measured = dim.get_measurement()
    if (abs(measured - expected) > _EPSILON or Vec2(dim.dxf.defpoint4).distance(item['point']) > _EPSILON
            or Vec2(dim.dxf.text_midpoint).distance(item['base']) > _EPSILON):
        raise ValueError('Radius dimension geometry changed during rendering')
    dim.dxf.actual_measurement = measured
    label = 'R' + f'{expected:.{places}f}'.rstrip('0').rstrip('.')
    if dimension_label(dim)[:3] != (text, '<>', (text.replace('<>', label),)):
        raise ValueError(f'Expected editable radius dimension text for {item["id"]}')


def dimension_signature(dim: Dimension) -> tuple:
    """Compare the center, arrow, text location, millimetre cache and rendered text."""
    data = dim.dxf
    style = dim.override()
    points = (data.get('defpoint'), data.get('defpoint4'), data.get('text_midpoint'))
    if any(point is None or not all(map(math.isfinite, point)) for point in points):
        raise ValueError('Invalid radius DIMENSION definition points')
    measured, cached = dim.get_measurement(), data.get('actual_measurement')
    if measured <= 0 or cached is None or not math.isclose(cached, measured, rel_tol=0, abs_tol=_EPSILON):
        raise ValueError('Invalid radius DIMENSION measurement (DXF 42)')
    geometry = tuple(tuple(round(value, 9) for value in point) for point in points)
    return (DIM_RADIUS, geometry, round(measured, 9), round(cached, 9),
            bool(data.dimtype & dim.USER_LOCATION_OVERRIDE), round(data.text_rotation % 360, 6),
            round(style.get('dimtxt'), 9), style.get('dimtad'), style.get('dimtmove'),
            dimension_label(dim), circle_linetype(dim), round(dim.doc.header['$LTSCALE'], 6))
