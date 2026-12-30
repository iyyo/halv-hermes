"""Recognize a complete native position callout before checking unlinked A-A dimensions."""

import re

from ezdxf.layouts import Modelspace
from ezdxf.math import Vec2, Vec3
from ezdxf.query import EntityQuery

from cad_flange_callout import check_leader, on_face, positive
from cad_flange_position_readback import axis_endpoint, datum_parts, frame_parts, group_note, radial_tip
from cad_group_sections import EPS
from cad_section import js_number


def _frame(space: Modelspace, scale: float) -> dict:
    symbol, = space.query('CIRCLE[layer=="DIMENSIONS"]')
    height = 8 * scale
    if not positive(height):
        raise ValueError('Invalid position scale')
    x, y = Vec2(symbol.dxf.center) - Vec2(height / 2, height / 2)
    texts = [text for text in space.query('TEXT[layer=="DIMENSIONS"]')
             if (text.dxf.text.startswith('Ø') or text.dxf.style.upper() == 'STANDARD')
             and text.get_placement()[1].x > x + height and abs(text.get_placement()[1].y - y - height / 2) <= EPS]
    texts.sort(key=lambda text: text.get_placement()[1].x)
    if not 2 <= len(texts) <= 4:
        raise ValueError('Invalid position cell count')
    value = texts[0].dxf.text
    if not re.fullmatch(r'Ø[0-9]{1,7}(?:\.[0-9]{1,6})?', value):
        raise ValueError('Invalid position diameter cell')
    tolerance = float(value[1:])
    if not positive(tolerance) or value != 'Ø' + js_number(tolerance):
        raise ValueError('Noncanonical position diameter')
    cells = [dict(symbol='position', width=height), dict(value=value, width=max(2 * height, len(value) * height * .65))]
    labels = [text.dxf.text for text in texts[1:]]
    # The project template emits the boxed identifiers in the declared order.
    boxes = [t.dxf.text for t in space.query('TEXT[layer=="DIMENSIONS"]')
             if t.dxf.style.upper() == 'CADSYMBOLS' and re.fullmatch('[A-Z]{1,2}', t.dxf.text)]
    if labels != boxes or len(set(labels)) != len(labels):
        raise ValueError('Invalid position datum cells')
    cells.extend(dict(datum=label, width=max(height, len(label) * height * .65)) for label in labels)
    return dict(insert=(x, y), height=height, cells=cells)


def _patterns(space: Modelspace, dims: list) -> dict:
    """Equal PCDs need the written hole sequence, group counts and separate pitch dimensions."""
    primary = [c.dxf for c in space.query('CIRCLE[layer=="HOLES"]')]
    extra = [c.dxf for c in space.query('CIRCLE[layer=="HOLES_EXTRA"]')]
    groups = {1: primary}
    cursor = 0
    for text in space.query('TEXT[layer=="NOTES"]'):
        match = re.match(r'G([1-9]\d{0,5})  ([1-9]\d{0,3})×通孔 Ø', text.dxf.text)
        if match:
            number, count = map(int, match.groups())
            if number in groups or cursor + count > len(extra):
                raise ValueError('Ambiguous position group note')
            groups[number] = extra[cursor:cursor + count]
            cursor += count
    pitches = space.query('CIRCLE[layer=="CENTER"]')
    if not primary or cursor != len(extra) or len(pitches) != len(groups) or len(dims) != 3 + 2 * len(groups):
        raise ValueError('Missing position pattern geometry')
    pairs = dims[2:4] + dims[5:]
    patterns = {}
    for (number, holes), circle, pitch_dim, hole_dim in zip(groups.items(), pitches, pairs[::2], pairs[1::2]):
        pitch, radius = pitch_dim.get_measurement() / 2, hole_dim.get_measurement() / 2
        if (circle.dxf.center.magnitude > EPS or abs(circle.dxf.radius - pitch) > EPS
                or any(abs(c.center.magnitude - pitch) > EPS or abs(c.radius - radius) > EPS for c in holes)):
            raise ValueError('Wrong position pitch circle or diameter')
        patterns[number] = (circle.dxf.radius, holes)
    return patterns


def _leader(space: Modelspace, frame: dict, scale: float, dims: list) -> tuple:
    x, y = frame['insert']
    end = Vec2(x, y + frame['height'] / 2)
    leader, = [line for line in space.query('LEADER') if line.vertices and Vec3(line.vertices[-1]).distance(end) <= EPS]
    tip, bend, _ = map(Vec2, leader.vertices)
    check_leader(leader, tip, bend, end, 4 * scale)
    note, = [t for t in space.query('TEXT[layer=="NOTES"]') if re.fullmatch(r'G[1-9]\d{0,5}  [1-9]\d{0,3} 孔', t.dxf.text)]
    group, count, _ = note.dxf.text.split()
    group_note(space, dict(text=note.dxf.text, height=4 * scale, insert=(x, end.y + 6 * scale)))
    patterns = _patterns(space, dims)
    controlled = int(group[1:])
    if controlled not in patterns:
        raise ValueError('Missing controlled position group')
    axes = [('axis', dim) for dim in dims[:2]]
    for (number, (_, holes)), hole_dim in zip(patterns.items(), [dims[3], *dims[6::2]]):
        if number == controlled:
            if len(holes) != int(count) or sum(radial_tip(Vec2(c.center), c.radius, tip, bend) for c in holes) != 1:
                raise ValueError('Position LEADER misses the indicated pattern')
        elif len(holes) == 1:
            axes.append(('hole', hole_dim))
    return leader, note, patterns, axes


def _target(space: Modelspace, mark: dict, thickness, axes: list) -> tuple:
    tip, base = Vec2(mark['point']), Vec2(mark['base'])
    front, back = sorted((thickness.dxf.defpoint2.y, thickness.dxf.defpoint3.y))
    for side in (front, back):
        if abs(tip.y - side) > EPS or (base.y - side) * (side - (front + back) / 2) <= 0:
            continue
        for poly in space.query('LWPOLYLINE[layer=="SECTION"]'):
            vertices = [tuple(Vec2(p)) for p in poly.vertices()]
            for index, vertex in enumerate(vertices):
                if on_face(tip, Vec2(vertices[index - 1]), Vec2(vertex), side):
                    mark['edgeIndex'] = (index - 1) % len(vertices)
                    return 'face', dict(type='polyline', closed=True, points=vertices)
    role, = [role for role, dim in axes if axis_endpoint(dim, tip, base)]
    extension, = [e for e in space.query('LINE[layer=="DIMENSIONS"]')
                  if e.dxf.start.lerp(e.dxf.end).distance(tip) <= EPS]
    return role, dict(type='line', start=tuple(Vec2(extension.dxf.start)), end=tuple(Vec2(extension.dxf.end)))


def _marker(space: Modelspace, label: str, thickness, axes: list) -> tuple:
    text, = [t for t in space.query('TEXT[layer=="DIMENSIONS"]')
             if t.dxf.style.upper() == 'CADSYMBOLS' and t.dxf.text == label]
    base, height = Vec2(text.get_placement()[1]), text.dxf.height
    tips = []
    for triangle in space.query('LWPOLYLINE[layer=="DIMENSIONS"]'):
        if len(triangle) != 3:
            continue
        a, b, apex = map(Vec2, triangle.vertices())
        tip = a.lerp(b)
        delta = base - tip
        if (delta.magnitude > EPS and (tip + delta.normalize(height)).distance(apex) <= EPS
                and abs(a.distance(b) - 1.2 * height) <= EPS):
            tips.append(tip)
    tip, = tips
    mark = dict(id='position-datum-' + label, layer='DIMENSIONS', datum=label,
                base=tuple(base), point=tuple(tip), height=height)
    role, target = _target(space, mark, thickness, axes)
    return role, datum_parts(space, mark, target), max(tip.y, base.y + height)


def section_without_position(space: Modelspace, dims: list) -> tuple[EntityQuery, float, dict]:
    """Remove only verified parts. The remaining rays still have to match the first-hole diagrams."""
    scale = -max(dims[4].dxf.defpoint2.y, dims[4].dxf.defpoint3.y) / 200
    frame = _frame(space, scale)
    parts, _, _ = frame_parts(space, frame)
    leader, note, patterns, axes = _leader(space, frame, scale, dims)
    parts.extend((leader, note))
    top = frame['insert'][1] + frame['height']
    roles = set()
    for cell in frame['cells'][2:]:
        role, markers, high = _marker(space, cell['datum'], dims[4], axes)
        if role in roles:
            raise ValueError('Duplicate position datum role')
        roles.add(role)
        parts.extend(markers)
        top = max(top, high)
    return EntityQuery(e for e in space if e not in parts), top, patterns
