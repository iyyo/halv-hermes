"""只核对项目通孔 A-A 全剖的复合标注，不生成改图候选。"""

from math import fmod, isfinite, remainder

from ezdxf.lldxf.const import DIM_ANGULAR_3P, DIM_LINEAR
from ezdxf.math import Vec2, Vec3

from cad_flange_candidate import MAX_GROUPS, _geometry, _verified_value
from cad_flange_flatness import section_without_flatness
from cad_flange_position_section import section_without_position
from cad_flange_group_template import (
    EPS, _dimension, _directions, _holes, _layers, _linear_label, _note, _on, _pattern,
)
from cad_flange_single_section import single_section
from cad_group_sections import _cuts, contains_cut
from cad_section import circle_linetype, js_number, material_boundaries


_LAYERS = {
    'CIRCLE': ('OUTLINE', 'HOLES', 'HOLES_EXTRA', 'CENTER'),
    'LINE': ('CUT', 'CENTER', 'DIMENSIONS'),
    'TEXT': ('NOTES',), 'DIMENSION': ('DIMENSIONS',),
    'LWPOLYLINE': ('SECTION', 'CUT'), 'HATCH': ('HATCH',),
}


def _template(doc, space, single):
    if not _layers(doc, single=single) or any(len(layout) for layout in doc.layouts if not layout.is_modelspace):
        return False
    for name, weight in [('SECTION', 50), ('HATCH', 18), ('CUT', 50)]:
        if name not in doc.layers:
            return False
        layer = doc.layers.get(name)
        if layer.color != 7 or layer.dxf.lineweight != weight or layer.dxf.linetype.upper() != 'CONTINUOUS':
            return False
    for entity in space:
        data = entity.dxf
        kind = entity.dxftype()
        if data.layer not in _LAYERS.get(kind, ()) or not _on(doc, entity, data.layer):
            return False
        if kind in ('CIRCLE', 'LINE', 'LWPOLYLINE') and data.thickness:
            return False
        if kind == 'CIRCLE':
            if (not EPS < data.radius <= 5e5 or not all(map(isfinite, data.center)) or data.center.z
                    or doc.entitydb.get(data.handle) is not entity):
                return False
            if data.layer == 'CENTER' and circle_linetype(entity)[1:] != (1, 'CENTER', (20, 12, -3, 2, -3)):
                return False
        if kind == 'LWPOLYLINE' and (len(entity) != (3 if data.layer == 'CUT' else 4)
                                     or data.elevation or entity.has_width or entity.has_arc or not entity.closed):
            return False
        if kind == 'HATCH' and (data.elevation.magnitude or data.pattern_name != 'ANSI31'
                                or len(entity.paths) != 1 or len(getattr(entity.paths[0], 'vertices', ())) != 4):
            return False
    return doc.header['$LTSCALE'] == 1


def _groups(doc, space, notes, front, position_groups):
    circles = list(space.query('CIRCLE'))
    pitches = [c.dxf for c in circles if c.dxf.layer == 'CENTER']
    if not 2 <= len(pitches) <= MAX_GROUPS or len(circles) < 2 + 2 * len(pitches):
        return
    numbers = list(position_groups)
    geometry = _geometry((), [c.dxf for c in circles if c.dxf.layer != 'CENTER'], pitches, True,
                         position_rings=list(position_groups.values()))
    if (not geometry or len(geometry.get('additionalGroups', [])) + 1 != len(pitches)
            or len(notes) < 2 * len(pitches) - 1):
        return
    for key in ('outerHandle', 'boreHandle'):
        outline = doc.entitydb[geometry[key]].dxf
        if outline.layer != 'OUTLINE' or outline.center.magnitude > EPS:
            return
    size = geometry['outerDiameter']
    scale = size / 200
    thickness = -size - front
    groups = [geometry, *geometry['additionalGroups']]
    holes = [c for c in circles if c.dxf.layer in ('HOLES', 'HOLES_EXTRA')]
    if len(holes) != len(circles) - len(pitches) - 2 or not EPS < thickness <= 1e6:
        return
    by_handle = {h['handle']: group for group in groups for h in group['holes']}
    ordered, patterns = [], []
    cursor = 0
    for index in range(len(groups)):
        number = numbers[index] if numbers else index + 1
        # 按项目写入的孔序还原 G1，不能用 PCD 最大的组替代。
        source = by_handle.get(holes[cursor].dxf.handle)
        if not source or source not in groups:
            return
        groups.remove(source)
        group = source.copy()
        candidates = [pitches[index]] if numbers else pitches
        matches = [p for p in candidates if abs(2 * p.radius - group['pitchDiameter']) <= 2 * EPS]
        if len(matches) != 1:
            return
        group['pitchDiameter'] = 2 * matches[0].radius
        count = len(group['holes'])
        row = front / scale - 95 - max(0, index - 1) * (90 + thickness / scale)
        if index:
            label = f"G{number}  {count}×通孔 Ø{js_number(group['holeDiameter'])}"
            if not _note(doc, notes[2 * index - 1], label, row, 5, scale):
                return
        pattern = _pattern(doc, notes[2 * index], group, row - 12 if index else row + 16, scale, not index)
        if not pattern:
            return
        angle, sense, text = pattern
        if not _holes(doc, holes[cursor:cursor + count], group, not index, angle, sense):
            return
        if angle % 360:
            patterns.append((number, angle, sense, text))
        group.update(id=f'g{number}', holeCount=count, startAngleDegrees=angle,
                     direction='clockwise' if sense == '顺时针' else 'counterclockwise')
        ordered.append(group)
        cursor += count
    return geometry, ordered, patterns


def _plane(doc, space, notes, angle, scale, front):
    along = Vec2.from_deg_angle(angle, scale)
    across = along.orthogonal(ccw=False)
    center = list(space.query('LINE[layer=="CENTER"]'))
    marks = list(space.query('LINE[layer=="CUT"]'))
    heads = list(space.query('LWPOLYLINE[layer=="CUT"]'))

    def line(entity, start, end):
        return entity.dxf.start.distance(start) <= EPS and entity.dxf.end.distance(end) <= EPS

    if (len(marks) != 4 or len(heads) != 2 or len(center) < 4
            or not line(center[0], -105 * along, 105 * along)
            or not line(center[1], -105 * across, 105 * across)):
        return False
    for i, sign in enumerate((-1, 1)):
        tip = along * (112 * sign)
        arrow = [tip - 5 * across - 1.6 * along, tip, tip - 5 * across + 1.6 * along]
        x, y = along * (124 * sign / scale)
        if (not line(marks[2 * i], along * (105 * sign), along * (118 * sign))
                or not line(marks[2 * i + 1], tip - 15 * across, tip)
                or len(heads[i]) != 3 or not contains_cut(list(map(Vec2, heads[i].vertices())), arrow)
                or not _note(doc, notes[i], 'A', y - 3, 6, scale, x - 2)):
            return False
    if not _note(doc, notes[2], 'A-A', -167, 6, scale, -6):
        return False
    if angle:
        rotation = ('顺时针' if angle > 0 else '逆时针') + f'旋转 {js_number(abs(angle))}°'
        if not _note(doc, notes[3], rotation, -167, 4, scale, 12):
            return False
    return (_note(doc, notes[-2], '正面', front / scale - 10, 4, scale, -116)
            and _note(doc, notes[-1], '背面', -194, 4, scale, -116))


def _material(space, geometry, groups, front):
    size = geometry['outerDiameter']
    back = -size
    primary = groups[0]
    pitch = primary['pitchDiameter'] / 2
    radius = primary['holeDiameter'] / 2
    axes = [pitch] if primary['holeCount'] % 2 else [-pitch, pitch]
    edges = [-size / 2, -geometry['boreDiameter'] / 2, geometry['boreDiameter'] / 2, size / 2]
    for x in axes:
        edges.extend([x - radius, x + radius])
    recipe = dict(startAngleDegrees=primary['startAngleDegrees'], thickness=back - front, additionalGroups=groups[1:])
    for cut in _cuts(recipe, front):
        edges.extend(path[0][0] for path in cut.paths)
        if cut.centered:
            axes.append(cut.x)
    edges.sort()
    lines = list(space.query('LINE[layer=="CENTER"]'))[2:]
    if len(lines) != len(axes) + 1:
        return False
    for line, x in zip(lines, [0, *sorted(axes)]):
        if (not line.dxf.start.distance((x, front - size / 40)) <= EPS
                or not line.dxf.end.distance((x, back + size / 40)) <= EPS):
            return False
    # 逐个比对实体岛，偏切孔只扣除实际弦宽，不能作为主孔直径的依据。
    for layer in ('SECTION', 'HATCH'):
        loops = list(material_boundaries(space, layer))
        if len(loops) * 2 != len(edges) or any(len(loop) != 4 for loop in loops):
            return False
        for left, right in zip(edges[::2], edges[1::2]):
            path = [(left, front), (right, front), (right, back), (left, back)]
            if right - left <= EPS or sum(contains_cut(loop, path) for loop in loops) != 1:
                return False
    return True


def _diameter(doc, dim, size, prefix, bearing, offset):
    angle = fmod(bearing, 180)
    if angle > 90:
        angle -= 180
    elif angle <= -90:
        angle += 180
    axis = Vec2.from_deg_angle(angle)
    end = axis * (size / 2)
    data = dim.dxf
    return (abs(remainder(data.angle - angle, 360)) <= EPS and data.defpoint2.distance(-end) <= EPS
            and data.defpoint3.distance(end) <= EPS and data.defpoint.distance(axis.orthogonal() * offset - end) <= EPS
            and _linear_label(doc, dim, size, prefix))


def confirm_section_labels(doc, report):
    """全图校验完成前不改动任何尺寸行。"""
    if (doc.units != 4 or report.get('incomplete') or report.get('viewMatchesIncomplete')
            or report.get('conflictCount') or report.get('titleEvidence', {}).get('incomplete')):
        return
    space = doc.modelspace()
    if not 0 < len(space) <= 2000 or 'CUT' not in doc.layers:
        return
    rows = {r['handle']: r for r in report['dimensions'] if not r['insertPath']}
    dims = [d for d in space.query('DIMENSION') if d.dimtype == DIM_LINEAR]
    angles = [d for d in space.query('DIMENSION') if d.dimtype == DIM_ANGULAR_3P]
    single = len(dims) == 5
    if (not 5 <= len(dims) <= 3 + 2 * MAX_GROUPS or len(dims) % 2 != 1 or len(rows) != len(dims) + len(angles)
            or len(rows) != len(report['dimensions']) or len(space.query('DIMENSION')) != len(rows)):
        return
    position_top = 0
    position_groups = {}
    try:
        if space.query('CIRCLE[layer=="DIMENSIONS"]'):
            space, position_top, position_groups = section_without_position(space, dims)
        if space.query('LEADER'):
            space = section_without_flatness(space, dims[4])
    except ValueError:
        return
    if not _template(doc, space, single):
        return
    for dim in dims:
        row = rows.get(dim.dxf.handle)
        if (not row or len(row['labels']) != 1 or row['linearFactor'] != 1
                or row.get('sourceCircle') or row.get('sourceEdges')
                or not all(dim.dxf.hasattr(k) for k in ('defpoint', 'defpoint2', 'defpoint3'))):
            return
    if any(rows[dims[i].dxf.handle]['status'] != '一致' for i in (0, 1, 4)):
        return
    notes = list(space.query('TEXT'))
    start = 6 if len(notes) > 3 and '旋转' in notes[3].dxf.text else 5
    group_note_count = 0 if single else len(dims) - 4
    if len(notes) < start + group_note_count:
        return
    thickness = dims[4].dxf
    front = thickness.defpoint2.y
    if single:
        result = single_section(doc, space, notes[start:], front)
    else:
        result = _groups(doc, space, notes[start:], front, position_groups)
    if not result:
        return
    geometry, groups, patterns = result
    size = geometry['outerDiameter']
    scale = size / 200
    angle = fmod(groups[0]['startAngleDegrees'], 360)
    if (len(dims) != 3 + 2 * len(groups) or start != (6 if angle else 5)
            or not _plane(doc, space, notes[:start], angle, scale, front)
            or not _material(space, geometry, groups, front)):
        return
    depth = rows[thickness.handle]['labels'][0]['value']
    if (not depth or abs(depth + size + front) > EPS or thickness.angle != 90
            or not thickness.defpoint2.distance((-size / 2, front)) <= EPS
            or not thickness.defpoint3.distance((-size / 2, -size)) <= EPS
            or not thickness.defpoint.distance((-120 * scale, front)) <= EPS
            or not _linear_label(doc, dims[4], depth, '')
            or not _diameter(doc, dims[0], size, 'Ø', angle, 138 * scale)
            or not _dimension(doc, dims[1], geometry['boreDiameter'], 'Ø', front - 36 * scale, y=front)):
        return
    top = max(size * 0.75, position_top)
    pending = []
    pairs = dims[2:4] + dims[5:]
    for i, group in enumerate(groups):
        pitch, hole = pairs[2 * i:2 * i + 2]
        pcd, diameter = group['pitchDiameter'], group['holeDiameter']
        if not i:
            if not _diameter(doc, pitch, pcd, 'PCD Ø', angle, 118 * scale):
                return
            x, y, height = pcd / 2, front, front - 17 * scale
        else:
            if not _dimension(doc, pitch, pcd, 'PCD Ø', (145 + 24 * (i - 1)) * scale, vertical=True):
                return
            x, y = Vec2.from_deg_angle(group['startAngleDegrees'], pcd / 2)
            height = y + (-1 if y < 0 else 1) * (diameter / 2 + 14 * scale)
            top = max(top, height)
        if not _dimension(doc, hole, diameter, f"{group['holeCount']}×Ø", height, x=x, y=y):
            return
        centers = [doc.entitydb[h['handle']].dxf.center for h in group['holes']]
        for dim, value in ((pitch, pcd), (hole, diameter)):
            row = rows[dim.dxf.handle]
            if row['status'] != '待核' or row['labels'][0]['value'] is not None:
                return
            if (i or dim is pitch) and _verified_value(doc, row, [], group, Vec3(), centers) is None:
                return
            pending.append((row, value))
    rays = list(space.query('LINE[layer=="DIMENSIONS"]'))
    if not _directions(doc, report, size, top, patterns, notes[start + group_note_count:], rays, angles):
        return
    for row, value in pending:
        row['labels'][0]['value'] = value
        row['status'] = '一致'
        row['verifiedSectionLabel'] = True
