"""仅为可完整复核的项目多组端视图放行 HOLES 与 HOLES_EXTRA 混层。"""

from math import asin, degrees, dist, fmod, isfinite, remainder
import re

from ezdxf.document import Drawing
from ezdxf.lldxf.const import DIM_LINEAR
from ezdxf.math import Vec2, Vec3

from cad_angular import check_angular, in_sector
from cad_external_views import _visible
from cad_flange_direction import _angle_matches
from cad_flange_pattern import _sector
from cad_section import dimension_label, js_number


EPS = 1e-7
_WEIGHTS = {'OUTLINE': 50, 'HOLES': 50, 'HOLES_EXTRA': 50, 'CENTER': 18, 'DIMENSIONS': 25, 'NOTES': 25}


def _layers(doc, *, single=False):
    for name, weight in _WEIGHTS.items():
        if single and name == 'HOLES_EXTRA':
            continue
        if name not in doc.layers:
            return False
        layer = doc.layers.get(name)
        style = 'CENTER' if name == 'CENTER' else 'CONTINUOUS'
        if layer.color != 7 or layer.dxf.lineweight != weight or layer.dxf.linetype.upper() != style:
            return False
    return True


def _on(doc, entity, layer):
    data = entity.dxf
    return (_visible(doc, entity) and data.layer == layer and data.linetype.upper() == 'BYLAYER'
            and data.extrusion == (0, 0, 1))


def _note(doc, entity, text, row, height, scale, x=-100):
    data = entity.dxf
    return (_on(doc, entity, 'NOTES') and data.text == text and data.rotation == 0
            and data.halign == data.valign == 0 and data.text_generation_flag == 0
            and data.width == 1 and data.oblique == 0 and not data.thickness
            and abs(data.height - height * scale) <= EPS
            and dist(data.insert, (x * scale, row * scale, 0)) <= EPS)


def _pattern(doc, entity, group, row, scale, primary):
    count = len(group['holes'])
    prefix = f'G1  {count} 孔，' if primary else ''
    pitch = js_number(group['pitchDiameter'])
    text = entity.dxf.text
    match = re.fullmatch(re.escape(f'{prefix}分度圆 Ø{pitch}，首孔 ') +
                         r'(-?[0-9]{1,3}(?:\.[0-9]+)?(?:e-[0-9]+)?)°，(逆时针|顺时针)均布', text)
    if not match or not _note(doc, entity, text, row, 4, scale):
        return None
    bearing = float(match[1])
    canonical = ('-' if bearing < 0 else '') + js_number(abs(bearing)) if bearing else '0'
    if abs(bearing) > 360 or canonical != match[1]:
        return None
    return bearing, match[2], canonical


def _dimension(doc, dim, size, prefix, offset, *, vertical=False, x=0, y=0):
    data = dim.dxf
    if not _on(doc, dim, 'DIMENSIONS') or dim.dimtype != DIM_LINEAR or data.angle != (90 if vertical else 0):
        return False
    half = size / 2
    if vertical:
        points = ((0, -half, 0), (0, half, 0), (offset, -half, 0))
    else:
        points = ((x - half, y, 0), (x + half, y, 0), (x - half, offset, 0))
    actual = (data.defpoint2, data.defpoint3, data.defpoint)
    if not all(dist(a, b) <= EPS for a, b in zip(actual, points)):
        return False
    return _linear_label(doc, dim, size, prefix)


def _linear_label(doc, dim, size, prefix):
    data = dim.dxf
    readings = (data.get('actual_measurement'), dim.get_measurement())
    if not all(v is not None and isfinite(v) and abs(v - size) <= 1e-8 for v in readings):
        return False
    if dim.override().get('dimlfac', 1) != 1:
        return False
    text, post, labels, precision = dimension_label(dim)
    expected = prefix + js_number(size)
    if (text != '<>' or post != prefix + '<>' or labels != (expected,)
            or not 6 <= precision[0] <= 8 or precision[1:] != (46, 8, 0)):
        return False
    label, = dim.get_geometry_block().query('TEXT MTEXT')
    return _on(doc, label, 'DIMENSIONS') and label.plain_text() == expected


def _holes(doc, entities, group, primary, bearing, direction):
    # 项目按排孔顺序写入模型空间。按角度排序后的候选本身不能证明顺逆方向。
    count = len(group['holes'])
    handles = {hole['handle'] for hole in group['holes']}
    layer = 'HOLES' if primary else 'HOLES_EXTRA'
    sign = -1 if direction == '顺时针' else 1
    for index, hole in enumerate(entities):
        point = Vec3.from_deg_angle(bearing + sign * index * 360 / count, group['pitchDiameter'] / 2)
        if (hole.dxf.handle not in handles or not _on(doc, hole, layer)
                or not dist(hole.dxf.center, point) <= EPS):
            return False
    return len(entities) == count


def _visible_arcs(doc, dim, center, size, signed):
    arcs = list(dim.get_geometry_block().query('ARC'))
    radius = size * 0.12
    arrow = 3 * size * 0.018 / 4
    if not abs(dim.override().get('dimasz', 0) - arrow) <= EPS:
        return False
    gap = degrees(arrow / radius)
    start, end = sorted((0, signed))
    if len(arcs) not in (1, 3):
        return False
    # 外置箭头保留完整主弧和两段独立延伸弧。
    expected = [(start, end), (start - 2 * gap, start - gap), (end + gap, end + 2 * gap)]
    for arc in arcs:
        data = arc.dxf
        if (not _on(doc, arc, 'DIMENSIONS') or data.thickness or not dist(data.center, center) <= EPS
                or not abs(data.radius - radius) <= EPS or not all(map(isfinite, (data.start_angle, data.end_angle)))):
            return False
        if len(arcs) == 1:
            # 内置箭头按弦长或弧长留角，同一主弧的两端必须使用同一算法。
            chord_gap = degrees(2 * asin(arrow / (2 * radius)))
            return any(end - start > 2 * offset
                       and abs(remainder(data.start_angle - (start + offset), 360)) <= EPS
                       and abs(remainder(data.end_angle - (end - offset), 360)) <= EPS
                       for offset in (chord_gap, gap))
        for pair in expected:
            if (abs(remainder(data.start_angle - pair[0], 360)) <= EPS
                    and abs(remainder(data.end_angle - pair[1], 360)) <= EPS):
                expected.remove(pair)
                break
        else:
            return False
    return not expected


def _diagram(doc, report, center, size, signed, lines, dim):
    zero = center + Vec3(size * 0.15, 0)
    first = center + Vec3.from_deg_angle(signed, size * 0.15)
    for line, end in zip(lines, (zero, first)):
        if (not _on(doc, line, 'DIMENSIONS') or line.dxf.thickness
                or not dist(line.dxf.start, center) <= EPS or not dist(line.dxf.end, end) <= EPS):
            return False
    if not _on(doc, dim, 'DIMENSIONS') or not _angle_matches(doc, dim, report, center, zero, first, signed):
        return False
    # CAD 重排文字时可移动弧上定义点，仍须在同一小扇区且弧半径不变。
    data = dim.dxf
    if (not abs(data.defpoint.z) <= EPS or not abs(dist(data.defpoint, center) - size * 0.12) <= EPS
            or not in_sector(Vec2(center), Vec2(data.defpoint2), Vec2(data.defpoint3), Vec2(data.defpoint))):
        return False
    try:
        check_angular(dim, {'expected': round(abs(signed), 8), 'height': size * 0.018})
    except ValueError:
        return False
    label, = dim.get_geometry_block().query('TEXT MTEXT')
    return _on(doc, label, 'DIMENSIONS') and _visible_arcs(doc, dim, center, size, signed)


def _directions(doc, report, size, top, patterns, notes, lines, angles):
    if len(notes) != len(patterns) or len(lines) != 2 * len(angles):
        return False
    index = 0
    for slot, (number, bearing, sense, text) in enumerate(patterns):
        row = slot // 2
        paired = len(patterns) > row * 2 + 1
        x = (0.32 if slot % 2 else -0.32) * size if paired else 0
        y = top + (0.28 + row * 0.5) * size
        statement = f'G{number} 首孔 {text}°（+X 起算）{sense}排孔'
        height = min(size * 0.018, size * 0.52 / len(statement))
        if not _note(doc, notes[slot], statement, y + size * 0.2, height, 1, x - size * 0.2):
            return False
        signed = _sector(bearing)
        if signed is None:
            continue
        rays = lines[2 * index:2 * index + 2]
        if index >= len(angles) or not _diagram(doc, report, Vec3(x, y), size, signed, rays, angles[index]):
            return False
        index += 1
    return index == len(angles)


def valid_group_template(doc: Drawing, candidate: dict, report: dict) -> bool:
    """按项目出图次序逐组复核。只有整图通过才将原组号映射到 PCD 降序。"""
    if candidate['insertPath'] or not candidate.get('additionalGroups') or not _layers(doc):
        return False
    space = doc.modelspace()
    groups = [candidate, *candidate['additionalGroups']]
    count = len(groups)
    notes = list(space.query('TEXT'))
    dimensions = [dim for dim in space.query('DIMENSION') if dim.dimtype == DIM_LINEAR]
    angles = [dim for dim in space.query('DIMENSION') if dim.dimtype == 5]
    lines = list(space.query('LINE'))
    circles = list(space.query('CIRCLE'))
    if (len(space) != len(notes) + len(dimensions) + len(circles) + len(angles) + len(lines)
            or len(notes) < 2 * count - 1
            or len(dimensions) != 2 * count + 2 or len(circles) != 2 + count + sum(len(g['holes']) for g in groups)):
        return False
    for key in ('outerHandle', 'boreHandle'):
        outline = doc.entitydb[candidate[key]]
        if not _on(doc, outline, 'OUTLINE') or not outline.dxf.center.magnitude <= EPS:
            return False
    pitches = [c for c in circles if c.dxf.layer == 'CENTER']
    if len(pitches) != count or not all(_on(doc, circle, 'CENTER') for circle in pitches):
        return False
    outer, bore = candidate['outerDiameter'], candidate['boreDiameter']
    scale = outer / 200
    if (not _dimension(doc, dimensions[0], outer, 'Ø', 117 * scale)
            or not _dimension(doc, dimensions[1], bore, 'Ø', bore / 4, vertical=True)):
        return False
    holes = [c for c in circles if c.dxf.layer in ('HOLES', 'HOLES_EXTRA')]
    by_handle = {hole['handle']: i for i, group in enumerate(groups) for hole in group['holes']}
    order = [0] * count
    verified_pitches = {}
    selections = {}
    patterns = []
    top = outer * 0.75
    cursor = 0
    for index in range(count):
        if cursor >= len(holes):
            return False
        position = by_handle.get(holes[cursor].dxf.handle)
        if position is None or order[position]:
            return False
        order[position] = index + 1
        group = groups[position]
        # 用已唯一核对的 CENTER 圆消除斜向孔心投影的浮点尾差。
        matched = [c.dxf.radius * 2 for c in pitches if abs(c.dxf.radius * 2 - group['pitchDiameter']) <= 2 * EPS]
        if len(matched) != 1:
            return False
        group = {**group, 'pitchDiameter': matched[0]}
        verified_pitches[position] = matched[0]
        primary = index == 0
        number = len(group['holes'])
        diameter, pitch = group['holeDiameter'], group['pitchDiameter']
        row = -225 - 90 * (index - 1)
        if not primary:
            label = f'G{index + 1}  {number}×通孔 Ø{js_number(diameter)}'
            if not _note(doc, notes[2 * index - 1], label, row, 5, scale):
                return False
        pattern = _pattern(doc, notes[2 * index], group, -209 if primary else row - 12, scale, primary)
        if not pattern:
            return False
        bearing, direction, text = pattern
        if not _holes(doc, holes[cursor:cursor + number], group, primary, bearing, direction):
            return False
        # 首孔取已逐孔核对的原始排孔序列，候选的角度排序可能改变首项。
        selections[position] = {
            'firstHandle': holes[cursor].dxf.handle,
            'direction': 'clockwise' if direction == '顺时针' else 'counterclockwise',
        }
        if bearing % 360:
            patterns.append((index + 1, bearing, direction, text))
        cursor += number
        pcd, hole = dimensions[2 * index + 2:2 * index + 4]
        offset = (-117 if primary else 145 + 24 * (index - 1)) * scale
        x, y = Vec2.from_deg_angle(fmod(bearing, 360), pitch / 2)
        height = y + (diameter if primary else (-1 if y < 0 else 1) * (diameter / 2 + 14 * scale))
        top = max(top, height)
        if (not _dimension(doc, pcd, pitch, 'PCD Ø', offset, vertical=not primary)
                or not _dimension(doc, hole, diameter, f'{number}×Ø', height, x=x, y=y)):
            return False
    if not _directions(doc, report, outer, top, patterns, notes[2 * count - 1:], lines, angles):
        return False
    for position, diameter in verified_pitches.items():
        groups[position]['pitchDiameter'] = diameter
        groups[position]['verifiedSelection'] = selections[position]
    if order != list(range(1, count + 1)):
        candidate['sourceOrder'] = order
    return True
