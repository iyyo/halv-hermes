"""Validate independent flange patterns against the native CAD entities."""

from bisect import bisect_left, bisect_right
from collections import defaultdict
import math
import re

from ezdxf.document import Drawing
from ezdxf.layouts import Modelspace
from ezdxf.math import Vec2

from cad_blind_hole import validate_blind_hole
from cad_flange_flatness import check_flatness
from cad_flange_pattern import flange_dimensions, has_full_section
from cad_flange_position_readback import check_position
from cad_group_recess import check_recess_detail, check_taper_detail, recess_kind, validate_recess
from cad_group_sections import EPS, check_detail, check_section, instances, taper_ends
from cad_section import circle_linetype, dimension_label, js_number
from cad_taper_pin import check_taper_spacing, taper_diameters, taper_note


def validate_groups(recipe: dict, groups: list) -> None:
    if not isinstance(groups, list) or len(groups) > 1993:
        raise ValueError('Invalid additionalGroups')
    ids = {'g1'}
    total = 0
    for group in [recipe, *groups]:
        if group is not recipe:
            key = group.get('id') if isinstance(group, dict) else None
            if not isinstance(key, str) or not re.fullmatch('g[1-9][0-9]{0,5}', key) or key in ids:
                raise ValueError(f'Invalid or duplicate hole group {key}')
            ids.add(key)
            if sum(field in group for field in ('blindHole', 'counterbore', 'countersink', 'taperPin')) > 1:
                raise ValueError(f'Conflicting hole operations in {key}')
            if 'blindHole' in group:
                validate_blind_hole({**group, 'thickness': recipe.get('thickness')}, group['blindHole'])
        count = group.get('holeCount')
        if type(count) is not int or not 1 <= count <= 1994 - total:
            raise ValueError('Invalid total flange hole count')
        total += count
        for field in ('holeDiameter', 'pitchDiameter'):
            value = group.get(field)
            if type(value) not in (int, float) or not 0 < value <= 1e6:
                raise ValueError(f'Invalid group {field}')
        angle = group.get('startAngleDegrees')
        if (type(angle) not in (float, int) or not -360 <= angle <= 360
                or group.get('direction') not in ('clockwise', 'counterclockwise')):
            raise ValueError('Invalid group orientation')
        if group is not recipe and (kind := recess_kind(group)):
            validate_recess(recipe, group, kind)
    if any('taperPin' in group for group in groups):
        check_taper_spacing(recipe, groups)


def _circles(space: Modelspace, items: dict, recipe: dict, groups: list) -> None:
    # Shared layers and equal PCDs require a multiset, not a single lookup by radius.
    patterns = {'HOLES': 'CONTINUOUS', 'HOLES_EXTRA': 'CONTINUOUS', 'HOLES_REAR': 'DASHED',
                'CENTER': 'CENTER', 'RECESS_EXTRA': 'CONTINUOUS', 'RECESS_REAR': 'DASHED',
                'TAPER_EXTRA': 'CONTINUOUS', 'TAPER_REAR': 'DASHED'}
    if recipe.get('blindHole', {}).get('face') == 'back':
        patterns['HOLES'] = 'DASHED'
    native = defaultdict(list)
    for circle in space.query('CIRCLE'):
        layer = circle.dxf.layer.upper()
        if layer not in patterns:
            continue
        override, scale, pattern, segments = circle_linetype(circle)
        native_layer = space.doc.layers.get(layer)
        if circle.dxf.invisible or native_layer.is_off() or native_layer.is_frozen():
            raise ValueError(f'Hidden {layer} circle')
        if pattern != patterns[layer] or override not in ('BYLAYER', pattern):
            raise ValueError(f'Wrong {layer} circle linetype')
        if layer == 'CENTER' and (segments != (20, 12, -3, 2, -3) or scale != 1
                                  or circle.doc.header['$LTSCALE'] != 1):
            raise ValueError('Wrong CENTER circle linetype pattern or scale')
        native[layer].append(circle.dxf)
    if len(native['HOLES']) != recipe['holeCount']:
        raise ValueError(f"Unexpected HOLES circle count: expected {recipe['holeCount']}, got {len(native['HOLES'])}")
    for circles in native.values():
        circles.sort(key=lambda data: data.center.x)
    used = set()
    expected = set()

    def require(key: str, layer: str, center: Vec2, radius: float) -> None:
        item = items.get(key, {})
        if (item.get('type') != 'circle' or item.get('layer') != layer
                or not isinstance(item.get('center'), (list, tuple)) or len(item['center']) != 2
                or any(type(value) not in (float, int) for value in (*item['center'], item.get('radius')))
                or not center.distance(item['center']) <= EPS or not abs(item['radius'] - radius) <= EPS):
            raise ValueError(f'Incorrect flange circle {key}')
        expected.add(key)
        candidates = native[layer]
        left = bisect_left(candidates, center.x - EPS, key=lambda data: data.center.x)
        right = bisect_right(candidates, center.x + EPS, key=lambda data: data.center.x)
        for data in candidates[left:right]:
            if (data.handle not in used and data.center.z == 0 and center.distance(data.center) <= EPS
                    and abs(data.radius - radius) <= EPS and data.extrusion == (0, 0, 1)):
                used.add(data.handle)
                return
        raise ValueError(f'Missing or displaced DWG circle {key}')

    for group in [recipe, *groups]:
        primary = group is recipe
        prefix = '' if primary else group['id'] + '-'
        layer = 'HOLES'
        diameter = group['holeDiameter']
        kind = None
        if not primary:
            layer = 'HOLES_REAR' if group.get('blindHole', {}).get('face') == 'back' else 'HOLES_EXTRA'
            if pin := group.get('taperPin'):
                diameter, outer = taper_ends(diameter, recipe['thickness'], pin)
                kind = 'taper-pin'
                target = 'TAPER_REAR' if pin['face'] == 'back' else 'TAPER_EXTRA'
            elif kind := recess_kind(group):
                recess = group[kind]
                outer = recess['diameter']
                target = 'RECESS_REAR' if recess['face'] == 'back' else 'RECESS_EXTRA'
        elif recipe.get('taperPin'):
            diameter = taper_diameters(recipe, recipe['taperPin'])[0]
        pitch = group['pitchDiameter'] / 2
        if not primary or 'thickness' in recipe or 'pitch-circle' in items:
            require(prefix + 'pitch-circle', 'CENTER', Vec2(0, 0), pitch)
        for key, angle in instances(group, prefix):
            center = Vec2.from_angle(angle, pitch)
            require(key, layer, center, diameter / 2)
            if kind:
                mouth = prefix + kind + '-' + key.removeprefix(prefix)
                require(mouth, target, center, outer / 2)
                if (items[mouth].get('throughHoleId', key) != key
                        or items[mouth]['center'] != items[key]['center']):
                    raise ValueError(f'Incorrect throughHoleId or axis for {mouth}')
                if kind == 'taper-pin':
                    feature = prefix + 'holes'
                    if (items[mouth].get('instanceId') != items[key].get('instanceId')
                            or any(items[k].get('featureId', feature) != feature for k in (key, mouth))):
                        raise ValueError(f'Incorrect taper pin instance for {mouth}')
    if (len(used) != sum(map(len, native.values()))
            or expected != {key for key, item in items.items()
                            if item.get('type') == 'circle' and item.get('layer') in patterns}):
        raise ValueError('Unexpected flange circle count')


def _note_id(group: dict) -> str:
    if 'taperPin' in group:
        return group['id'] + '-taper-pin-note'
    kind = recess_kind(group) or ('blind' if 'blindHole' in group else 'hole')
    return group['id'] + '-' + kind + '-note'


def _notes(space: Modelspace, items: dict, group: dict) -> None:
    prefix = group['id'] + '-'
    blind = group.get('blindHole')
    kind, depth = '通孔', ''
    if blind:
        kind = '背面盲孔' if blind['face'] == 'back' else '正面盲孔'
        bottom = '钻尖深' + js_number(blind['tipDepth']) if blind['tipDepth'] else '平底'
        depth = ' 圆柱深' + js_number(blind['depth']) + ' ' + bottom
    label = f"{group['id'].upper()}  {group['holeCount']}×{kind} Ø{js_number(group['holeDiameter'])}{depth}"
    if pin := group.get('taperPin'):
        label = group['id'].upper() + '  ' + taper_note(group, pin)
    elif operation := recess_kind(group):
        recess = group[operation]
        side = '背面' if recess['face'] == 'back' else '正面'
        diameter = js_number(recess['diameter'])
        if operation == 'counterbore':
            label += f" {side}圆柱沉孔 Ø{diameter} 深{js_number(recess['depth'])}"
        else:
            label += f" {side}锥形沉孔 Ø{diameter}×{js_number(recess['angleDegrees'])}°"
    note = _note_id(group)
    direction = '顺时针' if group['direction'] == 'clockwise' else '逆时针'
    angle = group['startAngleDegrees']
    degrees = ('-' if angle < 0 else '') + js_number(abs(angle))
    pattern = f"分度圆 Ø{js_number(group['pitchDiameter'])}，首孔 {degrees}°，{direction}均布"
    for key, expected in [(note, label), (prefix + 'pattern-note', pattern)]:
        item = items.get(key, {})
        if (item.get('type') != 'text' or item.get('layer') != 'NOTES' or item.get('text') != expected
                or sum(t.dxf.text == expected.replace('⌀', 'Ø') and Vec2(t.dxf.insert).distance(item['insert']) <= EPS
                       for t in space.query('TEXT[layer=="NOTES"]')) != 1):
            raise ValueError(f'Incorrect flange note {key}')


def _dimension(dimensions: dict, name: str, value: float, prefix: str, points=None):
    key = name + '-dimension'
    dim = dimensions.get(key)
    if dim is None or dim.dxf.layer != 'DIMENSIONS' or abs(dim.get_measurement() - value) > EPS:
        raise ValueError(f'Wrong flange measurement {key}')
    cached = dim.dxf.get('actual_measurement')
    if cached not in (None, -1) and not abs(cached - value) <= EPS:
        raise ValueError(f'Wrong cached flange measurement {key}')
    text, post, labels, precision = dimension_label(dim)
    places = precision[0]
    if not 6 <= places <= 8 or round(value, places) != round(value, 8):
        raise ValueError(f'Wrong flange precision {key}')
    label = prefix + f'{value:.{places}f}'.rstrip('0').rstrip('.')
    if (text, post, labels) != ('<>', prefix + '<>', (label,)):
        raise ValueError(f'Incorrect editable flange label {key}')
    a, b = Vec2(dim.dxf.defpoint2), Vec2(dim.dxf.defpoint3)
    if points:
        angle = 0 if name == 'pitch' or name.endswith(('-hole', '-diameter', '-taper-other')) else 90
        if (abs(math.remainder(dim.dxf.angle - angle, 180)) > EPS
                or not any(a.distance(p) <= EPS and b.distance(q) <= EPS for p, q in (points, points[::-1]))):
            raise ValueError(f'Incorrect flange extension origins {key}')
    return a, b


def _end_pitch(request: dict, items: dict, space: Modelspace) -> None:
    # Both legacy layouts and full 2000-entity drawings can omit the primary pitch circle.
    circle = items.get('pitch-circle')
    references = [row for row in request.get('requirements', []) if 'pitch-circle' in row.get('entities', [])]
    if circle is None:
        if references:
            raise ValueError('Missing referenced pitch-circle')
        return
    if circle.get('source') != '法兰端视参数':
        raise ValueError('Incorrect pitch-circle source')
    if 'requirements' in request and (len(references) != 1 or references[0].get('id') != 'pitch'
                                      or references[0]['entities'].count('pitch-circle') != 1):
        raise ValueError('Incorrect pitch-circle requirement')
    style = request.get('layers', {}).get('CENTER', {})
    if style.get('linetype') != 'CENTER' or 'CENTER' not in space.doc.layers:
        raise ValueError('Missing CENTER pitch-circle linetype')
    layer = space.doc.layers.get('CENTER')
    if (layer.color != 7 or style.get('color', 7) != 7
            or ('weight' in style and (style['weight'] != 18 or layer.dxf.lineweight != 18))):
        raise ValueError('Incorrect CENTER pitch-circle layer')


def check_flange_groups(request: dict, drawing: Drawing) -> None:
    if 'flange' not in request:
        return
    recipe = request['flange']['recipe']
    groups = recipe.get('additionalGroups', [])
    entities = request['entities']
    space = drawing.modelspace()
    end_view = 'thickness' not in recipe and ('pitchDiameter' in recipe or 'CENTER' in space.doc.layers
                                              or any(item.get('id') == 'pitch-circle' for item in entities))
    full_section = has_full_section(request, drawing)
    if groups != [] or end_view or full_section or 'position' in recipe:
        validate_groups(recipe, groups)
    native = flange_dimensions(request, drawing, full_section=full_section)
    check_flatness(request, space, native)
    symbol_circles = check_position(request, space, native)
    if groups == []:
        if (any(re.match(r'g[0-9]+-', item.get('id', '')) for item in entities)
                or space.query('CIRCLE[layer=="HOLES_EXTRA" | layer=="HOLES_REAR" | layer=="RECESS_EXTRA"'
                               ' | layer=="RECESS_REAR" | layer=="TAPER_EXTRA" | layer=="TAPER_REAR"]')):
            raise ValueError('Stale flange group entities')
        if not end_view and not full_section:
            return
    items = {item['id']: item for item in entities if item.get('id')}
    if len(items) != sum(bool(item.get('id')) for item in entities):
        raise ValueError('Duplicate flange entity ID')
    if any(not item.get('id') and item['type'] == 'circle' and item.get('layer') in ('CENTER', 'HOLES')
           for item in entities):
        raise ValueError('Missing flange circle ID')
    if end_view:
        _end_pitch(request, items, space)
    _circles(space, items, recipe, groups)
    if len(space.query('CIRCLE')) != symbol_circles + sum(item['type'] == 'circle' for item in entities):
        raise ValueError('Unexpected flange circle count across layers')
    if end_view and (groups or 'pitch-dimension' in items):
        pitch = recipe['pitchDiameter'] / 2
        _dimension(native, 'pitch', 2 * pitch, 'PCD Ø', ((-pitch, 0), (pitch, 0)))
    _dimension(native, 'hole', recipe['holeDiameter'], f"{recipe['holeCount']}×Ø")
    if 'thickness' in recipe:
        _dimension(native, 'pitch', recipe['pitchDiameter'], 'PCD Ø')
        a, b = _dimension(native, 'thickness', recipe['thickness'], '')
        front, back = sorted((a.y, b.y))
        if abs(back - front - recipe['thickness']) > EPS:
            raise ValueError('Invalid A-A thickness')
        check_section(space, items, recipe, front, back)
    if not groups:
        return
    group_ids = {group['id'] for group in groups}
    for key in items:
        if re.match(r'g[0-9]+-', key) and key.partition('-')[0] not in group_ids:
            raise ValueError(f'Stale flange entity {key}')
    details = {group['id'] + '-detail-' + suffix for group in groups if 'blindHole' in group
               for suffix in ('section', 'hatch', 'axis')}
    details.update(group['id'] + '-detail-' + suffix for group in groups if recess_kind(group) or 'taperPin' in group
                   for suffix in ('left-section', 'left-hatch', 'right-section', 'right-hatch', 'axis'))
    if details != {key for key in items if re.match(r'g[0-9]+-detail-', key)}:
        raise ValueError('Unexpected flange detail entities')
    notes = {_note_id(group) for group in groups}
    if notes != {key for key in items if re.fullmatch(r'g[0-9]+-(blind|hole|counterbore|countersink|taper-pin)-note', key)}:
        raise ValueError('Unexpected flange group notes')
    expected = set()
    for index, group in enumerate(groups):
        prefix = group['id'] + '-'
        _notes(space, items, group)
        pitch = group['pitchDiameter'] / 2
        _dimension(native, prefix + 'pitch', 2 * pitch, 'PCD Ø', ((0, -pitch), (0, pitch)))
        expected.update((prefix + 'hole-dimension', prefix + 'pitch-dimension'))
        if 'taperPin' in group:
            ends = check_taper_detail(space, items, recipe, group, index)
            for name, (diameter, points) in ends.items():
                label = f"{group['holeCount']}×Ø" if name == 'hole' else 'Ø'
                _dimension(native, prefix + name, diameter, label, points)
            expected.add(prefix + 'taper-other-dimension')
            continue
        x, y = Vec2.from_deg_angle(group['startAngleDegrees'], pitch)
        radius = group['holeDiameter'] / 2
        _dimension(native, prefix + 'hole', 2 * radius, f"{group['holeCount']}×Ø", ((x - radius, y), (x + radius, y)))
        if kind := recess_kind(group):
            diameter, depth = check_recess_detail(space, items, native, recipe, group, kind)
            name = prefix + kind
            _dimension(native, name + '-diameter', group[kind]['diameter'], 'Ø', diameter)
            expected.add(name + '-diameter-dimension')
            if kind == 'counterbore':
                _dimension(native, name + '-depth', group[kind]['depth'], '', depth)
                expected.add(name + '-depth-dimension')
            else:
                expected.add(name + '-angle-dimension')
        if 'blindHole' in group:
            depths = check_detail(space, items, group, recipe['thickness'])
            for name, points in depths.items():
                field = 'depth' if name == 'blind-depth' else 'tipDepth'
                _dimension(native, prefix + name, group['blindHole'][field], '', points)
                expected.add(prefix + name + '-dimension')
    if expected != {key for key in native if re.match(r'g[0-9]+-', key)}:
        raise ValueError('Unexpected flange group dimensions')
