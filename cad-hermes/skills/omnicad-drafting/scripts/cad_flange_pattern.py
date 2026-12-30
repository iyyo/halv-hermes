"""Check the independent first-hole reference diagrams on DXF and restored DWG."""

from math import isclose
import re

from ezdxf.document import Drawing
from ezdxf.math import Vec2

from cad_angular import check_angular
from cad_readback import dimension_readings
from cad_section import circle_linetype, js_number


EPS = 1e-9


def _index(items: list[dict]) -> dict[str, dict]:
    result = {}
    for item in items:
        key = item.get('id')
        if not key:
            continue
        if key in result:
            raise ValueError(f'Duplicate flange ID {key}')
        result[key] = item
    return result


def _sector(degrees: float) -> float | None:
    # Test precision before subtracting a turn, as cancellation can introduce noise.
    signed = degrees
    if abs(degrees) > 180:
        signed += -360 if degrees > 0 else 360
    if round(degrees, 8) == degrees and 0.01 <= round(abs(signed), 8) <= 179.99:
        return signed
    return None


def _continuous(entity) -> bool:
    override, _, pattern, _ = circle_linetype(entity)
    return pattern == 'CONTINUOUS' and override in ('BYLAYER', 'CONTINUOUS')


def _rays(items: dict, native: dict, lines: list, prefix: str, center: Vec2,
          size: float, signed: float) -> None:
    zero = center + Vec2(size * 0.15, 0)
    first = center + Vec2.from_deg_angle(signed, size * 0.15)
    for name, end in [('axis', zero), ('first', first)]:
        key = prefix + name
        line = items[key]
        if (line['type'] != 'line' or line.get('layer') != 'DIMENSIONS'
                or not center.distance(line['start']) <= EPS or not end.distance(line['end']) <= EPS):
            raise ValueError(f'Wrong first-hole ray {key}')
        matches = [entity for entity in lines if entity.dxf.start.distance(center) <= EPS
                   and entity.dxf.end.distance(end) <= EPS]
        if len(matches) != 1 or not _continuous(matches[0]):
            raise ValueError(f'Wrong native first-hole ray {key}')
    key = prefix + 'angle-dimension'
    item = items[key]
    dim = native.get(key)
    start, end = (zero, first) if signed > 0 else (first, zero)
    base = center + Vec2.from_deg_angle(signed / 2, size * 0.12)
    if (item['type'] != 'angular_dimension' or item.get('layer') != 'DIMENSIONS'
            or dim is None or not _continuous(dim) or item.get('expected') != round(abs(signed), 8)
            or not isclose(item['height'], size * 0.018, abs_tol=EPS, rel_tol=0)
            or not center.distance(item['center']) <= EPS or not base.distance(item['base']) <= EPS
            or not start.distance(item['start']) <= EPS or not end.distance(item['end']) <= EPS):
        raise ValueError(f'Wrong first-hole angle {key}')
    check_angular(dim, item)


def _note(item: dict, texts: list, statement: str, size: float) -> Vec2:
    height = min(size * 0.018, size * 0.52 / len(statement))
    if (item['type'] != 'text' or item.get('layer') != 'NOTES' or item.get('text') != statement
            or not isclose(item['height'], height, abs_tol=EPS, rel_tol=0) or item.get('rotation', 0)):
        raise ValueError(f'Wrong first-hole note: {statement}')
    insert = Vec2(item['insert'])
    matches = [text for text in texts if text.text == statement]
    if (len(matches) != 1 or not matches[0].insert.distance(insert) <= EPS or matches[0].rotation
            or not isclose(matches[0].height, height, abs_tol=EPS, rel_tol=0)):
        raise ValueError(f'Wrong native first-hole note: {statement}')
    return insert + Vec2(size * 0.2, -size * 0.2)


def _first_hole(items: dict, circles: list, group: dict, key: str, primary: bool) -> Vec2:
    hole = items.get(key, {})
    point = Vec2.from_deg_angle(group['startAngleDegrees'], group['pitchDiameter'] / 2)
    layer = 'HOLES'
    if not primary:
        layer = 'HOLES_REAR' if group.get('blindHole', {}).get('face') == 'back' else 'HOLES_EXTRA'
    matches = [circle for circle in circles if circle.layer == layer and circle.center.distance(point) <= EPS]
    if (hole.get('type') != 'circle' or hole.get('layer') != layer or not point.distance(hole['center']) <= EPS
            or len(matches) != 1 or matches[0].extrusion != (0, 0, 1) or matches[0].invisible):
        raise ValueError(f'Wrong first hole {key}')
    return point


def has_full_section(request: dict, drawing: Drawing) -> bool:
    # Older partial section inputs carry no end-view cutting plane or project identity.
    return 'thickness' in request['flange']['recipe'] and (
        'drawing_id' in request or 'drawingId' in request['flange'] or 'CUT' in drawing.layers
        or any(item.get('id') in ('cut-axis', 'end-cross-axis') for item in request['entities']))


def _cut_axis(request: dict, drawing: Drawing) -> None:
    recipe = request['flange']['recipe']
    items = _index(request['entities'])
    for key in ('outerDiameter', 'pitchDiameter'):
        value = recipe.get(key)
        if type(value) not in (int, float) or not 0 < value <= 1e6:
            raise ValueError(f'Invalid A-A {key}')
    angle = recipe.get('startAngleDegrees')
    if type(angle) not in (int, float) or not -360 <= angle <= 360:
        raise ValueError('Invalid A-A startAngleDegrees')
    space = drawing.modelspace()
    circles = [entity.dxf for entity in space.query('CIRCLE')]
    first = _first_hole(items, circles, recipe, 'hole-0-of-1', True)
    # cuttingPlane() extends 105 drawing units each way at an outer diameter of 200.
    tip = first.normalize(105 * (recipe['outerDiameter'] / 200))
    lines = list(space.query('LINE[layer=="CENTER"]'))
    axes = {'cut-axis': tip}
    if 'end-cross-axis' in items:
        axes['end-cross-axis'] = tip.orthogonal(ccw=False)
    for key, end in axes.items():
        item = items.get(key, {})
        if item.get('type') != 'line' or item.get('layer') != 'CENTER':
            raise ValueError(f'Missing A-A {key}')
        for field, expected in [('start', -end), ('end', end)]:
            point = item.get(field)
            if (not isinstance(point, (list, tuple)) or len(point) != 2
                    or any(type(v) not in (int, float) for v in point) or not expected.distance(point) <= EPS):
                raise ValueError(f'Wrong A-A {key} {field}')
        matches = [line for line in lines if line.dxf.start.distance(-end) <= EPS
                   and line.dxf.end.distance(end) <= EPS]
        if len(matches) != 1 or matches[0].dxf.invisible:
            raise ValueError(f'Wrong native A-A {key}')
        layer = drawing.layers.get('CENTER')
        override, _, pattern, _ = circle_linetype(matches[0])
        if layer.is_off() or layer.is_frozen() or pattern != 'CENTER' or override not in ('BYLAYER', 'CENTER'):
            raise ValueError(f'Wrong native A-A {key} layer')


def flange_dimensions(request: dict, drawing: Drawing, *, full_section: bool) -> dict:
    """Bind all dimensions together so a reference cannot stand in for a machining angle."""
    entities = request['entities']
    requirements = request.get('requirements', [])
    recipe = request['flange']['recipe']
    groups = recipe.get('additionalGroups', [])
    if full_section:
        _cut_axis(request, drawing)
    space = drawing.modelspace()
    texts = [entity.dxf for entity in space.query('TEXT[layer=="NOTES"]')]
    labels = [text for text in texts if re.match(r'^G\d+ 首孔 .*°（\+X 起算）', text.text)]
    diagrams = any(item.get('id', '').startswith('pattern-') for rows in (entities, requirements) for item in rows)
    if labels and not diagrams:
        raise ValueError('Unlinked first-hole diagram')
    cones = {'countersink-angle-dimension'} if 'countersink' in recipe else set()
    cones.update(group['id'] + '-countersink-angle-dimension' for group in groups if 'countersink' in group)
    for item in entities:
        key = item.get('id', '')
        if item['type'] == 'angular_dimension' and key not in cones and not key.startswith('pattern-'):
            raise ValueError(f'Unexpected flange angular dimension {key}')
    end_pitch = 'thickness' not in recipe and any(item.get('id') == 'pitch-dimension' for item in entities)
    if not (diagrams or groups or end_pitch or full_section or 'flatness' in recipe or 'position' in recipe):
        return {}
    dimensions = [item for item in entities if item['type'] in ('linear_dimension', 'angular_dimension')]
    native = {row['dimensionId']: drawing.entitydb[row['handle']] for row in dimension_readings(dimensions, drawing)}
    if not diagrams:
        return native  # Archived drawings predate the reference diagrams.
    size = recipe['outerDiameter']
    items = _index(entities)
    refs = _index(requirements)
    lines = list(space.query('LINE[layer=="DIMENSIONS"]'))
    circles = [entity.dxf for entity in space.query('CIRCLE')]
    expected = set()
    references = set()
    for index, group in enumerate([recipe, *groups]):
        degrees = group.get('startAngleDegrees')
        if (type(degrees) not in (int, float) or not -360 <= degrees <= 360
                or group.get('direction') not in ('clockwise', 'counterclockwise')):
            raise ValueError('Invalid first-hole orientation')
        if degrees % 360 == 0:
            continue
        group_id = group['id'] if index else 'g1'
        prefix = f'pattern-{group_id}-'
        source = 'flange.recipe' + (f'.additionalGroups.{index - 1}' if index else '') + '.startAngleDegrees'
        first = (group_id + '-' if index else '') + 'hole-0-of-1'
        _first_hole(items, circles, group, first, index == 0)
        sense = '顺时针' if group['direction'] == 'clockwise' else '逆时针'
        bearing = ('-' if degrees < 0 else '') + js_number(abs(degrees))
        statement = f'{group_id.upper()} 首孔 {bearing}°（+X 起算）{sense}排孔'
        signed = _sector(degrees)
        keys = [prefix + 'note']
        if signed is not None:
            keys.extend(prefix + suffix for suffix in ('axis', 'first', 'angle-dimension'))
        expected.update(keys)
        if any(items.get(key, {}).get('source') != source for key in keys):
            raise ValueError(f'Missing or mislinked first-hole diagram {group_id}')
        reference = prefix + 'angle'
        references.add(reference)
        ref = refs.get(reference, {})
        if (ref.get('scope') != 'reference' or ref.get('source') != source or ref.get('statement') != statement
                or sorted(ref.get('entities', [])) != sorted([first, *keys])):
            raise ValueError(f'Wrong first-hole reference {reference}')
        center = _note(items[keys[0]], labels, statement, size)
        if signed is not None:
            _rays(items, native, lines, prefix, center, size, signed)
    if (len(labels) != len(references) or expected != {key for key in items if key.startswith('pattern-')}
            or references != {key for key in refs if key.startswith('pattern-')}):
        raise ValueError('Unexpected first-hole diagram or reference')
    for key, ref in refs.items():
        if key not in references and expected.intersection(ref.get('entities', [])):
            raise ValueError(f'First-hole diagram used by another requirement {key}')
    return native
