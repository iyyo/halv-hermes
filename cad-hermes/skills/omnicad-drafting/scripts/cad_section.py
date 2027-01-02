"""Native section fills and readback checks for flange views."""

from collections.abc import Iterator
from decimal import Decimal
import math
import re
from math import isfinite, ulp

from ezdxf.entities import Circle, Dimension, Hatch, PolylinePath
from ezdxf.entities.dimstyleoverride import DimStyleOverride
from ezdxf.layouts import Modelspace
from ezdxf.lldxf.encoding import decode_dxf_unicode
from ezdxf.math import Vec2


def check_flange_bore(recipe: dict, entities: list) -> None:
    """Reject a stale bore or its dimension before emitting a blind flange."""
    bore = recipe.get('boreDiameter')
    if recipe.get('kind') == 'blind':
        if bore != 0 or any(item.get('id') in ('bore', 'bore-dimension') for item in entities):
            raise ValueError('Blind flange must have zero bore diameter and no bore entities')
    elif bore is not None and bore <= 0:
        raise ValueError('Only a blind flange can have zero bore diameter')


def configure_flange_dimension(dim: DimStyleOverride, recipe: dict, item: dict, scale: float) -> None:
    measured = dim.dimension.get_measurement()
    name = item['id']
    match = re.fullmatch(r'(g[1-9][0-9]{0,5})-(.+)', name)
    if match:
        group_id, name = match.groups()
        group = next((g for g in recipe.get('additionalGroups', []) if g['id'] == group_id), None)
        if group is None:
            raise ValueError(f'Unknown flange hole group {group_id}')
        recipe = group
    places = _flange_precision(item, measured, name)
    labels = {'hole-dimension': f"{recipe['holeCount']}×Ø<>",
              'pitch-dimension': 'PCD Ø<>',
              'thickness-dimension': '<>',
              'counterbore-depth-dimension': '<>',
              'blind-depth-dimension': '<>',
              'blind-tip-depth-dimension': '<>',
              'raised-face-height-dimension': '<>'}
    dim.update({'dimtxt': 4 * scale, 'dimasz': 3 * scale, 'dimexo': scale,
                'dimexe': 2 * scale, 'dimgap': scale, 'dimtad': 1, 'dimdsep': ord('.'),
                'dimdec': places, 'dimzin': 8, 'dimpost': labels.get(name, 'Ø<>')})
    if name in ('hole-dimension', 'taper-other-dimension'):
        # Include the count and diameter prefix when checking the space between extension lines.
        label = dim['dimpost'].replace('<>', f'{measured:.{places}f}'.rstrip('0').rstrip('.'))
        if len(label) * dim['dimtxt'] + 2 * dim['dimgap'] >= measured:
            x = (item['start'][0] + item['end'][0]) / 2
            y = item['base'][1]
            clearance = dim['dimexe'] + dim['dimgap'] + dim['dimtxt'] / 2
            dim.set_location((x, y + math.copysign(clearance, y - item['start'][1])))
        return
    if name not in ('raised-face-height-dimension', 'counterbore-depth-dimension',
                          'blind-depth-dimension', 'blind-tip-depth-dimension'):
        return
    # ezdxf places the arrows in the positive direction of the 90° dimension line.
    data = dim.dimension.dxf
    if data.defpoint2.y > data.defpoint3.y:
        data.defpoint2, data.defpoint3 = data.defpoint3, data.defpoint2
    # Keep short steps readable beyond the machining face, clear of both extension lines.
    width = len(f'{measured:.{places}f}'.rstrip('0').rstrip('.')) * dim['dimtxt']
    if width > measured:
        raised = item['id'] == 'raised-face-height-dimension'
        surface = item['end'][1] if raised else item['start'][1]
        direction = -1 if surface == data.defpoint2.y else 1
        offset = dim['dimexe'] + dim['dimgap'] + dim['dimtxt'] / 2
        x = item['base'][0] + (-offset if raised else offset)
        dim.set_location((x, surface + direction * (width / 2 + dim['dimgap'])))


def _flange_precision(item: dict, measured: float, name: str) -> int:
    """Keep six editable places, extending to AutoCAD's eight-place limit as needed."""
    # Subtracting translated endpoints can lose a few bits at the coordinate scale.
    tolerance = 8 * max(ulp(value) for value in (*item['start'], *item['end'], measured))
    expected = item.get('expected', measured)
    if abs(expected - measured) > tolerance:
        raise ValueError(f'Dimension mismatch: expected {expected} mm, measured {measured} mm')
    for places in (6, 7, 8):
        rounded = round(measured, places)
        if rounded > 0 and abs(measured - rounded) <= tolerance:
            return places
    # A taper ratio can yield a repeating diameter. DIMDEC limits only the displayed derived end.
    if name == 'taper-other-dimension' and round(measured, 8) > 0:
        return 8
    raise ValueError(f"{item['id']} requires more than 8 decimal places: {expected} mm")


def _intersects(a: Vec2, b: Vec2, c: Vec2, d: Vec2) -> bool:
    for axis in (0, 1):
        if (max(a[axis], b[axis]) < min(c[axis], d[axis])
                or max(c[axis], d[axis]) < min(a[axis], b[axis])):
            return False
    ab, cd = b - a, d - c
    return (ab.det(c - a) * ab.det(d - a) <= 0
            and cd.det(a - c) * cd.det(b - c) <= 0)


def _boundary(points: list) -> list[Vec2]:
    """Match the manifest's single simple polygon with an implicit closing edge."""
    if not isinstance(points, list) or not 3 <= len(points) <= 128:
        raise ValueError('HATCH requires 3 to 128 vertices')
    for point in points:
        if (not isinstance(point, (list, tuple)) or len(point) != 2
                or any(type(value) not in (int, float) or abs(value) > 1e6 or not isfinite(value)
                       for value in point)):
            raise ValueError('Invalid HATCH vertex')
    vertices = [Vec2(point) for point in points]
    count = len(vertices)
    for i, a in enumerate(vertices):
        b, c = vertices[(i + 1) % count], vertices[(i + 2) % count]
        if (b - a).det(c - b) == 0 and (b - a).dot(c - b) <= 0:
            raise ValueError('Overlapping or empty HATCH edge')
        for j in range(i + 2, count):
            if i == 0 and j == count - 1:
                continue
            if _intersects(a, b, vertices[j], vertices[(j + 1) % count]):
                raise ValueError('Self-intersecting HATCH boundary')
    return vertices


def draw_hatch(space: Modelspace, points: list, attrs: dict, scale: float) -> None:
    vertices = _boundary(points)
    hatch = space.add_hatch(dxfattribs=attrs)
    # ANSI31 already defines a 45-degree line family. The DXF angle is an extra rotation.
    hatch.set_pattern_fill('ANSI31', color=256, angle=0, scale=scale, style=0)
    hatch.paths.add_polyline_path(vertices, is_closed=True)


def _point(values, places: int = 6) -> tuple[float, ...]:
    return tuple(round(float(value), places) for value in values)


def hatch_signature(entity: Hatch) -> tuple:
    data = entity.dxf
    if (data.solid_fill or entity.gradient is not None or not entity.pattern
            or len(entity.paths) != 1 or not isinstance(entity.paths[0], PolylinePath)):
        raise ValueError('Expected one patterned HATCH polygon per material region')
    path = entity.paths[0]
    if not path.is_closed or len(path.vertices) < 3 or path.has_bulge():
        raise ValueError('Expected a closed straight-sided HATCH boundary')
    # Dividing an eight-place diameter by two can require a ninth place at the edge.
    vertices = tuple(_point(vertex, 9) for vertex in path.vertices)
    lines = tuple((round(line.angle % 360, 6), _point(line.base_point), _point(line.offset),
                   _point(line.dash_length_items)) for line in entity.pattern.lines)
    return (data.pattern_name.upper(), data.pattern_type, data.hatch_style, data.associative,
            round(data.pattern_angle % 360, 6), round(data.pattern_scale, 6), data.pattern_double,
            _point(data.elevation), _point(data.extrusion), path.path_type_flags, vertices, lines)


def circle_linetype(entity: Circle) -> tuple:
    """Check the layer and its actual dash pattern as well as entity overrides."""
    doc = entity.doc
    if entity.dxf.layer not in doc.layers:
        raise ValueError(f'Missing CIRCLE layer: {entity.dxf.layer}')
    layer = doc.layers.get(entity.dxf.layer)
    name = layer.dxf.linetype
    if name not in doc.linetypes:
        raise ValueError(f'Missing CIRCLE linetype: {name}')
    pattern = doc.linetypes.get(name).pattern_tags.tags
    segments = _point(tag.value for tag in pattern if tag.code in (40, 49))
    return (entity.dxf.linetype.upper(), round(entity.dxf.ltscale, 6), name.upper(), segments)


def dimension_label(entity: Dimension) -> tuple:
    """Compare both editable dimension formatting and the displayed block text."""
    block = entity.get_geometry_block()
    labels = tuple(decode_dxf_unicode(text.plain_text()) for text in block or ()
                   if text.dxftype() in ('TEXT', 'MTEXT'))
    style = entity.override()
    post = style.get('dimpost') or '<>'
    precision = (style.get('dimdec', 2), style.get('dimdsep', 44),
                 style.get('dimzin', 8), style.get('dimrnd', 0))
    return decode_dxf_unicode(entity.dxf.text or '<>'), decode_dxf_unicode(post), labels, precision


def js_number(value: float) -> str:
    """Use JS fixed notation down to 1e-6 and an unpadded exponent below it."""
    number = Decimal(str(value))
    if value < 1e-6:
        return str(number).lower()
    return format(number.normalize(), 'f')


def material_boundaries(space: Modelspace, layer: str) -> Iterator[list[Vec2]]:
    if layer == 'SECTION':
        for outline in space.query('LWPOLYLINE[layer=="SECTION"]'):
            if not outline.closed or outline.has_arc:
                raise ValueError('Invalid flange SECTION outline')
            yield [Vec2(point) for point in outline.get_points('xy')]
    else:
        for hatch in space.query('HATCH[layer=="HATCH"]'):
            hatch_signature(hatch)
            yield [Vec2(x, y) for x, y, _ in hatch.paths[0].vertices]


def check_hole_pattern(space: Modelspace, recipe: dict, layer: str, diameter: float,
                       pitch: float, pattern: str | None = None) -> None:
    """Check the actual circles independently of array order, including hidden features."""
    count = recipe['holeCount']
    degrees = recipe.get('startAngleDegrees')
    if type(degrees) not in (float, int) or not -360 <= degrees <= 360:
        raise ValueError('Invalid hole group orientation')
    start = math.radians(math.fmod(degrees, 360))
    step = math.tau / count
    circles = space.query(f'CIRCLE[layer=="{layer}"]')
    if len(circles) != count:
        raise ValueError(f'Unexpected {layer} circle count')
    # Positions are independent of entity order and hole numbering direction.
    seen = set()
    for circle in circles:
        center = circle.dxf.center
        index = round((math.atan2(center.y, center.x) - start) / step) % count
        target = Vec2.from_angle(start + index * step, pitch)
        if (index in seen or Vec2(center).distance(target) > 1e-9 or center.z != 0
                or abs(2 * circle.dxf.radius - diameter) > 1e-9):
            raise ValueError(f'Wrong {layer} axis or diameter at hole {index}')
        seen.add(index)
        if pattern:
            override, _, name, _ = circle_linetype(circle)
            if name != pattern or override not in ('BYLAYER', pattern):
                raise ValueError(f'Expected {pattern} {layer} circles')
