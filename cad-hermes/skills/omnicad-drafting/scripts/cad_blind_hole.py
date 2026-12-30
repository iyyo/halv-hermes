"""Verify blind-hole walls, material and editable depths after each CAD conversion."""

from decimal import Decimal
from math import isfinite

from ezdxf.document import Drawing
from ezdxf.layouts import Modelspace
from ezdxf.math import Vec2

from cad_readback import dimension_readings
from cad_group_sections import contains_cut, extra_material_loss, main_boundaries
from cad_section import check_hole_pattern, dimension_label, js_number


_EPSILON = 1e-9


def validate_blind_hole(recipe: dict, hole: dict) -> None:
    if not isinstance(hole, dict) or hole.get('face') not in ('front', 'back'):
        raise ValueError('Missing blind hole machining face')
    if recipe.get('counterbore') is not None or recipe.get('countersink') is not None:
        raise ValueError('Unexpected recess on a blind hole')
    count = recipe.get('holeCount')
    if type(count) is not int or not 1 <= count <= 1994:
        raise ValueError('Invalid blind hole count')
    for key in ('holeDiameter', 'pitchDiameter', 'thickness'):
        value = recipe.get(key)
        if type(value) not in (int, float) or not 0 < value <= 1e6:
            raise ValueError(f'Invalid blind hole {key}')
    for key in ('depth', 'tipDepth'):
        value = hole.get(key)
        if (type(value) not in (int, float) or not isfinite(value) or value < 0
                or round(value, 3) != value):
            raise ValueError(f'Invalid blind hole {key}')
    total = Decimal(str(hole['depth'])) + Decimal(str(hole['tipDepth']))
    if not hole['depth'] or total >= Decimal(str(recipe['thickness'])):
        raise ValueError('Blind hole must leave positive base thickness')


def _check_note(space: Modelspace, items: list[dict], recipe: dict, hole: dict) -> None:
    side = '正面' if hole['face'] == 'front' else '背面'
    bottom = '另计钻尖深' + js_number(hole['tipDepth']) if hole['tipDepth'] else '平底'
    expected = (f"{recipe['holeCount']}×{side}盲孔 Ø{js_number(recipe['holeDiameter'])} "
                f"圆柱深{js_number(hole['depth'])} {bottom}")
    notes = [item for item in items if item.get('id') == 'blind-hole-note']
    texts = [entity.dxf for entity in space.query('TEXT') if '盲孔' in entity.dxf.text]
    if recipe.get('additionalGroups'):
        additional = {item['text'] for item in items if item.get('id', '').endswith('-blind-note')}
        texts = [text for text in texts if text.text not in additional]
    if (len(notes) != 1 or notes[0].get('text') != expected or len(texts) != 1
            or texts[0].text != expected or texts[0].layer != 'NOTES'
            or Vec2(texts[0].insert).distance(notes[0]['insert']) > _EPSILON):
        raise ValueError('Incorrect blind-hole-note or machining face')


def _dimensions(drawing: Drawing, items: list[dict], recipe: dict, hole: dict) -> tuple[float, float, float]:
    dimensions = [item for item in items if item['type'] in ('linear_dimension', 'angular_dimension')]
    rows = dimension_readings(dimensions, drawing)
    readings = {row['dimensionId']: row for row in rows}

    def native(name, value):
        row = readings.get(name + '-dimension')
        if not row or abs(row['value'] - value) > _EPSILON:
            raise ValueError(f'Incorrect native {name} measurement')
        return drawing.entitydb[row['handle']]

    def endpoints(name, value, start, end):
        dim = native(name, value)
        a, b = Vec2(dim.dxf.defpoint2), Vec2(dim.dxf.defpoint3)
        if a.distance(start) > a.distance(end):
            a, b = b, a
        if a.distance(start) > _EPSILON or b.distance(end) > _EPSILON:
            raise ValueError(f'Incorrect blind hole {name} extension origins')
        text, post, labels, precision = dimension_label(dim)
        prefix = f"{recipe['holeCount']}×Ø" if name == 'hole' else ''
        label = prefix + f'{value:.{precision[0]}f}'.rstrip('0').rstrip('.')
        if (text, post, labels) != ('<>', prefix + '<>', (label,)):
            raise ValueError(f'Expected editable blind hole {name} label')

    thickness = native('thickness', recipe['thickness']).dxf
    front, back = sorted((thickness.defpoint2.y, thickness.defpoint3.y))
    if abs(back - front - recipe['thickness']) > _EPSILON:
        raise ValueError('Invalid blind hole base planes')
    sign = 1 if hole['face'] == 'front' else -1
    face = front if sign == 1 else back
    shoulder = face + sign * hole['depth']
    tip = shoulder + sign * hole['tipDepth']
    axis = recipe['pitchDiameter'] / 2
    radius = recipe['holeDiameter'] / 2
    right = axis + radius
    endpoints('hole', recipe['holeDiameter'], (axis - radius, face), (right, face))
    endpoints('blind-depth', hole['depth'], (right, face), (right, shoulder))
    if hole['tipDepth']:
        endpoints('blind-tip-depth', hole['tipDepth'], (right, shoulder), (axis, tip))
    elif 'blind-tip-depth-dimension' in readings:
        raise ValueError('Flat blind hole has an unexpected tip dimension')
    return face, shoulder, tip


def _material(space: Modelspace, recipe: dict, items: list, face: float, shoulder: float, tip: float) -> None:
    pitch = recipe['pitchDiameter'] / 2
    radius = recipe['holeDiameter'] / 2
    axes = [pitch] if recipe['holeCount'] % 2 else [pitch, -pitch]
    paths = []
    for axis in axes:
        wall = [(axis - radius, face), (axis - radius, shoulder)]
        if tip != shoulder:
            wall.append((axis, tip))
        wall.extend([(axis + radius, shoulder), (axis + radius, face)])
        paths.append(wall)
    gaps, loss = extra_material_loss(recipe)
    for layer in ('SECTION', 'HATCH'):
        loops = main_boundaries(space, layer, items)
        if len(loops) != gaps + (2 if recipe['boreDiameter'] else 1):
            raise ValueError(f'Unexpected blind hole material regions in {layer}')
        for path in paths:
            if sum(contains_cut(loop, path) for loop in loops) != 1:
                raise ValueError(f'Missing or incorrect blind hole wall or bottom in {layer}')
        # Integrate the actual polygon areas to catch a second opening or an accidental through cut.
        area = 0.0
        for loop in loops:
            origin = loop[0]
            area += abs(sum((a - origin).det(b - origin) for a, b in zip(loop, loop[1:]))) / 2
        expected = (recipe['outerDiameter'] - recipe['boreDiameter']) * recipe['thickness'] - loss
        raised = recipe.get('raisedFace')
        if raised:
            expected += (raised['diameter'] - recipe['boreDiameter']) * raised['height']
        expected -= len(axes) * radius * (2 * abs(shoulder - face) + abs(tip - shoulder))
        if abs(area - expected) > _EPSILON * max(1, expected):
            raise ValueError(f'Wrong remaining blind hole material in {layer}')


def check_blind_holes(request: dict, drawing: Drawing) -> None:
    """Check native objects independently of manifest values before publishing files."""
    if 'flange' not in request:
        return
    recipe = request['flange']['recipe']
    items = request['entities']
    if 'blindHole' not in recipe:
        if any(item.get('id', '').startswith('blind-') for item in items):
            raise ValueError('Stale blind hole entities')
        return
    hole = recipe['blindHole']
    validate_blind_hole(recipe, hole)
    space = drawing.modelspace()
    pattern = 'DASHED' if hole['face'] == 'back' else 'CONTINUOUS'
    check_hole_pattern(space, recipe, 'HOLES', recipe['holeDiameter'], recipe['pitchDiameter'] / 2, pattern)
    _check_note(space, items, recipe, hole)
    _material(space, recipe, items, *_dimensions(drawing, items, recipe, hole))
