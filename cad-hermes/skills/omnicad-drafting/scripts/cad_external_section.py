"""按唯一剖切标记和标题配对，按块内原始轮廓复核。"""

from collections import Counter, defaultdict
from math import dist, isfinite
import re

from ezdxf.lldxf.encoding import decode_dxf_unicode
from ezdxf.math import Vec3

from cad_external_views import EPS, MAX_ENTITIES, _match, _visible
from cad_frame_role import frame_role


_TITLE = re.compile(r'(?:SECTION\s+|剖面\s*)?([A-Z])\s*-\s*([A-Z])', re.ASCII | re.I)


def _labels(doc, block):
    if len(block) > MAX_ENTITIES:
        raise ValueError('剖面块实体数超限')
    for entity in block:
        if entity.dxftype() not in ('TEXT', 'MTEXT') or len(entity.dxf.text) > 2048:
            continue
        if frame_role(entity.dxf.layer) or not _visible(doc, entity):
            continue
        text = decode_dxf_unicode(entity.plain_text()).strip()
        if entity.dxftype() == 'TEXT':
            anchor, height = entity.get_placement()[1], entity.dxf.height
        else:
            anchor, height = entity.dxf.insert, entity.dxf.char_height
        valid = (entity.dxf.extrusion.isclose((0, 0, 1)) and abs(anchor.z) <= EPS
                 and all(map(isfinite, (*anchor, height))) and height > 0)
        title = _TITLE.fullmatch(text)
        if title:
            a, b = (letter.upper() for letter in title.groups())
            yield 'title', a if valid and a == b else None, entity.dxf.handle, anchor, height
        elif valid and re.fullmatch('[a-zA-Z]', text):
            yield 'marker', text.upper(), entity.dxf.handle, anchor, height


def _paths(doc, lines):
    """只使用视图中已通过可见性、线型、宽度及平面检查的完整折线。"""
    polylines = defaultdict(list)
    for start, end, handle, segment in lines:
        if segment is None:
            yield handle, (start, end)
        else:
            polylines[handle].append((start, end))
    for handle, edges in polylines.items():
        entity = doc.entitydb[handle]
        if entity.is_closed or entity.has_arc or len(edges) != len(entity) - 1:
            continue
        if len(edges) >= 3 and len(edges) % 2:
            yield handle, [Vec3(edges[0][0]), *(Vec3(end) for _, end in edges)]


def _spans(points, axis, outer):
    """主段沿投影轴单向推进，转接段垂直，在外轮廓内部转折。"""
    center, radius = outer.dxf.center, outer.dxf.radius
    low, high = sorted((points[0][axis], points[-1][axis]))
    if low >= center[axis] - radius - EPS or high <= center[axis] + radius + EPS:
        return []
    if any(dist(p, center) >= radius - EPS for p in points[1:-1]):
        return []
    direction = 1 if points[0][axis] < points[-1][axis] else -1
    spans = []
    for index, (a, b) in enumerate(zip(points, points[1:]), 1):
        advance = (b[axis] - a[axis]) * direction
        offset = abs(b[1 - axis] - a[1 - axis])
        if index % 2:
            if advance <= EPS or offset > EPS:
                return []
            left, right = sorted((a[axis], b[axis]))
            spans.append((index, left, right, a[1 - axis]))
        elif abs(advance) > EPS or offset <= EPS:
            return []
    return spans


def _cut_segments(face, axis, outer, spans):
    center = outer.dxf.center
    segments = {}
    for circle in face.circles:
        point = circle.dxf.center
        # 外圆用于配准整幅视图，其余圆的直径必须完整落在同一段内。
        radius = 0 if circle is outer else circle.dxf.radius
        for index, left, right, offset in spans:
            if left + EPS < point[axis] - radius and point[axis] + radius < right - EPS:
                if abs(point[1 - axis] - offset) <= EPS:
                    segments[circle.dxf.handle] = index
                break
        if dist(point, center) <= EPS and circle.dxf.handle not in segments:
            return {}
    return segments


def _cuts(doc, face, markers):
    outer = max(face.circles, key=lambda c: c.dxf.radius)
    center, radius = outer.dxf.center, outer.dxf.radius
    if any(dist(c.dxf.center, center) + c.dxf.radius > radius + EPS for c in face.circles):
        return
    for handle, points in _paths(doc, face.lines):
        for axis in (0, 1):
            spans = _spans(points, axis, outer)
            if not spans:
                continue
            ends = [[(letter, key) for _, letter, key, point, height in markers
                     if dist(point, p) <= 2 * height + EPS] for p in (points[0], points[-1])]
            if any(len(options) != 1 for options in ends):
                continue
            (a, first), (b, last) = ends[0][0], ends[1][0]
            if a == b and first != last:
                segments = _cut_segments(face, axis, outer, spans)
                if segments:
                    yield a, (axis, outer, handle, [first, last], segments, len(spans) > 1)


def section_projections(doc, faces, views, visible):
    """显式剖面不回退为普通侧视。重复实例、编号和多条剖切线均不猜测。"""
    by_path = {view.path: view for view in views}
    labels = defaultdict(list)
    titles = defaultdict(list)
    instances = Counter()
    reserved = set()
    for item in visible:
        path = tuple(item['path'])
        block = doc.blocks.get(item['name'])
        instances[block.block_record_handle] += 1
        for evidence in _labels(doc, block):
            kind, letter, handle, _, _ = evidence
            labels[path].append(evidence)
            if kind == 'title':
                reserved.add(path)
                titles[letter].append((path, handle))

    cuts = defaultdict(list)
    for face in faces:
        if face.path in reserved:
            continue
        markers = labels.get(face.path)
        if markers:
            for letter, cut in _cuts(doc, face, markers):
                cuts[letter].append((face, cut))

    result = {}
    for letter, candidates in cuts.items():
        if len(candidates) != 1 or len(titles[letter]) != 1:
            continue
        face, (axis, outer, handle, markers, segments, stepped) = candidates[0]
        path, title = titles[letter][0]
        side = by_path.get(path)
        if not side or instances[face.block_handle] != 1 or instances[side.block_handle] != 1:
            continue
        if sum(row[0] == 'title' for row in labels[path]) != 1:
            continue
        evidence = {'label': f'{letter}-{letter}', 'cutHandle': handle, 'markerHandles': markers,
                    'titleHandle': title, 'scale': side.scale}
        sources = {key: {**evidence, 'cutSegment': index} if stepped else evidence
                   for key, index in segments.items()}
        match = _match(face, side, axis, outer, section=sources)
        if match:
            result[face.path] = {} if face.path in result else match
    return reserved, result


def annotation_obstacles(matches, path):
    handles = set()
    for match in matches:
        if tuple(match['insertPath']) != path:
            continue
        if 'detail' in match:
            handles.add(match['detail']['leaderHandle'])
        handles.update(side['section']['cutHandle'] for side in match['projections'] if 'section' in side)
    return handles
