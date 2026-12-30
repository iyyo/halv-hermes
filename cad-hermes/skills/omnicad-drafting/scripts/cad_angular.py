"""Native three-point angular dimensions, measured in degrees except for DXF 42."""

import math
import re

from ezdxf.entities import Dimension
from ezdxf.layouts import Modelspace
from ezdxf.lldxf.const import DIM_ANGULAR_3P
from ezdxf.math import Vec2

from cad_section import circle_linetype, dimension_label


_EPSILON = 1e-9


def _number(value: object) -> bool:
    return type(value) in (int, float) and -1e6 <= value <= 1e6


def _point(item: dict, key: str) -> Vec2:
    point = item.get(key)
    if not isinstance(point, (list, tuple)) or len(point) != 2 or not all(map(_number, point)):
        raise ValueError(f'Invalid angular dimension {key}')
    return Vec2(point)


def _precision(degrees: float) -> int:
    """Follow flange precision through eight places, allowing floating-point noise."""
    for places in (6, 7, 8):
        rounded = round(degrees, places)
        if 0 < rounded < 180 and abs(rounded - degrees) <= 8 * math.ulp(degrees):
            return places
    raise ValueError(f'Angular dimension requires more than 8 decimal places: {degrees}°')


def in_sector(center: Vec2, start: Vec2, end: Vec2, base: Vec2) -> bool:
    first, last, arc = start - center, end - center, base - center
    return first.det(last) > 0 and first.det(arc) > 0 and arc.det(last) > 0


def draw_angular(space: Modelspace, item: dict, attrs: dict) -> None:
    """Render a counterclockwise opening smaller than a half-turn with automatic text."""
    center = _point(item, 'center')
    start, end, base = (_point(item, key) for key in ('start', 'end', 'base'))
    if not in_sector(center, start, end, base):
        raise ValueError('Expected angular dimension base inside the counterclockwise opening')
    expected, height = item.get('expected'), item.get('height')
    if not _number(height) or height <= 0:
        raise ValueError('Invalid angular dimension height')
    if not _number(expected) or not 0 < expected < 180:
        raise ValueError('Invalid angular dimension expected angle')
    scale = height / 4
    dimension = space.add_angular_dim_3p(
        base=base, center=center, p1=start, p2=end, dimstyle='Standard', dxfattribs=attrs,
        override={'dimtxt': height, 'dimasz': 3 * scale, 'dimexo': scale, 'dimexe': 2 * scale,
                  'dimgap': 2 * scale, 'dimtad': 1, 'dimdsep': ord('.'), 'dimaunit': 0,
                  'dimadec': _precision(expected), 'dimazin': 2},
    )
    measured = dimension.dimension.get_measurement()
    if not 0 < measured < 180 or abs(measured - expected) > _EPSILON:
        raise ValueError(f'Angular dimension mismatch: expected {expected}°, measured {measured}°')
    dimension.render()
    dimension.dimension.dxf.actual_measurement = math.radians(measured)
    check_angular(dimension.dimension, item)


def check_angular(dim: Dimension, item: dict) -> None:
    """Check the native cache and editable decimal-degree text against the drawing request."""
    data = dim.dxf
    expected = item['expected']
    cached = data.get('actual_measurement')
    if (dim.dimtype != DIM_ANGULAR_3P or cached is None
            or not math.isclose(math.degrees(cached), expected, rel_tol=0, abs_tol=_EPSILON)):
        raise ValueError('Invalid three-point angular dimension measurement (DXF 42)')
    style = dim.override()
    places = _precision(expected)
    label = f'{expected:.{places}f}'.rstrip('0').rstrip('.') + '°'
    if (dimension_label(dim)[:3] != ('<>', '<>', (label,))
            or style.get('dimaunit') != 0 or style.get('dimadec') != places
            or style.get('dimazin') != 2 or style.get('dimdsep') != ord('.')
            or not math.isclose(style.get('dimtxt'), item['height'], rel_tol=0, abs_tol=_EPSILON)):
        raise ValueError(f'Expected editable angular dimension text {label}')


def libredwg_input(data: bytes) -> bytes:
    """LibreDWG rejects ezdxf's unused two-line arc point on three-point dimensions."""
    return re.sub(
        rb'(^AcDb3PointAngularDimension\r?\n(?: *[123][345]\r?\n[-+0-9.eE]+\r?\n){9})'
        rb' *16\r?\n0\.0\r?\n *26\r?\n0\.0\r?\n *36\r?\n0\.0\r?\n',
        rb'\1', data, flags=re.MULTILINE,
    )


def dimension_signature(dim: Dimension) -> tuple:
    """Preserve linear signatures and compare all four definition points for angles."""
    data = dim.dxf
    style = dim.override()
    angular = dim.dimtype == DIM_ANGULAR_3P
    places = 10 if angular else max(6, style.get('dimdec', 2))
    digits = 9 if angular else 6

    def point(values) -> tuple:
        return tuple(round(value, digits) for value in values)

    # Older linear DXF files omit group 42 and AutoCAD serializes that state as -1.
    cached = data.actual_measurement
    placement = point(data.defpoint)
    if angular:
        # AutoCAD may move group 10 along the same dimension arc when regenerating text.
        center, start, end, base = map(Vec2, (data.defpoint4, data.defpoint2, data.defpoint3, data.defpoint))
        if not in_sector(center, start, end, base):
            raise ValueError('Invalid angular DIMENSION arc')
        placement = (round(center.distance(base), digits), round(data.defpoint.z, digits))
    geometry = (dim.dimtype, placement, point(data.defpoint2), point(data.defpoint3),
                round(data.angle % 360, 6), round(dim.get_measurement(), places),
                round(data.text_rotation % 360, 6), None if cached in (None, -1) else round(cached, places),
                dimension_label(dim))
    if angular:
        geometry += (point(data.defpoint4), style.get('dimaunit'), style.get('dimadec'), style.get('dimazin'),
                     round(style.get('dimtxt'), 9), round(style.get('dimgap'), 9), style.get('dimtad'),
                     circle_linetype(dim), round(dim.doc.header['$LTSCALE'], 6))
    if data.dimtype & dim.USER_LOCATION_OVERRIDE:
        geometry += (point(data.text_midpoint),)
    return geometry
