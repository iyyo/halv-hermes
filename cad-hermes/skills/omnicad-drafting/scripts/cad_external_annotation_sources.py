"""跨块标注的来源复核，在投影前使用图块局部三维坐标。"""

from math import hypot, isfinite

from ezdxf.lldxf.const import DIM_ALIGNED, DIM_LINEAR
from ezdxf.math import Matrix44

from cad_external_free_text import _distance
from cad_external_leader import valid_leader
from cad_external_multileader import MULTI_KINDS, branches
from cad_external_views import _continuous
from cad_precision_callouts import _placement
from cad_precision_source_circle import TOL, definition, same_radius
from cad_precision_source_linear import _edge_hits, _edge_source, _edges, evidence_axis


def model_sources(block, face, side, callouts, dimensions=()):
    """同一模型空间的尺寸和引线按定义点归属，关联文字跟随引线。"""
    if not side or side.path != face.path or not side.lines:
        raise ValueError('缺少模型空间侧视轮廓，请重新读图')
    outer = max(face.circles, key=lambda circle: circle.dxf.radius)
    center, radius = outer.dxf.center, outer.dxf.radius
    xs, ys = zip(*((point[0], point[1]) for line in side.lines for point in line[:2]))
    profile = min(xs), min(ys), max(xs), max(ys)

    def on_face(point, margin=0):
        x, y = point[0], point[1]
        gap = hypot(x - center.x, y - center.y) - radius
        return gap <= margin + TOL and gap + TOL < _distance((x, y, x, y), profile)

    linked = {row['leaderHandle']: row['textHandle'] for row in callouts
              if row.get('leaderHandle') and row.get('textHandle')}
    # 多组共用模型空间，先核对尺寸来源组，再用定义点排除同组侧视标注。
    other_groups = set()
    if len(face.path) == 2:
        for row in dimensions:
            source = row.get('sourceCircle') or row.get('sourceEdges')
            if source and tuple(source['insertPath']) != face.path:
                other_groups.add(row['handle'])
    attached = {}
    for entity in block:
        kind = entity.dxftype()
        dxf = entity.dxf
        if kind == 'LEADER':
            belongs = bool(entity.vertices) and on_face(entity.vertices[0])
            text = linked.get(dxf.handle) or dxf.annotation_handle
            if text:
                attached[text] = attached.get(text, False) or belongs
            if belongs:
                yield entity
        elif kind in MULTI_KINDS:
            if all(on_face(path[0]) for path in branches(entity)):
                yield entity
        elif kind == 'DIMENSION':
            if dxf.handle in other_groups:
                continue
            if entity.dimtype in (DIM_LINEAR, DIM_ALIGNED):
                if on_face(dxf.defpoint2) and on_face(dxf.defpoint3):
                    yield entity
            elif on_face(dxf.defpoint):
                yield entity

    for text in block:
        if text.dxftype() not in ('TEXT', 'MTEXT'):
            continue
        belongs = attached.get(text.dxf.handle)
        if belongs is None:
            anchor, height = _placement(text)
            belongs = on_face(anchor, min(.3 * radius, 4 * height))
        if belongs:
            yield text


def _circle_source(doc, block, circle, center, radius, factor=2):
    matches = [c for c in block if c.dxftype() == 'CIRCLE'
               and center.distance(c.ocs().to_wcs(c.dxf.center)) <= TOL
               and same_radius(c.dxf.radius, radius)]
    return (len(matches) == 1 and matches[0].dxf.handle == circle['handle']
            and same_radius(matches[0].dxf.radius * factor, circle['value'])
            and _continuous(doc, matches[0]) and matches[0].dxf.extrusion == (0, 0, 1))


def _linear_source(doc, block, entity, transform, circle, edges, local_edges):
    dxf = entity.dxf
    axis = transform.transform_direction(evidence_axis(entity)).normalize()
    a, b = (transform.transform(point) for point in (dxf.defpoint2, dxf.defpoint3))
    if abs((b - a).dot(axis)) <= TOL or abs(a.z - b.z) > TOL:
        return False
    if circle:
        center = a.lerp(b)
        if (b - a).cross(axis).magnitude > TOL:
            return False
        return _circle_source(doc, block, circle, center, center.distance(a))

    handles = edges['handles']
    segments = edges.get('segments', (None, None))
    if len(handles) != 2 or len(segments) != 2:
        return False
    source = _edge_source((), _edge_hits(local_edges, axis, (a, b)), axis)
    if not source or not same_radius(source['value'], edges['value']):
        return False
    # 边的报告顺序可逆，句柄与原始段号必须成对核对。
    found = set(zip(source['handles'], source.get('segments', (None, None))))
    return found == set(zip(handles, segments))


def dimension_sources(doc, block, view, rows, circles):
    local_edges = None
    seen = set()
    for row, owner, parent_style, transform in rows:
        circle = row.get('sourceCircle')
        edges = row.get('sourceEdges')
        handle = row['handle']
        if handle in seen:
            continue
        entity = doc.entitydb.get(handle)
        if entity is None or entity.dxftype() != 'DIMENSION' or entity.dxf.owner != owner or (circle and edges):
            raise ValueError(f'跨块尺寸 #{handle} 来源异常，请重新读图')
        if entity.dxf.extrusion != (0, 0, 1) or (circle and circle['handle'] not in circles):
            valid = False
        elif entity.dimtype == DIM_LINEAR:
            if edges and local_edges is None:
                # 非连续边参与排歧，只有连续边可作为来源。
                local_edges = _edges(doc, {view.path: Matrix44()}, {view.path: True})
            valid = _linear_source(doc, block, entity, transform, circle, edges, local_edges)
        else:
            geometry = definition(entity)
            valid = (circle and geometry and abs(geometry[0].z - entity.dxf.defpoint4.z) <= TOL
                     and _circle_source(doc, block, circle, transform.transform(geometry[0]),
                                        geometry[1] * transform.ux.magnitude, geometry[2]))
        if not valid:
            raise ValueError(f'跨块尺寸 #{handle} 或来源几何已变化，请重新读图')
        seen.add(handle)
        yield entity, parent_style, transform


def _owned(doc, owner, handle, kinds):
    entity = doc.entitydb.get(handle)
    if entity is None or entity.dxftype() not in kinds or entity.dxf.owner != owner:
        raise ValueError(f'跨块标注 #{handle} 来源异常，请重新读图')
    return entity


def _landing(doc, block, vertices, transform, handle, circles):
    if handle not in circles:
        return False
    points = [transform.transform(vertex) for vertex in vertices]
    tip = points[0]
    if any(not all(map(isfinite, p)) or abs(p.z) > TOL for p in points):
        return False
    hits = []
    for circle in block:
        if circle.dxftype() != 'CIRCLE':
            continue
        center = circle.ocs().to_wcs(circle.dxf.center)
        normal = circle.dxf.extrusion.normalize()
        if abs((tip - center).dot(normal)) <= TOL and abs(tip.distance(center) - circle.dxf.radius) <= TOL:
            hits.append(circle)
    return (len(hits) == 1 and hits[0].dxf.handle == handle and _continuous(doc, hits[0])
            and hits[0].dxf.extrusion == (0, 0, 1))


def callout_sources(doc, block, rows, circles, style, limit):
    """同一来源文字可被多条引线和独立文字记录共同引用。"""
    seen = set()
    for row, owner, parent_style, transform in rows:
        handle = row.get('leaderHandle')
        text_handle = row.get('textHandle')
        if handle:
            leader = _owned(doc, owner, handle, ('LEADER', *MULTI_KINDS))
            if not style(doc, leader, *parent_style):
                continue
            if leader.dxftype() in MULTI_KINDS:
                paths = branches(leader)
                handles = row.get('branchCircles', [])
                if text_handle or len(paths) != len(handles):
                    raise ValueError(f'跨块多重引线 #{handle} 分支已变化，请重新读图')
            else:
                if not valid_leader(leader, TOL) or len(leader.vertices) > limit:
                    raise ValueError(f'跨块引线 #{handle} 落点与源圆不符，请重新读图')
                if text_handle and leader.dxf.annotation_handle not in (None, '0', text_handle):
                    raise ValueError(f'跨块引线 #{handle} 关联文字已变化，请重新读图')
                paths = [leader.vertices]
                handles = [row.get('sourceCircle', {}).get('handle')]
            for vertices, target in zip(paths, handles):
                if not _landing(doc, block, vertices, transform, target, circles):
                    raise ValueError(f'跨块引线 #{handle} 落点与源圆不符，请重新读图')
            if handle not in seen:
                seen.add(handle)
                yield leader, parent_style, transform
        elif not row.get('viewPath') or row.get('sourceCircle') or not text_handle:
            raise ValueError('跨块文字缺少来源，请重新读图')
        if text_handle:
            text = _owned(doc, owner, text_handle, ('TEXT', 'MTEXT'))
            if text_handle not in seen and style(doc, text, *parent_style):
                seen.add(text_handle)
                yield text, parent_style, transform
