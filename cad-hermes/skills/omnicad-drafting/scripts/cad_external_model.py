"""用模型空间原始图元和插入实例核对法兰端视与侧视。"""

from bisect import bisect_left
from dataclasses import replace
from itertools import tee
from math import dist, isfinite

from ezdxf.document import Drawing
from ezdxf.math import Matrix44, Vec2

import cad_external_views as views
from cad_external_views import (
    EPS, MAX_CIRCLES, MAX_VIEWS, MAX_OFFSET_RATIO, View, _continuous, _match, _polyline_edges, _view,
)
from cad_frame_role import frame_role

MAX_SCANNED_SEGMENTS = MAX_VIEWS * views.MAX_ENTITIES


def frame_inserts_only(doc: Drawing) -> bool:
    """图框或标题栏下的嵌套块不参与零件投影。"""
    return all(frame_role(ref.dxf.name) or frame_role(ref.dxf.layer)
               for ref in doc.modelspace().query('INSERT'))


def _partition(view: View, outer, axis: int):
    # 端视范围内的线留在端视。跨越分界的线可能属于未拆开的轮廓。
    transverse = 1 - axis
    center = outer.dxf.center[transverse]
    radius = outer.dxf.radius
    face, side = [], []
    for edge in view.lines:
        low, high = sorted(point[transverse] - center for point in edge[:2])
        if low > radius + EPS or high < -radius - EPS:
            side.append(edge)
        elif low >= -radius - EPS and high <= radius + EPS:
            face.append(edge)
        else:
            return
    if len(side) < 4:
        return
    front = replace(view, lines=face)
    profile = replace(view, circles=[], lines=side)
    match = _match(front, profile, axis, outer)
    if match:
        return front, profile, match


class ProjectionGeometry:
    """仅在本次投影内共享块局部几何，实例变换和路径各自保留。"""

    def __init__(self, doc):
        self.doc = doc
        self.blocks = {}
        self.remaining = MAX_SCANNED_SEGMENTS

    def block(self, block):
        key = block.block_record_handle
        if key not in self.blocks:
            circles, edges = self.scan(block)
            self.blocks[key] = circles, list(edges)
        return self.blocks[key]

    def edges(self, sources):
        count = 0
        for entity in sources:
            if entity.dxftype() == 'LINE':
                edges = ((entity.dxf.start, entity.dxf.end, entity.dxf.handle, None),)
            else:
                # 两轴、各插入实例共用扫描预算。弧和带宽段也会消耗顶点遍历时间。
                self.remaining -= len(entity) if entity.is_closed else max(0, len(entity) - 1)
                if self.remaining < 0:
                    raise ValueError('多段线扫描段数超限')
                edges = _polyline_edges(entity)
            for edge in edges:
                count += 1
                if count > views.MAX_ENTITIES:
                    raise ValueError('视图边数超限')
                yield edge

    def scan(self, block):
        # Collect every circle before expanding any polyline segments.
        if len(block) > views.MAX_ENTITIES:
            raise ValueError('视图块实体数超限')
        circles, sources = [], []
        for entity in block:
            kind = entity.dxftype()
            if (kind not in ('CIRCLE', 'LINE', 'LWPOLYLINE', 'POLYLINE')
                    or not _continuous(self.doc, entity) or frame_role(entity.dxf.layer)):
                continue
            if kind in ('LWPOLYLINE', 'POLYLINE'):
                if len(entity) > views.MAX_ENTITIES:
                    raise ValueError('多段线顶点数超限')
                sources.append(entity)
            elif kind == 'CIRCLE':
                if not all(map(isfinite, (*entity.dxf.center, *entity.dxf.extrusion, entity.dxf.radius))):
                    raise ValueError('视图圆坐标或半径异常')
                if (not entity.dxf.extrusion.isclose((0, 0, 1)) or abs(entity.dxf.center.z) > EPS
                        or entity.dxf.radius <= EPS):
                    # 该视图失效前已收集的边仍需校验，避免掩盖异常使其他视图看似唯一。
                    for _ in self.edges(sources):
                        pass
                    return [], ()
                circles.append(entity)
            elif not all(map(isfinite, (*entity.dxf.start, *entity.dxf.end))):
                raise ValueError('视图边坐标异常')
            elif abs(entity.dxf.start.z) <= EPS and abs(entity.dxf.end.z) <= EPS:
                sources.append(entity)
        return circles, self.edges(sources)


def _direct(doc: Drawing, geometry):
    space = doc.modelspace()
    if len(space) > views.MAX_ENTITIES:
        return
    return _view(doc, {'path': [space.block_record_handle], 'name': space.block_record.dxf.name,
                       'localToModel': list(Matrix44())}, geometry)


def mixed_view(doc: Drawing, geometry=None) -> View | None:
    """直接绘制的部分只能承担一个视图，避免把重叠图纸拆成不同零件。"""
    view = _direct(doc, geometry)
    if not view:
        return None
    if not view.circles:
        return view if len(view.lines) >= 4 else None
    if len(view.circles) < 2:
        return None
    outer = max(view.circles, key=lambda circle: circle.dxf.radius)
    center = Vec2(outer.dxf.center)
    if any(center.distance(Vec2(point)) > outer.dxf.radius + EPS
           for edge in view.lines for point in edge[:2]):
        return None
    return view


def _clusters(circles):
    """由外向内归属，两个外轮廓相交时不能认定为独立端视。"""
    groups = []
    for circle in sorted(circles, key=lambda c: -c.dxf.radius):
        for group in groups:
            outer = group[0].dxf
            distance = dist(outer.center, circle.dxf.center)
            if distance + circle.dxf.radius <= outer.radius + EPS:
                group.append(circle)
                break
            if distance <= outer.radius + circle.dxf.radius + EPS:
                return []
        else:
            groups.append([circle])
            if len(groups) > MAX_VIEWS:
                return []
    return groups


def _strips(view: View, groups, axis, edges):
    # 侧视可有少量制图偏移，先将容许误差计入区间，再核对区间独立性。
    spans = []
    for group in sorted(groups, key=lambda g: g[0].dxf.center[axis]):
        outer = group[0].dxf
        center = outer.center[axis]
        extent = outer.radius * (1 + 2 * MAX_OFFSET_RATIO) + EPS
        if spans and center - extent <= spans[-1][1]:
            return []
        spans.append((center - extent, center + extent, group, []))
    ends = [span[1] for span in spans]
    for edge in edges:
        low, high = sorted((edge[0][axis], edge[1][axis]))
        index = bisect_left(ends, low)
        if index == len(spans) or high < spans[index][0]:
            continue
        start, end, _, lines = spans[index]
        if low < start or high > end:
            return []
        lines.append(edge)
    hits = []
    for _, _, group, lines in spans:
        path = (*view.path, group[0].dxf.handle)
        local = replace(view, path=path, circles=group, lines=lines)
        pair = _partition(local, group[0], axis)
        if pair:
            hits.append(pair)
    return hits


def _registrations(doc: Drawing):
    space = doc.modelspace()
    if len(space) > views.MAX_ENTITIES:
        return []
    circles, edges = ProjectionGeometry(doc).scan(space)
    if not 2 <= len(circles) <= MAX_CIRCLES:
        return []
    groups = _clusters(circles)
    # _match 必须同时命中外圆和另一个同心圆。所有组仍参与区间排歧。
    if not any(dist(group[0].dxf.center, c.dxf.center) <= EPS for group in groups for c in group[1:]):
        return []
    handle = space.block_record_handle
    view = View((handle,), space.block_record.dxf.name, handle, (0, 0), circles, [])
    if len(groups) == 1:
        view.lines = list(edges)
        pairs = [hit for axis in (0, 1) if (hit := _partition(view, groups[0][0], axis))]
        return pairs if len(pairs) == 1 else []
    # 两轴共用同一条有上限的边流。跨界可提前排除该轴，保留候选必须读到末尾。
    candidates = [hits for axis, stream in enumerate(tee(edges)) if (hits := _strips(view, groups, axis, stream))]
    return candidates[0] if len(candidates) == 1 else []


def model_groups(doc: Drawing) -> dict[tuple[str, ...], tuple[View, View]]:
    return {face.path: (face, side) for face, side, _ in _registrations(doc)}


def model_views(doc: Drawing, inserts=None, matches=()) -> tuple[View, View] | None:
    if inserts and any(row.get('modelSpace') for row in matches):
        geometry = ProjectionGeometry(doc)
        face = mixed_view(doc, geometry)
        paths = {tuple(side['insertPath']) for row in matches if row.get('modelSpace')
                 for side in row['projections']}
        if not face or not paths:
            return None
        # 气泡标注归属需要侧视在模型空间的边界，尺寸仍按原图块局部坐标取值。
        lines = []
        for path in paths:
            insert = inserts[path]
            profile = _view(doc, insert, geometry)
            if not profile or profile.rotation or profile.scale != 1:
                return None
            transform = Matrix44(insert['localToModel'])
            lines.extend((transform.transform(a), transform.transform(b), handle, segment)
                         for a, b, handle, segment in profile.lines)
        return face, replace(face, circles=[], lines=lines)
    return model_groups(doc).get((doc.modelspace().block_record_handle,))


def model_matches(doc: Drawing) -> list[dict]:
    rows = []
    for face, _, links in _registrations(doc):
        suffix = ' · ' + face.path[1] if len(face.path) == 2 else ''
        for circle in face.circles:
            handle = circle.dxf.handle
            if handle not in links:
                continue
            projection = {key: value for key, value in links[handle].items() if key != 'modelSpace'}
            projection['viewName'] = '模型空间侧视' + suffix
            rows.append({'insertPath': list(face.path), 'viewName': '模型空间端视' + suffix,
                         'circleHandle': handle, 'diameter': 2 * circle.dxf.radius, 'projections': [projection]})
    return rows


def _edge_key(handles, segments):
    return tuple(sorted(zip(handles, segments or [None, None])))


def bind_model_dimensions(doc: Drawing, matches: list[dict], dimensions: list[dict]) -> None:
    """用圆句柄或带段号的边对确定来源，不能靠相同直径、尺寸值或顺序分配。"""
    model = doc.modelspace().block_record_handle
    circles = {m['circleHandle']: m['insertPath'] for m in matches if m['insertPath'][0] == model}
    edges = {_edge_key(p['edgeHandles'], p.get('edgeSegments')): p['insertPath']
             for m in matches for p in m['projections'] if p['insertPath'][0] == model}
    for row in dimensions:
        if row['insertPath']:
            continue
        if len(row['circles']) == 1 and row['circles'][0]['handle'] in circles:
            circle = row['circles'][0]
            row['sourceCircle'] = {'insertPath': circles[circle['handle']], **circle}
        source = row.get('sourceCircle')
        if source and source['insertPath'] == [model] and source['handle'] in circles:
            source['insertPath'] = circles[source['handle']]
        source = row.get('sourceEdges')
        if source and source['insertPath'] == [model]:
            key = _edge_key(source['handles'], source.get('segments'))
            if key in edges:
                source['insertPath'] = edges[key]
