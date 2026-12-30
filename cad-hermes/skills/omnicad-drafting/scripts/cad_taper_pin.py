"""Check taper-pin projections, editable diameters and A-A material in DXF and restored DWG."""

import math
import sys

from ezdxf.document import Drawing
from ezdxf.entities import Dimension
from ezdxf.layouts import Modelspace
from ezdxf.math import Vec2

from cad_readback import dimension_readings
from cad_group_sections import extra_material_loss, main_boundaries, taper_ends
from cad_section import check_hole_pattern, dimension_label, js_number


_EPSILON = 1e-9


def taper_diameters(recipe: dict, pin: dict) -> tuple[float, float]:
    if not isinstance(pin, dict) or pin.get('face') not in ('front', 'back'):
        raise ValueError('Missing taper pin large end face')
    if pin.get('datum') not in ('small', 'large'):
        raise ValueError('Missing taper pin diameter datum')
    if any(recipe.get(key) is not None for key in ('blindHole', 'counterbore', 'countersink')):
        raise ValueError('Conflicting taper pin hole operations')
    spec = pin.get('specification')
    if (not isinstance(spec, str) or not spec.strip() or len(spec.encode('utf-16-le')) > 80
            or '\r' in spec or '\n' in spec):
        raise ValueError('Expected a single-line taper pin specification of 1 to 40 characters')
    if 'original' in pin and not isinstance(pin['original'], str):
        raise ValueError('Invalid taper pin original notation')
    count = recipe.get('holeCount')
    if type(count) is not int or not 1 <= count <= 1994:
        raise ValueError('Invalid taper pin hole count')
    for key in ('holeDiameter', 'pitchDiameter', 'thickness', 'outerDiameter'):
        value = recipe.get(key)
        if type(value) not in (int, float) or not 0 < value <= 1e6:
            raise ValueError(f'Invalid taper pin {key}')
    return taper_ends(recipe['holeDiameter'], recipe['thickness'], pin)


def check_taper_spacing(recipe: dict, groups: list[dict]) -> None:
    """Compare the large-end envelope with the plate and all neighbouring hole patterns."""
    rings = []
    for group in [recipe, *groups]:
        pitch, count = group['pitchDiameter'], group['holeCount']
        pin = 'taperPin' in group
        if pin:
            plate = {**group, 'thickness': recipe.get('thickness'), 'outerDiameter': recipe.get('outerDiameter')}
            _, diameter = taper_diameters(plate, group['taperPin'])
            if (pitch + diameter >= recipe['outerDiameter'] or pitch - diameter <= recipe['boreDiameter']
                    or count > 1 and pitch * math.sin(math.pi / count) <= diameter):
                raise ValueError('Insufficient taper pin clearance')
        else:
            recess = group.get('counterbore') or group.get('countersink')
            diameter = recess['diameter'] if recess else group['holeDiameter']
        for other, width in rings:
            if not pin and 'taperPin' not in other:
                continue
            distance = abs(pitch - other['pitchDiameter'])
            tolerance = 16 * sys.float_info.epsilon * max(pitch, other['pitchDiameter'])
            limit = diameter + width + tolerance
            if distance > limit:
                continue
            # All relative angles are spaced by one turn divided by the LCM of the two counts.
            period = 360 / math.lcm(count, other['holeCount'])
            phase = math.remainder(group['startAngleDegrees'] - other['startAngleDegrees'], period)
            chord = 2 * math.sqrt(pitch * other['pitchDiameter']) * math.sin(math.radians(phase) / 2)
            if math.hypot(distance, chord) <= limit:
                raise ValueError('Overlapping taper pin and flange hole envelopes')
        rings.append((group, diameter))


def taper_note(recipe: dict, pin: dict) -> str:
    face = '正面' if pin['face'] == 'front' else '背面'
    datum = '小端' if pin['datum'] == 'small' else '大端'
    return (f"{recipe['holeCount']}×锥销孔 {face}大端 {datum}基准 Ø{js_number(recipe['holeDiameter'])} "
            f"锥度1:{js_number(pin['ratio'])} 规格{pin['specification']}")


def _check_note(space: Modelspace, items: list[dict], recipe: dict, pin: dict) -> None:
    expected = taper_note(recipe, pin)
    notes = [item for item in items if item.get('id') == 'taper-pin-note']
    additional = {item['text'].replace('⌀', 'Ø') for item in items if item.get('id', '').endswith('-taper-pin-note')}
    actual = [text.dxf for text in space.query('TEXT')
              if '×锥销孔' in text.dxf.text and text.dxf.text not in additional]
    if (len(notes) != 1 or notes[0]['type'] != 'text' or notes[0]['text'] != expected
            or len(actual) != 1 or actual[0].layer != 'NOTES' or actual[0].text != expected.replace('⌀', 'Ø')
            or Vec2(actual[0].insert).distance(notes[0]['insert']) > _EPSILON):
        raise ValueError('Incorrect taper-pin-note or specification')


def _circles(space: Modelspace, items: list[dict], recipe: dict, small: float, large: float) -> None:
    pitch = recipe['pitchDiameter'] / 2
    pattern = 'DASHED' if recipe['taperPin']['face'] == 'back' else 'CONTINUOUS'
    check_hole_pattern(space, recipe, 'HOLES', small, pitch, 'CONTINUOUS')
    check_hole_pattern(space, recipe, 'TAPER_PIN', large, pitch, pattern)
    if space.query('CIRCLE[layer=="COUNTERBORE" | layer=="COUNTERSINK"]'):
        raise ValueError('Unexpected recess on a taper pin')
    count = recipe['holeCount']
    circles = [item for item in items if item.get('layer') in ('HOLES', 'TAPER_PIN') and item['type'] == 'circle']
    indexed = {item.get('id'): item for item in circles}
    if len(circles) != 2 * count or len(indexed) != len(circles):
        raise ValueError('Invalid taper pin circle IDs')
    start = math.radians(math.fmod(recipe['startAngleDegrees'], 360))
    step = (-math.tau if recipe['direction'] == 'clockwise' else math.tau) / count
    for index in range(count):
        divisor = math.gcd(index, count)
        key = f'hole-{index // divisor}-of-{count // divisor}'
        hole = indexed.get(key)
        mouth = indexed.get('taper-pin-' + key)
        axis = Vec2.from_angle(start + index * step, pitch)
        if (not hole or not mouth or hole['layer'] != 'HOLES' or mouth['layer'] != 'TAPER_PIN'
                or hole['center'] != mouth['center'] or axis.distance(hole['center']) > _EPSILON):
            raise ValueError(f'Wrong taper pin circle pair at {key}')


def _dimensions(drawing: Drawing, items: list[dict], recipe: dict,
                small: float, large: float) -> tuple[float, float]:
    dimensions = [item for item in items if item['type'] in ('linear_dimension', 'angular_dimension')]
    readings = {row['dimensionId']: row for row in dimension_readings(dimensions, drawing)}

    def native(name: str, expected: float) -> Dimension:
        row = readings.get(name)
        if not row or abs(row['value'] - expected) > _EPSILON:
            raise ValueError(f'Missing or incorrect native {name}')
        dim = drawing.entitydb[row['handle']]
        cached = dim.dxf.get('actual_measurement')
        if cached not in (None, -1) and (not math.isfinite(cached) or abs(cached - expected) > _EPSILON):
            raise ValueError(f'Incorrect cached measurement for {name}')
        return dim

    thickness = native('thickness-dimension', recipe['thickness']).dxf
    front, back = sorted((thickness.defpoint2.y, thickness.defpoint3.y))
    if abs(back - front - recipe['thickness']) > _EPSILON:
        raise ValueError('Invalid taper pin base thickness')
    pin = recipe['taperPin']
    large_y, small_y = (front, back) if pin['face'] == 'front' else (back, front)
    pitch = recipe['pitchDiameter'] / 2
    for end, diameter, y in (('large', large, large_y), ('small', small, small_y)):
        nominal = pin['datum'] == end
        name = 'hole-dimension' if nominal else 'taper-other-dimension'
        dim = native(name, diameter)
        points = sorted((dim.dxf.defpoint2, dim.dxf.defpoint3), key=lambda point: point.x)
        for point, sign in zip(points, (-1, 1)):
            if Vec2(point).distance((pitch + sign * diameter / 2, y)) > _EPSILON:
                raise ValueError(f'Wrong taper pin end or diameter endpoints for {name}')
        text, post, labels, precision = dimension_label(dim)
        prefix = f"{recipe['holeCount']}×Ø" if nominal else 'Ø'
        if not 6 <= precision[0] <= 8 or round(diameter, precision[0]) != round(diameter, 8):
            raise ValueError(f'Insufficient taper pin diameter precision for {name}')
        label = prefix + f"{dim.get_measurement():.{precision[0]}f}".rstrip('0').rstrip('.')
        if (text, post, labels) != ('<>', prefix + '<>', (label,)):
            raise ValueError(f'Expected editable taper pin diameter for {name}')
    return large_y, small_y


def _material(space: Modelspace, recipe: dict, items: list, small: float, large: float,
              large_y: float, small_y: float) -> None:
    pitch = recipe['pitchDiameter'] / 2
    axes = [pitch] if recipe['holeCount'] % 2 else [pitch, -pitch]
    bore = recipe['boreDiameter']
    expected = (recipe['outerDiameter'] - bore - len(axes) * (large + small) / 2) * recipe['thickness']
    raised = recipe.get('raisedFace')
    if raised:
        expected += (raised['diameter'] - bore) * raised['height']
    gaps, loss = extra_material_loss(recipe)
    expected -= loss
    extra_pins = any(group.get('taperPin') for group in recipe.get('additionalGroups', []))
    for layer in ('SECTION', 'HATCH'):
        loops = main_boundaries(space, layer, items)
        if len(loops) != len(axes) + gaps + (2 if bore else 1):
            raise ValueError(f'Unexpected taper pin material regions in {layer}')
        pending = [(axis + sign * large / 2, axis + sign * small / 2) for axis in axes for sign in (-1, 1)]
        area = 0.0
        for loop in loops:
            origin = loop[0]
            area += abs(sum((a - origin).det(b - origin) for a, b in zip(loop, loop[1:]))) / 2
            # A full-thickness wall is one sloped edge, including the closing edge of a polygon.
            for a, b in zip(loop, loop[1:] + loop[:1]):
                if a.x == b.x or a.y == b.y:
                    continue
                if recipe.get('additionalGroups') and all(min(large_y, small_y) < p.y < max(large_y, small_y)
                                                          for p in (a, b)):
                    continue  # Independent drill tips lie strictly inside the plate.
                if abs(a.y - large_y) > abs(b.y - large_y):
                    a, b = b, a
                if (recipe.get('additionalGroups')
                        and (abs(a.y - large_y) > _EPSILON or abs(b.y - small_y) > _EPSILON)):
                    continue
                wall = next((pair for pair in pending if a.distance((pair[0], large_y)) <= _EPSILON
                             and b.distance((pair[1], small_y)) <= _EPSILON), None)
                if wall is None and extra_pins:
                    continue  # check_section verifies the additional full-thickness walls.
                if wall is None:
                    raise ValueError(f'Incorrect taper pin wall in {layer}')
                pending.remove(wall)
        if pending or not math.isclose(area, expected, rel_tol=_EPSILON, abs_tol=_EPSILON):
            raise ValueError(f'Missing taper pin wall or incorrect material area in {layer}')


def check_taper_pins(request: dict, drawing: Drawing) -> None:
    """Check each end independently before writing the DXF and after DWG conversion."""
    if 'flange' not in request:
        return
    recipe = request['flange']['recipe']
    items = request['entities']
    space = drawing.modelspace()
    if 'taperPin' not in recipe:
        if (any(item.get('id', '').startswith('taper-') or item.get('layer') == 'TAPER_PIN' for item in items)
                or space.query('CIRCLE[layer=="TAPER_PIN"]')):
            raise ValueError('Stale taper pin entities')
        return
    pin = recipe['taperPin']
    small, large = taper_diameters(recipe, pin)
    _check_note(space, items, recipe, pin)
    _circles(space, items, recipe, small, large)
    _material(space, recipe, items, small, large, *_dimensions(drawing, items, recipe, small, large))
