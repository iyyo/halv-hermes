"""Verify the native position frame, datum attachments and controlled hole before publishing a value."""

from ezdxf.entities import Dimension
from ezdxf.layouts import Modelspace
from ezdxf.math import Vec2, Vec3

from cad_datum import attached_geometry
from cad_feature_frame import cell_text_height, position_cross
from cad_flange_callout import centered_text, check_face_label, frame_leader, outline, point, visible
from cad_flange_position import FRAME_ID, prepare_position
from cad_group_sections import EPS


def _line(space: Modelspace, start, end):
    matches = [line for line in space.query('LINE[layer=="DIMENSIONS"]')
               if line.dxf.start.distance(start) <= EPS and line.dxf.end.distance(end) <= EPS]
    if (len(matches) != 1 or not visible(matches[0]) or matches[0].dxf.thickness
            or matches[0].dxf.extrusion != (0, 0, 1)):
        raise ValueError('Missing, hidden or displaced position line')
    return matches[0]


def _polygon(space: Modelspace, points, layer='DIMENSIONS'):
    matches = [poly for poly in space.query('LWPOLYLINE') if poly.dxf.layer == layer and outline(poly, points)]
    if len(matches) != 1:
        raise ValueError('Missing or duplicate position frame or datum outline')
    return matches[0]


def frame_parts(space: Modelspace, frame: dict) -> tuple:
    """Keep the symbol circle and both strokes distinct from hole circles and first-hole rays."""
    x, y = frame['insert']
    height, cells = frame['height'], frame['cells']
    width = cells[0]['width']
    cx, cy = x + width / 2, y + height / 2
    size = min(width, height)
    symbols = space.query('CIRCLE[layer=="DIMENSIONS"]')
    if (len(symbols) != 1 or not visible(symbols[0]) or symbols[0].dxf.thickness
            or symbols[0].dxf.extrusion != (0, 0, 1) or not symbols[0].dxf.center.distance((cx, cy, 0)) <= EPS
            or not abs(symbols[0].dxf.radius - size / 4) <= EPS):
        raise ValueError('Invalid DWG position symbol circle')
    parts = [symbols[0], *(_line(space, a, b) for a, b in position_cross(cx, cy, size))]
    left = x
    x += width
    for index, cell in enumerate(cells[1:], 1):
        parts.append(_line(space, (x, y), (x, y + height)))
        width = cell['width']
        label = cell['value'] if index == 1 else cell['datum']
        style = 'CADSYMBOLS' if index == 1 else 'STANDARD'
        size = cell_text_height(height, width, label)
        center = Vec3(x + width / 2, cy, 0)
        text = centered_text(space, center, label, size, style, FRAME_ID)
        if index == 1:
            value, anchor = text, center
        parts.append(text)
        x += width
    parts.append(_polygon(space, [(left, y), (x, y), (x, y + height), (left, y + height)]))
    return parts, value, anchor


def datum_parts(space: Modelspace, mark: dict, target: dict) -> list:
    triangle, leg, box = attached_geometry(mark, target)
    label = centered_text(space, Vec3(mark['base']), mark['datum'], mark['height'], 'CADSYMBOLS', mark['id'])
    parts = [_polygon(space, triangle), _line(space, *leg), _polygon(space, box), label]
    if target['type'] == 'line':
        parts.append(_line(space, target['start'], target['end']))
    else:
        _polygon(space, target['points'], 'SECTION')
    return parts


def axis_endpoint(dim: Dimension, tip: Vec2, base: Vec2) -> bool:
    """Project the measured origins onto the dimension line, including a rotated outer diameter."""
    data = dim.dxf
    axis = Vec2.from_deg_angle(data.angle)
    origin = Vec2(data.defpoint)
    start, end = (origin + axis * (Vec2(p) - origin).dot(axis) for p in (data.defpoint2, data.defpoint3))
    direction = base - tip
    for foot, other in ((start, end), (end, start)):
        outward = foot - other
        component = outward.x if abs(direction.x) > abs(direction.y) else outward.y
        if (tip.distance(foot) <= EPS and direction.dot(outward) > 0
                and abs(component) + EPS >= max(abs(outward.x), abs(outward.y))):
            return True
    return False


def radial_tip(center: Vec2, radius: float, tip: Vec2, bend: Vec2) -> bool:
    ray = bend - center
    return ray.magnitude > radius and (center + ray.normalize(radius)).distance(tip) <= EPS


def _circle(space: Modelspace, item: dict) -> None:
    if item.get('type') != 'circle':
        raise ValueError('Missing position target circle')
    layer, center = item['layer'], point(item['center'])
    matches = [e for e in space.query('CIRCLE') if e.dxf.layer == layer and e.dxf.center.distance(center) <= EPS
               and abs(e.dxf.radius - item['radius']) <= EPS]
    if len(matches) != 1 or layer not in space.doc.layers:
        raise ValueError('Missing or ambiguous position target circle')
    data, style = matches[0].dxf, space.doc.layers.get(layer)
    if (data.invisible or data.thickness or style.is_off() or style.is_frozen() or data.extrusion != (0, 0, 1)
            or space.doc.entitydb.get(data.handle) is not matches[0]):
        raise ValueError('Hidden or invalid position target circle')


def _axes(frame: dict, native: dict) -> None:
    recipe = frame['_recipe']
    thickness = native.get('thickness-dimension')
    if thickness is None or not visible(thickness):
        raise ValueError('Missing native position thickness')
    front, back = sorted((thickness.dxf.defpoint2.y, thickness.dxf.defpoint3.y))
    if not abs(back - front - recipe['thickness']) <= EPS:
        raise ValueError('Wrong position body thickness')
    for mark, _, key in frame['_markers']:
        if key is None:
            continue
        dim = native.get(key + '-dimension')
        if dim is None or not visible(dim) or not axis_endpoint(dim, point(mark['point']), point(mark['base'])):
            raise ValueError(f'Position datum misses {key} diameter')
        circle = frame['_circles'][key]
        radius, center = circle['radius'], point(circle['center'])
        if key in ('bore', 'outer') and (circle.get('layer') != 'OUTLINE' or center.magnitude > EPS
                                         or abs(2 * radius - recipe[key + 'Diameter']) > EPS):
            raise ValueError('Wrong position datum axis circle')
        if key in ('bore', 'hole'):
            x = 0 if key == 'bore' else recipe['pitchDiameter'] / 2
            y = dim.dxf.defpoint2.y
            if min(abs(y - front), abs(y - back)) > EPS:
                raise ValueError('Position diameter misses the A-A body')
            center = Vec2(x, y)
        a, b = Vec2(dim.dxf.defpoint2), Vec2(dim.dxf.defpoint3)
        if (not a.lerp(b).distance(center) <= EPS or not abs(a.distance(b) - 2 * radius) <= EPS
                or not abs(dim.get_measurement() - 2 * radius) <= EPS):
            raise ValueError(f'Wrong position datum diameter {key}')


def group_note(space: Modelspace, note: dict):
    matches = [text for text in space.query('TEXT[layer=="NOTES"]') if text.dxf.text == note['text']]
    if len(matches) != 1 or not visible(matches[0]):
        raise ValueError('Missing or duplicate DWG position group note')
    data = matches[0].dxf
    if (not data.insert.distance(point(note['insert'])) <= EPS or not abs(data.height - note['height']) <= EPS
            or data.halign or data.valign or data.rotation or data.text_generation_flag or data.oblique
            or data.width != 1 or data.thickness or data.extrusion != (0, 0, 1)):
        raise ValueError('Displaced DWG position group note')
    return matches[0]


def position_reading(frame: dict, space: Modelspace, native: dict) -> dict:
    _, text, anchor = frame_parts(space, frame)
    group_note(space, frame['_note'])
    if frame['_face_note'] is not None:
        check_face_label(space, frame['_face_note'], 'position')
    leader = frame_leader(space, frame)
    hole = frame['_hole']
    for circle in (hole, *frame['_circles'].values()):
        _circle(space, circle)
    tip, bend, _ = map(Vec2, leader.vertices)
    if not radial_tip(point(hole['center']), hole['radius'], tip, bend):
        raise ValueError('Position LEADER must point radially to the controlled hole')
    for mark, target, _ in frame['_markers']:
        datum_parts(space, mark, target)
    _axes(frame, native)
    return {'dimensionId': FRAME_ID, 'handle': text.dxf.handle, 'value': float(text.dxf.text[1:]),
            'anchor': [anchor.x, anchor.y]}


def check_position(request: dict, space: Modelspace, native: dict) -> int:
    """Only a fully checked position frame contributes a non-hole circle."""
    frame = prepare_position(request)
    if frame is None:
        return 0
    position_reading(frame, space, native)
    return 1
