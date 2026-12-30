"""Bind the ordered position requirement to the actual flange pattern and datum targets."""

import re

from ezdxf.math import Vec2

from cad_flange_callout import on_face, point, positive
from cad_group_sections import EPS, instances
from cad_section import js_number


FRAME_ID = 'position-dimension'
_LEADER = 'position-leader'
_NOTE = 'position-group-note'
_SOURCE = 'flange.recipe.position.tolerance'
_FEATURES = {'front': '基体正面', 'back': '基体背面', 'boreAxis': '内孔轴线', 'outerAxis': '外圆轴线'}


def _group(recipe: dict, key: str) -> dict:
    if key == 'g1':
        return recipe
    if isinstance(key, str) and re.fullmatch(r'g[1-9][0-9]{0,5}', key):
        matches = [group for group in recipe.get('additionalGroups', []) if group.get('id') == key]
        if len(matches) == 1:
            return matches[0]
    raise ValueError('Unknown or ambiguous position hole group')


def _hole_key(key: str) -> str:
    return 'hole' if key == 'g1' else key + '-hole'


def _specification(recipe: dict) -> tuple[dict, str, str]:
    spec = recipe['position']
    if (not isinstance(spec, dict) or set(spec) - {'groupId', 'tolerance', 'datums', 'original'}
            or not positive(recipe.get('thickness'))):
        raise ValueError('Invalid position specification or body thickness')
    tolerance, datums = spec.get('tolerance'), spec.get('datums')
    if not positive(tolerance) or round(tolerance, 6) != tolerance:
        raise ValueError('Invalid position tolerance diameter in mm')
    original = spec.get('original')
    if 'original' in spec and (not isinstance(original, str) or not 1 <= len(original.strip()) <= 256):
        raise ValueError('Invalid position original')
    group = _group(recipe, spec.get('groupId'))
    if 'taperPin' in group or not isinstance(datums, list) or not 1 <= len(datums) <= 3:
        raise ValueError('Position requires a cylindrical pattern and one to three datums')
    value = 'Ø' + js_number(tolerance)
    parts = [f"{spec['groupId'].upper()} 孔组位置度 {value} mm"]
    labels, roles = set(), set()
    for datum in datums:
        if not isinstance(datum, dict):
            raise ValueError('Invalid position datum')
        label, feature = datum.get('label'), datum.get('feature')
        if not isinstance(label, str) or not re.fullmatch('[A-Z]{1,2}', label) or label in labels:
            raise ValueError('Invalid or repeated position datum label')
        if feature == 'holeAxis':
            role = 'hole'
            locator = _group(recipe, datum.get('groupId'))
            if (set(datum) != {'label', 'feature', 'groupId'} or locator is group or locator.get('holeCount') != 1
                    or any(op in locator for op in ('blindHole', 'counterbore', 'countersink', 'taperPin'))):
                raise ValueError('Position locating datum must be an independent single through hole')
            name = datum['groupId'].upper() + ' 定位孔轴线'
        else:
            if (set(datum) != {'label', 'feature'} or not isinstance(feature, str) or feature not in _FEATURES
                    or feature == 'boreAxis' and (recipe.get('kind') == 'blind' or not positive(recipe.get('boreDiameter')))):
                raise ValueError('Invalid position datum feature')
            role = 'face' if feature in ('front', 'back') else 'axis'
            name = _FEATURES[feature]
        if role in roles:
            raise ValueError('Repeated position datum role')
        labels.add(label)
        roles.add(role)
        parts.append(label + ' ' + name)
    return group, value, ' · '.join(parts)


def _holes(group: dict, group_id: str, items: dict, linked: list) -> dict:
    prefix = '' if group_id == 'g1' else group_id + '-'
    layer = 'HOLES'
    if prefix:
        layer = 'HOLES_REAR' if group.get('blindHole', {}).get('face') == 'back' else 'HOLES_EXTRA'
    count = group.get('holeCount')
    if (type(count) is not int or not 1 <= count <= 1994 or not positive(group.get('pitchDiameter'))
            or not positive(group.get('holeDiameter')) or type(group.get('startAngleDegrees')) not in (int, float)
            or not -360 <= group['startAngleDegrees'] <= 360 or group.get('direction') not in ('clockwise', 'counterclockwise')):
        raise ValueError('Invalid position hole pattern')
    holes = {}
    for key, angle in instances(group, prefix):
        item = items.get(key, {})
        center = Vec2.from_angle(angle, group['pitchDiameter'] / 2)
        if (item.get('type') != 'circle' or item.get('layer') != layer
                or not positive(item.get('radius')) or not abs(item['radius'] - group['holeDiameter'] / 2) <= EPS
                or point(item.get('center')).distance(center) > EPS):
            raise ValueError(f'Wrong position hole {key}')
        holes[key] = item
    refs = {key for key in linked if re.fullmatch(r'(?:g\d+-)?hole-\d+-of-\d+', key)}
    if refs != holes.keys():
        raise ValueError('Position must link the complete hole pattern')
    return holes


def _face(recipe: dict, feature: str, mark: dict, target: dict, thickness: dict, note: dict) -> None:
    source = target.get('source')
    vertices, index = target.get('points'), mark.get('edgeIndex')
    tip, base = point(mark.get('point')), point(mark.get('base'))
    front, back = sorted((point(thickness.get('start')).y, point(thickness.get('end')).y))
    side = front if feature == 'front' else back
    sign = -1 if feature == 'front' else 1
    if (note.get('type') != 'text' or note.get('layer') != 'NOTES' or note.get('text') != _FEATURES[feature].removeprefix('基体')
            or (point(note.get('insert')).y - side) * sign <= 0):
        raise ValueError('Wrong position datum face label')
    raised = recipe.get('raisedFace', {})
    if (target.get('type') != 'polyline' or target.get('layer') != 'SECTION' or target.get('closed') is not True
            or not isinstance(source, dict) or source.get('viewId') != 'section-aa'
            or not isinstance(vertices, list) or type(index) is not int or not 0 <= index < len(vertices)
            or not on_face(tip, point(vertices[index]), point(vertices[(index + 1) % len(vertices)]), side)
            or (base.y - side) * sign <= 0
            or raised.get('face') == feature and abs(tip.x) <= raised['diameter'] / 2):
        raise ValueError('Position datum must target an exposed A-A body face')


def _dimension(items: dict, key: str) -> dict:
    dim = items.get(key + '-dimension', {})
    if dim.get('type') != 'linear_dimension' or dim.get('layer') != 'DIMENSIONS':
        raise ValueError(f'Missing position reference dimension {key}')
    return dim


def _links(requirements: list, key: str, items: dict) -> list:
    rows = [row for row in requirements if row.get('id') == key]
    links = rows[0].get('entities') if len(rows) == 1 else None
    if (not isinstance(links, list) or key + '-dimension' not in links
            or any(not isinstance(k, str) or k not in items for k in links)):
        raise ValueError(f'Missing position links for {key}')
    return links


def _frame(frame: dict, value: str, datums: list) -> None:
    cells = frame.get('cells')
    expected = [('symbol', 'position'), ('value', value), *(('datum', d['label']) for d in datums)]
    if (frame.get('type') != 'feature_control_frame' or frame.get('layer') != 'DIMENSIONS'
            or not positive(frame.get('height')) or not isinstance(cells, list) or len(cells) != len(expected)):
        raise ValueError('Invalid position frame')
    point(frame.get('insert'))
    for cell, (kind, label) in zip(cells, expected):
        if (not isinstance(cell, dict) or set(cell) != {kind, 'width'} or cell[kind] != label
                or not positive(cell['width'])):
            raise ValueError('Wrong position symbol, diameter or datum order')


def prepare_position(request: dict) -> dict | None:
    recipe = request['flange'].get('recipe', {})
    entities, requirements = request['entities'], request.get('requirements', [])
    if any('position' in group for group in recipe.get('additionalGroups', [])):
        raise ValueError('Position belongs to the flange recipe')
    refs = [r for r in requirements if r.get('id') == 'position' or r.get('source') == _SOURCE]
    annotations = [e for e in entities if e.get('source') == _SOURCE or str(e.get('id')).startswith('position-')]
    if 'position' not in recipe:
        if refs or annotations:
            raise ValueError('Stale flange position annotation')
        return None
    group, value, statement = _specification(recipe)
    spec = recipe['position']
    items = {e['id']: e for e in entities if e.get('id')}
    if len(items) != sum(bool(e.get('id')) for e in entities):
        raise ValueError('Duplicate flange position entity ID')
    frame, leader, note = (items.get(key, {}) for key in (FRAME_ID, _LEADER, _NOTE))
    _frame(frame, value, spec['datums'])
    group_id = spec['groupId']
    links = list(_links(requirements, _hole_key(group_id), items))
    holes = _holes(group, group_id, items, links)
    if (leader.get('type') != 'leader' or leader.get('layer') != 'DIMENSIONS' or 'edgeIndex' in leader
            or leader.get('annotationId') != FRAME_ID or leader.get('targetId') not in holes):
        raise ValueError('Wrong position LEADER or controlled hole')
    if (note.get('type') != 'text' or note.get('layer') != 'NOTES' or not positive(note.get('height'))
            or note.get('text') != f"{group_id.upper()}  {group['holeCount']} 孔" or note.get('rotation', 0)):
        raise ValueError('Wrong position group note')
    dimensions = {'thickness': _dimension(items, 'thickness')}
    expected = {FRAME_ID, _LEADER, _NOTE}
    markers = []
    circles = {}
    face_note = None
    for datum in spec['datums']:
        label, feature = datum['label'], datum['feature']
        key = 'position-datum-' + label
        mark = items.get(key, {})
        expected.add(key)
        target = items.get(mark.get('targetId'), {})
        if mark.get('type') != 'datum_feature' or mark.get('datum') != label or not target:
            raise ValueError('Missing or mislinked position datum')
        axis = None
        if feature in ('front', 'back'):
            face_note = items.get('section-' + feature, {})
            _face(recipe, feature, mark, target, dimensions['thickness'], face_note)
            links.append('section-' + feature)
        else:
            extension = 'position-extension-' + label
            expected.add(extension)
            if (target.get('id') != extension or target.get('type') != 'line' or target.get('layer') != 'DIMENSIONS'
                    or not point(mark.get('point')).distance(point(target.get('start')).lerp(point(target.get('end')))) <= EPS):
                raise ValueError('Wrong position datum extension')
            if feature == 'holeAxis':
                locator = datum['groupId']
                axis = _hole_key(locator)
                linked = _links(requirements, axis, items)
                locating = _holes(_group(recipe, locator), locator, items, linked)
                circles[axis] = locating[_hole_key(locator) + '-0-of-1']
            else:
                axis = 'bore' if feature == 'boreAxis' else 'outer'
                linked = _links(requirements, axis, items)
                if axis not in linked:
                    raise ValueError(f'Missing position diameter circle {axis}')
                circles[axis] = items[axis]
            dimensions[axis] = _dimension(items, axis)
            links.extend(linked)
        markers.append((mark, target, axis))
    if (expected != {e.get('id') for e in annotations} or any(e.get('source') != _SOURCE for e in annotations)
            or any(e.get('id') not in expected and e.get('id') not in ('flatness-dimension', 'flatness-leader')
                   for e in entities if e['type'] in ('feature_control_frame', 'leader', 'datum_feature'))):
        raise ValueError('Unexpected flange position annotation or source')
    for entity in annotations:
        if 'targetId' in entity:
            links.append(entity['targetId'])
        links.append(entity['id'])
    if (len(refs) != 1 or refs[0].get('id') != 'position' or refs[0].get('scope') != 'required'
            or refs[0].get('source') != _SOURCE or refs[0].get('statement') != statement
            or refs[0].get('entities') != list(dict.fromkeys(links)) or any(key not in items for key in links)):
        raise ValueError('Wrong flange position requirement')
    return {**frame, '_leader': leader, '_leader_count': 1 + ('flatness' in recipe), '_note': note,
            '_hole': holes[leader['targetId']], '_markers': markers, '_dimensions': dimensions,
            '_circles': circles, '_face_note': face_note, '_recipe': recipe}
