"""同一布局内按完整实例路径、图面高程和字段证据配对匿名外框与贴角图签。"""

from collections import Counter, defaultdict
from dataclasses import replace
from math import acos, asin, cos, isfinite, pi, radians, sin, tan, tau
import re

from ezdxf.lldxf.encoding import decode_dxf_unicode
from ezdxf.math import Vec2, bulge_to_arc
from ezdxf.math.clipping import ClippingRect2d

from cad_external_frame import (
    Frame, MAX_EDGES, MAX_RECTANGLES, MAX_VERTICES, _border, _inside,
    _line_borders, _point, _polyline, _rectangles,
)
from cad_external_outline import Outline
from cad_external_transform import planar_ref
from cad_external_views import _continuous, _visible
from cad_precision_title import MAX_TITLES, TitleScan, _field, _VALUE, collect_titles


def segment(entity, matrix):
    dxf = entity.dxf
    bulge = 0.
    if entity.dxftype() == 'ARC':
        sweep = (dxf.end_angle - dxf.start_angle) % 360
        if (dxf.extrusion != (0, 0, 1) or not isfinite(dxf.radius) or dxf.radius <= 0
                or not 0 < sweep < 360):
            return None
        start, end = entity.start_point, entity.end_point
        bulge = tan(radians(sweep) / 4)
    else:
        start, end = dxf.start, dxf.end
    a, b = _point(start, matrix), _point(end, matrix)
    if a == b or a[2] != b[2]:
        return None
    return a[2], (a[:2], b[:2], int(dxf.handle, 16), bulge)


def _arc_crosses(a, b, bulge, box):
    # 按四条边所在直线的交点切分圆弧，开区间中点判断是否穿过图签内部，排除外切。
    center, start, end, radius = bulge_to_arc(Vec2(a), Vec2(b), bulge)
    span = (end - start) % tau
    angles = []
    for x in box[::2]:
        ratio = (x - center.x) / radius
        if abs(ratio) <= 1:
            angles.extend((acos(ratio), -acos(ratio)))
    for y in box[1::2]:
        ratio = (y - center.y) / radius
        if abs(ratio) <= 1:
            angles.extend((asin(ratio), pi - asin(ratio)))
    cuts = sorted({0., span, *(min(span, (angle - start) % tau) for angle in angles)})
    for left, right in zip(cuts, cuts[1:]):
        angle = start + (left + right) / 2
        if (box[0] < center.x + radius * cos(angle) < box[2]
                and box[1] < center.y + radius * sin(angle) < box[3]):
            return True
    return False


def title_overlap(box, frame):
    if not frame.outlines:
        return _inside(box, frame.bounds)
    left, bottom, right, top = box
    x, y, u, v = frame.bounds
    if right <= x or left >= u or top <= y or bottom >= v:
        return False
    outline, = frame.outlines
    if outline.contains(((left + right) / 2, (bottom + top) / 2)):
        return True
    clip = ClippingRect2d(Vec2(box[:2]), Vec2(box[2:]))
    points = outline.points
    bulges = getattr(outline, 'bulges', (0,) * len(points))
    for a, b, bulge in zip(points, points[1:] + points[:1], bulges):
        if bulge:
            if _arc_crosses(a, b, bulge, box):
                return True
            continue
        for start, end in clip.clip_line(Vec2(a), Vec2(b)):
            mid = start.lerp(end)
            if left < mid.x < right and bottom < mid.y < top:
                return True
    return False


def rotated_frames(angle, items, bind_titles):
    def rotate(point):
        return Vec2(point).rotate_deg(angle)

    def bounds(box):
        return Outline.rectangle(box).mapped(rotate).bounds

    titles = [frame for role, frame in items if role == 'title']
    used = set()
    for role, frame in items:
        if role != 'frame':
            continue
        outline = frame.outlines[0].mapped(rotate)
        reserved = set(frame.reserved)
        for title in titles:
            if title.z == frame.z and title_overlap(title.bounds, frame):
                used.add(title)
                if bind_titles:
                    reserved.add(title.bounds)
        yield 'frame', replace(frame, bounds=outline.bounds, outlines=(outline,),
                               reserved=tuple(bounds(box) for box in reserved))
    if not bind_titles:
        for title in titles:
            if title in used:
                yield 'title', replace(title, bounds=bounds(title.bounds))


def _corner(title, border):
    left, bottom, right, top = title.bounds
    x, y, u, v = border.bounds
    if not ((left == x or right == u) and (bottom == y or top == v)
            and _inside(title.bounds, border.bounds)):
        return False
    width = (right - left) / (u - x)
    height = (top - bottom) / (v - y)
    if max(width, height) > 0.7 or width * height > 0.2:
        return False
    return not border.outlines or border.outlines[0].contains_outline(Outline.rectangle(title.bounds))


def _evidence(title, rows):
    left, bottom, right, top = title.bounds
    fields = set()
    indices = []
    owners = defaultdict(set)
    for index, row in enumerate(rows):
        x, y = row['point']
        if left < x < right and bottom < y < top:
            fields.add((row['field'], row['value']))
            path = row['path']
            if path[:len(title.path)] != title.path:
                continue
            indices.append(index)
            owners[row['field']].add(path)
    if len(fields) != 2 or set(owners) != {'number', 'revision'}:
        return []
    # 多个不同子实例提供同一字段时，即便字面值相同也不能确定归属。
    if any(len(paths) != 1 for paths in owners.values()):
        return []
    if not title.path:
        # 布局直绘的矩形没有共同的图签父块，不能拼接无关的两个 INSERT。
        branches = {rows[i]['path'][0] for i in indices if rows[i]['path']}
        if len(branches) > 1:
            return []
    return indices


def _pairs(borders, rectangles, rows):
    # 先排除图签内部的单元格，避免小格绕过整个图签中的字段冲突。
    candidates = {}
    evidence = {t: _evidence(t, rows) for t in rectangles}
    if not any(evidence.values()):
        return
    checks = 0
    for border in borders:
        boxes = [t for t in rectangles if _corner(t, border)]
        checks += len(boxes) ** 2
        if checks > MAX_RECTANGLES ** 2:
            return
        valid = []
        for title in boxes:
            if not evidence[title]:
                continue
            if any(title != other and _inside(title.bounds, other.bounds) for other in boxes):
                continue
            valid.append(title)
        if valid:
            candidates[border] = valid
    used = {t for boxes in candidates.values() for t in boxes}
    candidates = {b: boxes for b, boxes in candidates.items()
                  if not any(_inside(b.bounds, t.bounds) for t in used)}
    # 两个相互覆盖的图签也可能引用同一个字段，即使矩形之间没有包含关系。
    counts = Counter(i for boxes in candidates.values() for title in boxes for i in evidence[title])
    for border, boxes in candidates.items():
        if len(boxes) != 1:
            continue
        title, = boxes
        if all(counts[i] == 1 for i in evidence[title]):
            yield border, title


def _loops(lines):
    # 图签与外框的两条边可能重叠。合并共线段前先保留原始四边闭环。
    spans = {(flat, fixed, a, b): handle for (flat, fixed), edges in lines.items()
             for a, b, handle in edges}
    tops = defaultdict(list)
    for flat, fixed, a, b in spans:
        if not flat:
            tops[fixed, a].append(b)
    checks = 0
    for (flat, y, x, u), handle in spans.items():
        if not flat:
            continue
        for v in tops[x, y]:
            checks += 1
            if checks > MAX_EDGES:
                raise ValueError('匿名图框边组合超限')
            if (False, u, y, v) in spans and (True, v, x, u) in spans:
                first = min(handle, spans[False, x, y, v], spans[False, u, y, v], spans[True, v, x, u])
                yield (x, y, u, v), format(first, 'X')
    yield from _rectangles(lines, True)


class AnonymousFrames:
    def __init__(self, doc, path, matrix, ref):
        self.can_border = not path or re.fullmatch(r'\*U[0-9]+', ref.dxf.name, re.I) is not None
        self.enabled = all(planar_ref(doc, path[:i]) for i in range(1, len(path) + 1))
        self.doc = doc
        self.path = path
        self.matrix = matrix
        self.scan = TitleScan()
        self.entities = []
        self.edges = 0

    def text(self, entity, matrix):
        if self.scan.incomplete or not _visible(self.doc, entity):
            return
        kind = entity.dxftype()
        if entity.dxf.extrusion != (0, 0, 1) or (kind == 'ATTDEF' and not entity.is_const):
            return
        if kind in ('ATTRIB', 'ATTDEF') and entity.is_invisible:
            return
        if len(entity.text if kind == 'MTEXT' else entity.dxf.text) > 4096:
            self.scan.incomplete = True
            return
        text = decode_dxf_unicode(entity.plain_text()).strip()
        field = _field(decode_dxf_unicode(entity.dxf.tag)) if kind in ('ATTRIB', 'ATTDEF') else None
        before = len(self.scan.rows)
        if field and _VALUE.fullmatch(text):
            self.scan.add(field, text, {})
        else:
            collect_titles(self.scan, text, {})
        if len(self.scan.rows) == before:
            return
        # ATTRIB 的定位点已经在父空间，调用方只传父级矩阵。
        point = entity.dxf.insert if kind == 'MTEXT' else entity.get_placement()[1]
        x, y, z = _point(point, matrix)
        for row in self.scan.rows[before:]:
            row.update(point=(x, y), z=z, path=self.path, handle=entity.dxf.handle)

    def add(self, entity, layer, role):
        if self.scan.incomplete:
            return
        single = entity.dxftype() in ('LINE', 'ARC')
        if not single and not entity.is_closed:
            return
        self.edges += 1 if single else len(entity)
        if self.edges > MAX_EDGES:
            self.scan.incomplete = True
        else:
            self.entities.append((entity, layer.casefold(), role))

    def _geometry(self, planes):
        groups = defaultdict(lambda: defaultdict(list))
        segments = defaultdict(list)
        for entity, layer, role in self.entities:
            handle = entity.dxf.handle
            if not _continuous(self.doc, entity):
                continue
            if entity.dxftype() not in ('LINE', 'ARC'):
                if len(entity) > MAX_VERTICES:
                    continue
                poly = _polyline(entity, self.matrix)
                if poly and poly[1] in planes:
                    border = _border(handle, self.path, *poly)
                    if border:
                        yield border, role
                continue
            edge = segment(entity, self.matrix)
            if not edge or edge[0] not in planes:
                continue
            z, data = edge
            if self.can_border and not role:
                segments[layer, z].append(data)
            (x, y), (u, v), _, bulge = data
            if bulge or (x != u and y != v):
                continue
            flat = y == v
            a, b = (x, u) if flat else (y, v)
            lines = groups[layer, z, role]
            lines[flat, y if flat else x].append((min(a, b), max(a, b), int(handle, 16)))
        for (_, z, role), lines in groups.items():
            for bounds, handle in dict(_loops(lines)).items():
                yield Frame(handle, self.path, bounds, z), role
        for (_, z), edges in segments.items():
            if any(edge[3] for edge in edges):
                for frame in _line_borders(edges, self.path, z):
                    if hasattr(frame.outlines[0], 'bulges'):
                        yield frame, None


def layout_pairs(instances):
    # 遍历完整后才判断唯一性，后出现的子块也可能提供矛盾值。
    if any(space.scan.incomplete for space in instances) or sum(s.edges for s in instances) > MAX_EDGES:
        return
    if sum(len(space.scan.rows) for space in instances) >= MAX_TITLES:
        return
    planes = defaultdict(list)
    for space in instances:
        for row in space.scan.rows:
            planes[row['z']].append(row)
    complete = {z for z, rows in planes.items() if len({r['field'] for r in rows}) == 2}
    if not complete:
        return
    borders = defaultdict(list)
    rectangles = defaultdict(list)
    count = 0
    for space in instances:
        for frame, role in space._geometry(complete):
            count += 1
            if count > MAX_RECTANGLES:
                return
            if space.can_border and not role:
                borders[frame.z].append(frame)
            if not frame.outlines:
                rectangles[frame.z].append(frame)
    for z, candidates in borders.items():
        yield from _pairs(candidates, rectangles[z], planes[z])
