"""用模型空间原始图元和插入实例核对法兰端视与侧视。"""

from dataclasses import replace
from math import dist

from ezdxf.document import Drawing
from ezdxf.math import Matrix44, Vec2

from cad_external_views import EPS, MAX_CIRCLES, MAX_ENTITIES, MAX_OFFSET_RATIO, MAX_VIEWS, View, _match, _view
from cad_frame_role import frame_role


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


def _direct(doc: Drawing):
    space = doc.modelspace()
    if len(space) > MAX_ENTITIES:
        return
    return _view(doc, {'path': [space.block_record_handle], 'name': space.block_record.dxf.name,
                       'localToModel': list(Matrix44())})


def mixed_view(doc: Drawing) -> View | None:
    """直接绘制的部分只能承担一个视图，避免把重叠图纸拆成不同零件。"""
    view = _direct(doc)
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


def _strips(view: View, groups, axis):
    # 侧视可有少量制图偏移，先将容许误差计入区间，再核对区间独立性。
    spans = []
    for group in sorted(groups, key=lambda g: g[0].dxf.center[axis]):
        outer = group[0].dxf
        center = outer.center[axis]
        extent = outer.radius * (1 + 2 * MAX_OFFSET_RATIO) + EPS
        if spans and center - extent <= spans[-1][1]:
            return []
        spans.append((center - extent, center + extent, group, []))
    for edge in view.lines:
        low, high = sorted(pt[axis] for pt in edge[:2])
        for start, end, _, lines in spans:
            if high < start or low > end:
                continue
            if low < start or high > end:
                return []
            lines.append(edge)
            break
    hits = []
    for _, _, group, lines in spans:
        path = (*view.path, group[0].dxf.handle)
        local = replace(view, path=path, circles=group, lines=lines)
        pair = _partition(local, group[0], axis)
        if pair:
            hits.append(pair)
    return hits


def _registrations(doc: Drawing):
    view = _direct(doc)
    if not view or not 2 <= len(view.circles) <= MAX_CIRCLES or len(view.lines) < 4:
        return []
    groups = _clusters(view.circles)
    if not groups:
        return []
    if len(groups) == 1:
        pairs = [hit for axis in (0, 1) if (hit := _partition(view, groups[0][0], axis))]
        return pairs if len(pairs) == 1 else []
    candidates = [hits for axis in (0, 1) if (hits := _strips(view, groups, axis))]
    return candidates[0] if len(candidates) == 1 else []


def model_groups(doc: Drawing) -> dict[tuple[str, ...], tuple[View, View]]:
    return {face.path: (face, side) for face, side, _ in _registrations(doc)}


def model_views(doc: Drawing, inserts=None, matches=()) -> tuple[View, View] | None:
    if inserts and any(row.get('modelSpace') for row in matches):
        face = mixed_view(doc)
        paths = {tuple(side['insertPath']) for row in matches if row.get('modelSpace')
                 for side in row['projections']}
        if not face or not paths:
            return None
        # 气泡标注归属需要侧视在模型空间的边界，尺寸仍按原图块局部坐标取值。
        lines = []
        for path in paths:
            insert = inserts[path]
            profile = _view(doc, insert)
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
