"""Bind a datum-free tolerance frame to the exposed flange body in section A-A."""

from ezdxf.entities import Dimension, Text
from ezdxf.layouts import Modelspace
from ezdxf.math import Vec2, Vec3
from ezdxf.query import EntityQuery

from cad_feature_frame import cell_text_height, flatness_vertices
from cad_flange_callout import (
    centered_text, check_face_label, check_leader, frame_leader, on_face, outline,
    point as _point, positive as _positive, visible,
)
from cad_group_sections import EPS
from cad_section import js_number


FRAME_ID = 'flatness-dimension'
_LEADER_ID = 'flatness-leader'
_SOURCE = 'flange.recipe.flatness.tolerance'


def _tolerance(value: float) -> str:
    if not _positive(value) or round(value, 6) != value:
        raise ValueError('Invalid flange flatness tolerance in mm')
    return js_number(value)


def _label(frame: dict) -> str:
    cells = frame.get('cells')
    if (frame.get('type') != 'feature_control_frame' or frame.get('id') != FRAME_ID
            or frame.get('layer') != 'DIMENSIONS' or not _positive(frame.get('height'))
            or not isinstance(cells, list) or len(cells) != 2
            or not all(isinstance(cell, dict) and _positive(cell.get('width')) for cell in cells)
            or set(cells[0]) != {'symbol', 'width'} or cells[0]['symbol'] != 'flatness'
            or set(cells[1]) != {'value', 'width'}):
        raise ValueError('Expected a two-cell flatness frame without datums')
    _point(frame.get('insert'))
    label = cells[1]['value']
    if not isinstance(label, str) or not 1 <= len(label) <= 13 or _tolerance(float(label)) != label:
        raise ValueError('Invalid flatness value cell')
    return label


def _value_center(frame: dict) -> Vec3:
    x, y = frame['insert']
    symbol, value = frame['cells']
    return Vec3(x + symbol['width'] + value['width'] / 2, y + frame['height'] / 2, 0)


def _frame_text(frame: dict, space: Modelspace) -> Text:
    label = _label(frame)
    size = cell_text_height(frame['height'], frame['cells'][1]['width'], label)
    return centered_text(space, _value_center(frame), label, size, 'STANDARD', FRAME_ID)


def frame_parts(space: Modelspace, frame: dict) -> tuple:
    """Return only the verified frame entities so a separator cannot become a direction ray."""
    text = _frame_text(frame, space)
    x, y = frame['insert']
    symbol, value = frame['cells']
    width, height = symbol['width'], frame['height']
    divider, top = x + width, y + height
    right = divider + value['width']
    box = [(x, y), (right, y), (right, top), (x, top)]
    mark = flatness_vertices(x + width / 2, y + height / 2, min(width, height))
    parts = [text]
    outlines = space.query('LWPOLYLINE[layer=="DIMENSIONS"]')
    for path in (box, mark):
        matches = [entity for entity in outlines if outline(entity, path)]
        if len(matches) != 1:
            raise ValueError('Missing or duplicate DWG flatness frame or symbol')
        parts.append(matches[0])
    lines = [line for line in space.query('LINE[layer=="DIMENSIONS"]')
             if line.dxf.start.distance((divider, y, 0)) <= EPS and line.dxf.end.distance((divider, top, 0)) <= EPS]
    if (len(lines) != 1 or not visible(lines[0]) or lines[0].dxf.thickness
            or lines[0].dxf.extrusion != (0, 0, 1)):
        raise ValueError('Invalid DWG flatness divider')
    return (*parts, lines[0])


def _vertical(point: Vec2, bend: Vec2, height: float) -> None:
    if not _positive(height) or abs(point.x - bend.x) > EPS or abs(bend.y - point.y) < height - EPS:
        raise ValueError('Invalid flatness LEADER')


def section_without_flatness(space: Modelspace, thickness: Dimension) -> EntityQuery:
    """Recognize a single complete callout in the plain through-hole template without a manifest."""
    leader, = space.query('LEADER')
    text, = space.query('TEXT[layer=="DIMENSIONS"]')
    point, bend, end = map(Vec2, leader.vertices)
    front, back = sorted((thickness.dxf.defpoint2.y, thickness.dxf.defpoint3.y))
    scale = -back / 200
    height = 8 * scale
    if abs(end.x - bend.x - 6 * scale) > EPS:
        raise ValueError('Unexpected flange flatness shoulder')
    _vertical(point, bend, 4 * scale)
    check_leader(leader, point, bend, end, 4 * scale)
    y = front if bend.y < point.y else back
    hits = 0
    for outline in space.query('LWPOLYLINE[layer=="SECTION"]'):
        points = list(map(Vec2, outline.vertices()))
        hits += sum(on_face(point, points[i - 1], vertex, y) for i, vertex in enumerate(points))
    if hits != 1:
        raise ValueError('Expected one flatness target in A-A')
    label = text.dxf.text
    width = max(16 * scale, len(label) * height * 0.65)
    frame = {'type': 'feature_control_frame', 'id': FRAME_ID, 'layer': 'DIMENSIONS',
             'insert': (end.x, end.y - height / 2), 'height': height,
             'cells': [{'symbol': 'flatness', 'width': height}, {'value': label, 'width': width}]}
    parts = {leader, *frame_parts(space, frame)}
    return EntityQuery(entity for entity in space if entity not in parts)


def _check_face(recipe: dict, thickness: Dimension | None, frame: dict) -> None:
    face = recipe['flatness']['face']
    if thickness is None or not _positive(recipe.get('thickness')):
        raise ValueError('Missing flange body thickness for flatness')
    front, back = sorted((thickness.dxf.defpoint2.y, thickness.dxf.defpoint3.y))
    if not abs(back - front - recipe['thickness']) <= EPS:
        raise ValueError('Wrong flange body thickness for flatness')
    y = front if face == 'front' else back
    normal = -1 if face == 'front' else 1
    note = frame['_face_note']
    insert = _point(note.get('insert'))
    if note.get('type') != 'text' or note.get('layer') != 'NOTES' or (insert.y - y) * normal <= 0:
        raise ValueError('Wrong DWG flatness face label')
    leader = frame['_leader']
    point, bend = _point(leader.get('point')), _point(leader.get('base'))
    raised = recipe.get('raisedFace', {})
    if raised.get('face') == face and abs(point.x) <= raised['diameter'] / 2:
        raise ValueError('Flatness cannot target the raised face')
    target = frame['_target']
    points, index = target.get('points'), leader.get('edgeIndex')
    source = target.get('source')
    if (target.get('type') != 'polyline' or target.get('layer') != 'SECTION' or target.get('closed') is not True
            or not isinstance(source, dict) or source.get('viewId') != 'section-aa'
            or not isinstance(points, list) or type(index) is not int or not 0 <= index < len(points)
            or not on_face(point, _point(points[index]), _point(points[(index + 1) % len(points)]), y)
            or (bend.y - y) * normal <= 0):
        raise ValueError(f'Expected an exposed A-A body edge on the {face} face for flatness')


def prepare_flatness(request: dict) -> dict | None:
    """Keep the leader, face label and target with the frame when filtering measurement items."""
    recipe = request['flange'].get('recipe', {})
    entities = request['entities']
    refs = [row for row in request.get('requirements', []) if row.get('id') == 'flatness']
    if any('flatness' in group for group in recipe.get('additionalGroups', [])):
        raise ValueError('Flatness belongs to the flange body')
    if 'flatness' not in recipe:
        if refs or any(e.get('id') in (FRAME_ID, _LEADER_ID) or e.get('source') == _SOURCE for e in entities):
            raise ValueError('Stale flange flatness annotation')
        return None
    spec = recipe['flatness']
    if (not isinstance(spec, dict) or set(spec) - {'face', 'tolerance', 'original'}
            or spec.get('face') not in ('front', 'back')):
        raise ValueError('Invalid flange flatness specification')
    original = spec.get('original', '')
    if 'original' in spec and (not isinstance(original, str) or not 1 <= len(original.strip()) <= 256):
        raise ValueError('Invalid flange flatness original')
    label = _tolerance(spec.get('tolerance'))
    items = {e['id']: e for e in entities if e.get('id')}
    frame, leader = items.get(FRAME_ID, {}), items.get(_LEADER_ID, {})
    annotations = [e for e in entities if e['type'] in ('feature_control_frame', 'leader', 'datum_feature')
                   and not ('position' in recipe and e.get('source') == 'flange.recipe.position.tolerance')]
    if (len(annotations) != 2 or _label(frame) != label or leader.get('type') != 'leader'
            or leader.get('annotationId') != FRAME_ID or leader.get('layer') != 'DIMENSIONS'
            or frame.get('source') != _SOURCE or leader.get('source') != _SOURCE):
        raise ValueError('Wrong flange flatness frame or leader binding')
    face = spec['face']
    side = '正面' if face == 'front' else '背面'
    face_id = 'section-' + face
    target_id = leader.get('targetId')
    if (len(refs) != 1 or refs[0].get('statement') != f'基体{side}平面度 {label} mm'
            or refs[0].get('source') != _SOURCE or refs[0].get('scope') != 'required'
            or refs[0].get('entities') != [face_id, target_id, _LEADER_ID, FRAME_ID]
            or items.get(face_id, {}).get('text') != side):
        raise ValueError('Wrong flange flatness requirement or face')
    return {**frame, '_leader': leader, '_leader_count': 1 + ('position' in recipe),
            '_face_note': items[face_id], '_target': items.get(target_id, {})}


def flatness_reading(frame: dict, space: Modelspace) -> dict:
    """Publish the centered TEXT only after checking the entire native callout."""
    text = frame_parts(space, frame)[0]
    leader = frame.get('_leader', {})
    _vertical(_point(leader.get('point')), _point(leader.get('base')), leader.get('height'))
    frame_leader(space, frame)
    check_face_label(space, frame['_face_note'], 'flatness')
    points = frame['_target'].get('points')
    if (not isinstance(points, list)
            or sum(outline(poly, points) for poly in space.query('LWPOLYLINE[layer=="SECTION"]')) != 1):
        raise ValueError('Missing or ambiguous flatness target in DWG section')
    # Group 11 already matched within EPS. Keep the same anchor across DXF decimal round trips.
    center = _value_center(frame)
    return {'dimensionId': FRAME_ID, 'handle': text.dxf.handle, 'value': float(text.dxf.text),
            'anchor': [center.x, center.y]}


def check_flatness(request: dict, space: Modelspace, native: dict) -> None:
    frame = prepare_flatness(request)
    if frame is None:
        return
    _check_face(request['flange']['recipe'], native.get('thickness-dimension'), frame)
    flatness_reading(frame, space)
