"""线性尺寸的跨块直径或有限边证据，按实例路径在模型坐标中排歧。"""

from dataclasses import dataclass
from itertools import islice
from math import isfinite

from ezdxf.lldxf.const import DIM_LINEAR
from ezdxf.math import Vec3

from cad_external_views import _continuous, _polyline_edges, _visible
from cad_precision_source_circle import TOL, _index, _matches, _source_transforms


MAX_EDGE_INSTANCES = 20_000


@dataclass
class _Edge:
    path: tuple
    handle: str
    segment: int | None
    start: Vec3
    direction: Vec3
    length: float
    eligible: bool
    local_start: Vec3
    local_delta: Vec3

    def contains(self, point):
        offset = point - self.start
        along = offset.dot(self.direction)
        return (-TOL <= along <= self.length + TOL
                and (offset - self.direction * along).magnitude <= TOL)


def _parts(entity):
    kind = entity.dxftype()
    if kind == 'LINE':
        yield entity.dxf.start, entity.dxf.end, entity.dxf.handle, None
    elif kind in ('LWPOLYLINE', 'POLYLINE'):
        yield from _polyline_edges(entity)


def _edges(doc, matrices, usable):
    edges = []
    count = 0
    for path, matrix in matrices.items():
        space = doc.entitydb[path[-1]].block() if path else doc.modelspace()
        for entity in space:
            for start, end, handle, segment in _parts(entity):
                count += 1
                if count > MAX_EDGE_INSTANCES:
                    raise ValueError('跨块边实例总数超限')
                local_start, local_end = Vec3(start), Vec3(end)
                a, b = matrix.transform(local_start), matrix.transform(local_end)
                delta = b - a
                length = delta.magnitude
                if not isfinite(length):
                    raise ValueError('边坐标异常')
                if length <= TOL:
                    continue
                # 虚线仍参与定义点排歧，只有连续线能作为图面来源。
                eligible = usable[path] and _continuous(doc, entity)
                edges.append(_Edge(path, handle, segment, a, delta / length, length, eligible,
                                   local_start, local_end - local_start))
    return edges


def _edge_hits(edges, axis, points):
    # 每个定义点最多保留两个命中。先计入直接边和不可用实例，避免过滤后误认唯一。
    hits = ([], [])
    for edge in edges:
        if abs(edge.direction.z) > 1e-9 or abs(edge.direction.dot(axis)) > 1e-9:
            continue
        for point, matches in zip(points, hits):
            if len(matches) < 2 and edge.contains(point):
                matches.append(edge)
        if len(hits[0]) == len(hits[1]) == 2:
            break
    return hits


def _source_path(path, parent, allow_local):
    if allow_local and path == parent:
        return True
    return len(path) > len(parent) and path[:len(parent)] == parent


def _edge_source(parent, hits, axis, *, allow_local=False):
    if any(len(group) != 1 for group in hits):
        return None
    first, second = hits[0][0], hits[1][0]
    if (not first.eligible or not second.eligible or first is second
            or first.path != second.path or not _source_path(first.path, parent, allow_local)):
        return None
    if abs((second.start - first.start).dot(axis)) <= TOL:
        return None
    # 模型空间只负责唯一命中。用原始局部边的垂距，避免大坐标相减和缩放回算误差。
    offset = second.local_start - first.local_start
    value = offset.cross(first.local_delta).magnitude / first.local_delta.magnitude
    source = {'insertPath': list(first.path), 'handles': [first.handle, second.handle], 'value': value}
    if first.segment is not None or second.segment is not None:
        source['segments'] = [first.segment, second.segment]
    return source


def _circle_source(doc, parent, matches, *, allow_local=False):
    if len(matches) != 1 or matches[0] is None:
        return None
    path, circle = matches[0]
    if (not _source_path(path, parent, allow_local) or not _continuous(doc, circle)
            or circle.dxf.extrusion != (0, 0, 1)):
        return None
    return {'insertPath': list(path), 'handle': circle.dxf.handle, 'value': circle.dxf.radius * 2}


def _split_vertical(dxf, lines, start, end):
    """文字打断尺寸线时，复核两条界线及文字两侧对称的尺寸线段。"""
    middle = start.lerp(end)
    if not dxf.hasattr('text_midpoint') or dxf.text_midpoint.distance(middle) > TOL:
        return False
    for origin, tip in ((dxf.defpoint2, start), (dxf.defpoint3, end)):
        if origin.distance(tip) <= TOL or not any(
                (p.distance(origin) <= TOL and q.distance(tip) <= TOL)
                or (q.distance(origin) <= TOL and p.distance(tip) <= TOL) for p, q in lines):
            return False
    segments = []
    for p, q in lines:
        if any(abs(pt.x - middle.x) > TOL or abs(pt.z - middle.z) > TOL for pt in (p, q)):
            continue
        low, high = sorted((p.y - middle.y, q.y - middle.y))
        if high - low > TOL:
            segments.append((low, high))
    if len(segments) != 2:
        return False
    (a, b), (c, d) = sorted(segments)
    return (b < -TOL and c > TOL and c < start.distance(middle)
            and abs(a + d) <= TOL and abs(b + c) <= TOL)


def evidence_axis(dim):
    """丢失角度时用标注块的独立几何定位冲突，保留原始定义点读数。"""
    dxf = dim.dxf
    axis = Vec3.from_deg_angle(dxf.angle)
    if dxf.hasattr('angle') or not dxf.hasattr('actual_measurement') or not dxf.hasattr('defpoint'):
        return axis
    a, b = dxf.defpoint2, dxf.defpoint3
    length = abs(b.y - a.y)
    if (length <= TOL or abs(a.x - b.x) > TOL or abs(a.z - b.z) > TOL
            or not isfinite(dxf.actual_measurement) or abs(length - dxf.actual_measurement) > TOL):
        return axis
    block = dim.get_geometry_block()
    if not block or len(block) > 256:
        return axis
    start = Vec3(dxf.defpoint.x, a.y, a.z)
    end = Vec3(dxf.defpoint.x, b.y, b.z)
    lines = [(line.dxf.start, line.dxf.end) for line in block if line.dxftype() == 'LINE']
    for p, q in lines:
        if ((p.distance(start) <= TOL and q.distance(end) <= TOL)
                or (p.distance(end) <= TOL and q.distance(start) <= TOL)):
            return Vec3(0, 1, 0)
    if _split_vertical(dxf, lines, start, end):
        return Vec3(0, 1, 0)
    return axis


def source_linear(doc, inserts, dimensions, rotated_paths=None, scaled_paths=None, *, matches=()):
    paired = {tuple(item['insertPath']) for match in matches for item in (match, *match['projections'])}
    model = any(path and path[0] == doc.modelspace().block_record_handle for path in paired)
    rows = [row for row in dimensions if row['type'] == DIM_LINEAR and (model or not row['linearEdges'])]
    if not rows or not (inserts or model):
        return []
    matrices, scales, usable = _source_transforms(doc, inserts, rotated_paths, scaled_paths, matches)

    circles = _index(doc, matrices)
    edges = _edges(doc, matrices, usable)
    result = []
    for row in rows:
        parent = tuple(row['insertPath'])
        dim = doc.entitydb[row['handle']]
        if (parent not in scales or not _visible(doc, dim) or dim.dxf.extrusion != (0, 0, 1)
                or not all(dim.dxf.hasattr(key) for key in ('defpoint2', 'defpoint3'))):
            continue
        axis = matrices[parent].transform_direction(evidence_axis(dim)) / scales[parent]
        a = matrices[parent].transform(dim.dxf.defpoint2)
        b = matrices[parent].transform(dim.dxf.defpoint3)
        delta = b - a
        if abs(delta.z) > TOL or abs(delta.dot(axis)) <= TOL:
            continue
        hits = _edge_hits(edges, axis, (a, b))
        diameters = []
        if delta.cross(axis).magnitude <= TOL:
            candidates = _matches(circles, a.lerp(b), delta.magnitude / 2, matrices, usable, scales)
            diameters = list(islice(candidates, 2))
        # 完整的边对与直径同时命中时，没有唯一的几何来源。
        if diameters and all(hits):
            continue
        # 同层标注仅允许引用已经配准的视图，反向标注也须携带原始边段号。
        local = parent in paired if parent else model
        if diameters:
            source = _circle_source(doc, parent, diameters, allow_local=local)
            key = 'sourceCircle'
        else:
            source = _edge_source(parent, hits, axis, allow_local=local)
            key = 'sourceEdges'
        if source:
            if not source['insertPath']:
                source['insertPath'] = [doc.modelspace().block_record_handle]
            result.append((row, key, source))
    return result
