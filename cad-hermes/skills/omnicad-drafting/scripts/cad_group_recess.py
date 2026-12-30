"""Verify the two material strips and machining faces of independent hole details."""

from ezdxf.layouts import Modelspace
from ezdxf.math import Vec2

from cad_countersink import check_cone_angle, countersink_depth
from cad_group_sections import EPS, check_axis, contains_cut, taper_ends


def recess_kind(group: dict) -> str | None:
    if 'counterbore' in group:
        return 'counterbore'
    if 'countersink' in group:
        return 'countersink'
    return None


def validate_recess(recipe: dict, group: dict, kind: str) -> None:
    recess = group[kind]
    if not isinstance(recess, dict) or recess.get('face') not in ('front', 'back'):
        raise ValueError(f'Invalid {kind} machining face')
    thickness = recipe.get('thickness')
    if type(thickness) not in (float, int) or not 0 < thickness <= 1e6:
        raise ValueError(f'Invalid {kind} thickness')
    if kind == 'countersink':
        countersink_depth({**group, 'thickness': thickness}, recess)
        return
    diameter, depth = recess.get('diameter'), recess.get('depth')
    if (type(diameter) not in (float, int) or not group['holeDiameter'] < diameter <= 1e6
            or type(depth) not in (float, int) or not 0 < depth < thickness):
        raise ValueError('Invalid counterbore diameter or depth')


def _check_strip(items: dict, prefix: str, points: list) -> None:
    for name, kind, layer in [('section', 'polyline', 'SECTION'), ('hatch', 'hatch', 'HATCH')]:
        key = prefix + name
        item = items.get(key, {})
        if (item.get('type') != kind or item.get('layer') != layer
                or (kind == 'polyline' and not item.get('closed'))
                or len(item.get('points', [])) != len(points)
                or not contains_cut(list(map(Vec2, item['points'])), points)):
            raise ValueError(f'Incorrect hole detail {key}')


def _detail_faces(space: Modelspace, items: dict, prefix: str, recipe: dict) -> tuple[float, float]:
    scale = recipe['outerDiameter'] / 200
    axis = items[prefix + 'detail-axis']
    if axis.get('type') != 'line':
        raise ValueError(f'Invalid {prefix}detail-axis')
    bottom = min(axis['start'][1], axis['end'][1]) + 5 * scale
    top = bottom + recipe['thickness']
    check_axis(space, axis, 0, bottom, top)
    if abs(max(axis['start'][1], axis['end'][1]) - top - 5 * scale) > EPS:
        raise ValueError(f'Wrong {prefix}detail-axis length')
    return bottom, top


def check_taper_detail(space: Modelspace, items: dict, recipe: dict, group: dict, index: int) -> dict:
    prefix = group['id'] + '-'
    scale = recipe['outerDiameter'] / 200
    bottom, top = _detail_faces(space, items, prefix, recipe)
    row = items[prefix + 'taper-pin-note']['insert'][1]
    if abs(top - (row - 58 * scale)) > EPS:
        raise ValueError(f'Wrong {prefix}taper pin detail placement')
    pin = group['taperPin']
    small, large = taper_ends(group['holeDiameter'], recipe['thickness'], pin)
    entry, opposite = (bottom, top) if pin['face'] == 'front' else (top, bottom)
    for side, sign in [('left', -1), ('right', 1)]:
        edge = sign * (large / 2 + 10 * scale)
        points = [(edge, entry), (sign * large / 2, entry), (sign * small / 2, opposite), (edge, opposite)]
        _check_strip(items, prefix + 'detail-' + side + '-', points)
    ends = {}
    for end, diameter, y in [('large', large, entry), ('small', small, opposite)]:
        nominal = pin['datum'] == end
        name = 'hole' if nominal else 'taper-other'
        field = 'holeDiameter' if nominal else 'taperPin.otherDiameter'
        key = prefix + name + '-dimension'
        item = items.get(key, {})
        source = f'flange.recipe.additionalGroups.{index}.{field}'
        base = (0, y + (16 if y == top else -16) * scale)
        if (item.get('type') != 'linear_dimension' or item.get('source') != source
                or Vec2(item['base']).distance(base) > EPS):
            raise ValueError(f'Wrong taper pin dimension or source {key}')
        ends[name] = diameter, ((-diameter / 2, y), (diameter / 2, y))
    return ends


def check_recess_detail(space: Modelspace, items: dict, native: dict, recipe: dict,
                        group: dict, kind: str) -> tuple[tuple, tuple]:
    prefix = group['id'] + '-'
    recess = group[kind]
    scale = recipe['outerDiameter'] / 200
    radius, bore = recess['diameter'] / 2, group['holeDiameter'] / 2
    bottom, top = _detail_faces(space, items, prefix, recipe)
    entry, opposite = (bottom, top) if recess['face'] == 'front' else (top, bottom)
    depth = recess.get('depth')
    if kind == 'countersink':
        depth = countersink_depth({**group, 'thickness': recipe['thickness']}, recess)
        key = prefix + 'countersink-angle-dimension'
        angle = items.get(key, {})
        if angle.get('type') != 'angular_dimension' or angle.get('layer') != 'DIMENSIONS' or key not in native:
            raise ValueError(f'Missing native {key}')
        check_cone_angle(native[key], angle, recess, 0, entry)
    shoulder = entry + depth if entry == bottom else entry - depth
    for side, sign in [('left', -1), ('right', 1)]:
        edge, lip, inside = sign * (radius + 10 * scale), sign * radius, sign * bore
        points = [(edge, entry), (lip, entry)]
        if kind == 'counterbore':
            points.append((lip, shoulder))
        points.extend([(inside, shoulder), (inside, opposite), (edge, opposite)])
        _check_strip(items, prefix + 'detail-' + side + '-', points)
    return ((-radius, entry), (radius, entry)), ((radius, entry), (radius, shoulder))
