"""Editable diameter callouts represented by native linear dimensions."""

import math

from ezdxf.entities import Dimension
from ezdxf.layouts import Modelspace
from ezdxf.math import Vec2

from cad_section import dimension_label


_EPSILON = 1e-9


def _point(item: dict, key: str) -> Vec2:
    point = item.get(key)
    if (not isinstance(point, (list, tuple)) or len(point) != 2
            or not all(type(value) in (int, float) and math.isfinite(value) for value in point)):
        raise ValueError(f"Invalid diameter dimension {key}")
    return Vec2(point)


def _validate_geometry(item: dict) -> None:
    center = _point(item, 'center')
    start = _point(item, 'start') - center
    end = _point(item, 'end') - center
    first, last = start.magnitude, end.magnitude
    expected = item.get('expected')
    if (expected is not None
            and (type(expected) not in (int, float) or not math.isfinite(expected) or expected <= 0)):
        raise ValueError(f"Invalid diameter dimension value for {item['id']}")
    if (first <= _EPSILON or last <= _EPSILON or abs(first - last) > _EPSILON
            or abs(start.dot(end) + first * last) > _EPSILON * first * last
            or (expected is not None and abs(first + last - expected) > _EPSILON)):
        raise ValueError(f"Invalid diameter dimension geometry for {item['id']}")


def validate_targets(request: dict) -> None:
    items = request['entities']
    dimensions = [item for item in items if item['type'] == 'diameter_dimension']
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
            raise ValueError('Expected unique diameter dimension ID on DIMENSIONS')
        target = unique.get(target_id) if isinstance(target_id, str) else None
        if not target or target['type'] not in ('arc', 'circle'):
            raise ValueError('Expected one circle or hole-group circle for diameter targetId')
        _validate_geometry(item)


def check_readback_item(item: dict) -> None:
    target = item.get('targetId')
    if (not isinstance(target, str) or not target.strip() or target == item['id']
            or item.get('layer') != 'DIMENSIONS'):
        raise ValueError(f"Invalid diameter DIMENSION target for {item['id']}")
    _validate_geometry(item)


def draw_diameter(space: Modelspace, item: dict) -> Dimension:
    dimension = space.add_linear_dim(base=item['base'], p1=item['start'], p2=item['end'],
                                     angle=item.get('angle', 0) % 360, dxfattribs={'layer': item['layer']},
                                     override={'dimtxsty': 'CADSymbols', 'dimpost': 'Ø<>'})
    dimension.render()
    measured = dimension.dimension.get_measurement()
    expected = item.get('expected')
    if expected is not None and not math.isclose(measured, expected, rel_tol=0, abs_tol=max(1, expected) * 1e-6):
        raise ValueError(f'Diameter dimension mismatch: expected {expected} mm, measured {measured} mm')
    if dimension_label(dimension.dimension)[:2] != ('<>', 'Ø<>'):
        raise ValueError(f"Expected editable diameter dimension text for {item['id']}")
    dimension.dimension.dxf.actual_measurement = measured
    return dimension.dimension
