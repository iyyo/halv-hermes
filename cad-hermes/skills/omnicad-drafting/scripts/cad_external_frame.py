"""读取明确命名或有图签证据的图框，坐标统一到所属模型或纸面布局。"""

from collections import defaultdict
from dataclasses import dataclass, replace
from math import isfinite, radians

from ezdxf.math import Matrix44

from cad_external_arc_outline import ArcOutline
from cad_external_outline import Outline
from cad_external_transform import planar
from cad_external_views import _continuous, _unclipped
from cad_frame_role import frame_role
from cad_precision_callouts import MAX_INSERTS, _spaces
from cad_precision_title import MAX_DEPTH, MAX_ENTITIES


Bounds = tuple[float, float, float, float]
MAX_EDGES = 20_000
MAX_RECTANGLES = 512
MAX_VERTICES = 256
EPS = 1e-7


@dataclass(frozen=True)
class Frame:
    handle: str
    path: tuple[str, ...]
    bounds: Bounds
    z: float
    reserved: tuple[Bounds, ...] = ()
    outlines: tuple[Outline | ArcOutline, ...] = ()


def _point(point, matrix):
    coords = matrix.transform(point)
    if not all(isfinite(v) for v in coords):
        raise ValueError('图框坐标异常')
    return tuple(round(v, 7) for v in coords)


def _polyline(entity, matrix):
    if not entity.is_closed or entity.dxf.extrusion != (0, 0, 1):
        return None
    if len(entity) > MAX_VERTICES:
        raise ValueError('图框多段线顶点超限')
    if entity.dxftype() == 'LWPOLYLINE':
        bulges = tuple(b for b, in entity.get_points('b'))
        points = [_point(p, matrix) for p in entity.vertices_in_wcs()]
    else:
        if not entity.is_2d_polyline or entity.dxf.flags & 6:
            return None
        bulges = tuple(v.dxf.bulge for v in entity.vertices)
        points = [_point(p, matrix) for p in entity.points_in_wcs()]
    if len(points) < 2:
        return None
    zs = [p[2] for p in points]
    if min(zs) != max(zs):
        return None
    return tuple(p[:2] for p in points), zs[0], bulges


def _border(handle, path, points, z, bulges):
    if points[0] == points[-1]:
        if bulges[-1]:
            return None
        points = points[:-1]
        bulges = bulges[:-1]
    try:
        if any(bulges):
            outline = ArcOutline(points, bulges)
            return Frame(handle, path, outline.bounds, z, outlines=(outline,))
        outline = Outline(points)
    except ValueError:
        # 自交、回折及退化轮廓不能按其外包矩形认作图框。
        return None
    left, bottom, right, top = outline.bounds
    rectangle = all((x == u and x in (left, right)) or (y == v and y in (bottom, top))
                    for (x, y), (u, v) in zip(points, points[1:] + points[:1]))
    return Frame(handle, path, outline.bounds, z, outlines=() if rectangle else (outline,))


def _line_borders(segments, path, z):
    # 仅接收端点逐一相接、无分支的独立闭环。共边矩形仍由原矩形识别处理。
    graph = defaultdict(list)
    for start, end, handle, bulge in segments:
        graph[start].append((end, handle, bulge))
        graph[end].append((start, handle, -bulge))
    seen = set()
    for start in graph:
        if start in seen:
            continue
        points = []
        bulges = []
        first = graph[start][0][1]
        current, previous = start, None
        while current not in seen and len(graph[current]) == 2:
            seen.add(current)
            points.append(current)
            a, b = graph[current]
            following, handle, bulge = b if a[1] == previous else a
            bulges.append(bulge)
            first = min(first, handle)
            previous, current = handle, following
        if current != start or len(points) < 2:
            continue
        if len(points) > MAX_VERTICES:
            raise ValueError('图框闭环顶点超限')
        frame = _border(format(first, 'X'), path, tuple(points), z, tuple(bulges))
        if frame and frame.outlines:
            yield frame


def _merged(lines, title):
    # 同一空间、图层、高程内合并相接的共线段，支持标题栏网格分割的外边。
    joints = set()
    if not title:
        # 相邻图框共边时，垂直边的端点是分界，不能合成一张大图框。
        for (flat, fixed), spans in lines.items():
            for a, b, _ in spans:
                joints.add((not flat, a, fixed))
                joints.add((not flat, b, fixed))
    for (horizontal, fixed), spans in lines.items():
        start, end, handle = None, None, None
        for a, b, current in sorted(spans):
            if end is None or a > end or (a == end and (horizontal, fixed, a) in joints):
                if end is not None:
                    yield horizontal, fixed, start, end, handle
                start, end, handle = a, b, current
            else:
                end = max(end, b)
                handle = min(handle, current)
        yield horizontal, fixed, start, end, handle


def _rectangles(lines, title):
    # 两条竖边须具有相同的上下端点，且两条横边的端点也须完全吻合。
    horizontal = {}
    vertical = {}
    for flat, fixed, a, b, handle in _merged(lines, title):
        if flat:
            horizontal[fixed, a, b] = handle
        else:
            vertical[a, fixed] = b, handle
    for (bottom, left, right), handle in horizontal.items():
        a = vertical.get((bottom, left))
        b = vertical.get((bottom, right))
        if a and b and a[0] == b[0] and (a[0], left, right) in horizontal:
            top = a[0]
            first = min(handle, a[1], b[1], horizontal[top, left, right])
            yield (left, bottom, right, top), format(first, 'X')


def _candidates(doc, root, transforms, bind_titles):
    from cad_external_anonymous_frame import AnonymousFrames, layout_pairs, segment

    visited = edges = 0
    layers = {(): '0'}
    matrices = {}
    instances = defaultdict(list)
    tilted = set()
    # 裁剪多段线可能先于 VIEWPORT 出现，且与图框共用图层。
    clips = {window.dxf.clipping_boundary_handle for window in root.query('VIEWPORT')
             if window.dxf.clipping_boundary_handle}
    for path, matrix in transforms:
        matrices[path] = matrix
        ref = None
        block_role = None
        if path:
            ref = doc.entitydb[path[-1]]
            layout = ref.block()
            layers[path] = ref.dxf.layer if ref.dxf.layer != '0' else layers[path[:-1]]
            block_role = frame_role(ref.dxf.name)
        else:
            layout = root
        angle = None
        if path and (path[:-1] in tilted or not _orthogonal(matrix)):
            tilted.add(path)
            mapping = planar(matrix)
            if not mapping:
                continue
            # 同向的弧边图框和图签先转回轴对齐坐标，保留矩形图签的真实四角。
            angle = round(mapping[1] % 90, 9) % 90
            matrix = matrix @ Matrix44.z_rotate(-radians(angle))
        anonymous = AnonymousFrames(doc, path, matrix, ref)
        if anonymous.enabled:
            instances[angle].append(anonymous)
        if ref and anonymous.enabled:
            visited += len(ref.attribs)
            if visited > MAX_ENTITIES:
                raise ValueError('图框遍历超限')
            parent = matrices[path[:-1]]
            if angle:
                parent = parent @ Matrix44.z_rotate(-radians(angle))
            for attribute in ref.attribs:
                anonymous.text(attribute, parent)
        groups = defaultdict(lambda: defaultdict(list))
        segments = defaultdict(list)
        for entity in layout:
            visited += 1
            if visited > MAX_ENTITIES:
                raise ValueError('图框遍历超限')
            kind = entity.dxftype()
            if anonymous.enabled and kind in ('TEXT', 'MTEXT', 'ATTDEF'):
                anonymous.text(entity, matrix)
            if kind not in ('LINE', 'ARC', 'LWPOLYLINE', 'POLYLINE') or entity.dxf.handle in clips:
                continue
            layer = entity.dxf.layer if entity.dxf.layer != '0' else layers[path]
            layer_role = frame_role(layer)
            role = 'title' if 'title' in (layer_role, block_role) else layer_role or block_role
            if anonymous.enabled and role != 'frame':
                anonymous.add(entity, layer, role)
            if not role or not _continuous(doc, entity):
                continue
            edges += 1
            if edges > MAX_EDGES:
                raise ValueError('图框边实体超限')
            handle = entity.dxf.handle
            if kind not in ('LINE', 'ARC'):
                polyline = _polyline(entity, matrix)
                if polyline:
                    frame = _border(handle, path, *polyline)
                    if frame and (role == 'frame' or not frame.outlines):
                        yield angle, role, frame
                continue
            edge = segment(entity, matrix)
            if not edge:
                continue
            z, data = edge
            if role == 'frame':
                segments[layer.casefold(), z].append(data)
            (x, y), (u, v), _, bulge = data
            if bulge or (x != u and y != v):
                continue
            lines = groups[role, layer.casefold(), z]
            flat = y == v
            a, b = (x, u) if flat else (y, v)
            lines[flat, y if flat else x].append((min(a, b), max(a, b), int(handle, 16)))
        for (role, _, z), lines in groups.items():
            for bounds, handle in _rectangles(lines, role == 'title'):
                yield angle, role, Frame(handle, path, bounds, z)
        for (_, z), edges_at_z in segments.items():
            for frame in _line_borders(edges_at_z, path, z):
                yield angle, 'frame', frame
    for angle, spaces in instances.items():
        for border, title in layout_pairs(spaces):
            if bind_titles:
                yield angle, 'frame', replace(border, reserved=(title.bounds,))
            else:
                yield angle, 'frame', border
                yield angle, 'title', title


def _collect(doc, root, transforms, *, bind_titles=False):
    from cad_external_anonymous_frame import rotated_frames

    tilted = defaultdict(list)
    for angle, role, frame in _candidates(doc, root, transforms, bind_titles):
        if angle is None:
            yield role, frame
        elif role == 'title' or (frame.outlines and isinstance(frame.outlines[0], ArcOutline)):
            tilted[angle].append((role, frame))
            if len(tilted[angle]) > MAX_RECTANGLES:
                raise ValueError('旋转图框及标题栏总数超限')
    for angle, items in tilted.items():
        yield from rotated_frames(angle, items, bind_titles)


def _inside(inner, outer):
    return (outer[0] <= inner[0] and outer[1] <= inner[1]
            and inner[2] <= outer[2] and inner[3] <= outer[3])


def _frames(doc, root, transforms) -> list[Frame]:
    from cad_external_anonymous_frame import title_overlap

    borders, titles = [], []
    for role, candidate in _collect(doc, root, transforms, bind_titles=True):
        if len(borders) + len(titles) >= MAX_RECTANGLES:
            raise ValueError('图框及标题栏总数超限')
        (titles if role == 'title' else borders).append(candidate)
    result = []
    for frame in borders:
        boxes = {t.bounds for t in titles if abs(t.z - frame.z) <= EPS
                 and t.bounds != frame.bounds and title_overlap(t.bounds, frame)}
        boxes.update(frame.reserved)
        reserved = tuple(sorted(box for box in boxes
                                if not any(box != other and _inside(box, other) for other in boxes)))
        result.append(replace(frame, reserved=reserved))
    return result


def _orthogonal(matrix):
    transform = planar(matrix)
    return transform is not None and transform[1] % 90 == 0


def _model_transforms(doc, inserts):
    # 逐层检查，子块不能抵消祖先的镜像或非等比缩放。
    accepted = {()}
    for path, space in _spaces(doc, inserts).items():
        if path and (path[:-1] not in accepted or not _unclipped(doc, path[-1:])
                     or not planar(space.matrix)):
            continue
        accepted.add(path)
        yield path, space.matrix


def frames(doc, inserts) -> list[Frame]:
    return _frames(doc, doc.modelspace(), _model_transforms(doc, inserts))


def _paper_transforms(doc, root):
    count = 0

    def visit(layout, path, matrix, ancestors):
        nonlocal count
        yield path, matrix
        for ref in layout:
            if ref.dxftype() != 'INSERT':
                continue
            count += 1
            if count > MAX_INSERTS:
                raise ValueError('纸面图框图块实例超限')
            child = (*path, ref.dxf.handle)
            if not _unclipped(doc, child[-1:]):
                continue
            # matrix44 已按当前块的旋转与缩放扣除基点，再应用父级变换。
            combined = ref.matrix44() @ matrix
            if not planar(combined):
                continue
            block = ref.block()
            if block is None or ref.mcount != 1:
                raise ValueError('纸面图框图块引用异常')
            if len(child) > MAX_DEPTH or block.block_record_handle in ancestors:
                raise ValueError('纸面图框图块嵌套超限或循环引用')
            yield from visit(block, child, combined, ancestors | {block.block_record_handle})

    yield from visit(root, (), Matrix44(), {root.block_record_handle})


def paper_frames(doc, layout) -> list[Frame]:
    """只遍历指定纸面布局及其 INSERT，不进入视口所显示的模型空间。"""
    if layout.doc is not doc or not layout.is_any_paperspace:
        raise ValueError('请选择当前图纸的纸面布局')
    return _frames(doc, layout, _paper_transforms(doc, layout))
