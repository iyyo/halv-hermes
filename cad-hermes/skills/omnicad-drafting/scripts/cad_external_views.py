"""Conservative, read-only orthographic candidates for separately inserted DWG views."""

from bisect import bisect_left
from collections import Counter, defaultdict
from dataclasses import dataclass
from itertools import pairwise
from math import dist, isclose, isfinite
from operator import itemgetter

from ezdxf.document import Drawing
from ezdxf.math import Matrix44, Vec2

from cad_external_detail import attach_details
from cad_external_multileader import MULTI_KINDS
from cad_external_transform import enlargements, planar, planar_ref
from cad_frame_role import frame_role

# Coordinate comparison in drawing units, independent of displayed dimension rounding.
EPS = 1e-6
MAX_VIEWS = 64
MAX_ENTITIES = 2000
MAX_CIRCLES = 200
MAX_GAP_DIAMETERS = 3
MAX_OFFSET_RATIO = 0.01


@dataclass
class View:
    path: tuple[str, ...]
    name: str
    block_handle: str
    origin: tuple[float, float]
    circles: list
    lines: list
    rotation: float = 0
    scale: float = 1
    elevation: float = 0

    def source(self, *, side=False) -> dict:
        if self.path == (self.block_handle,):
            return {'insertPath': list(self.path), 'viewName': '模型空间侧视' if side else '模型空间端视',
                    'modelSpace': True}
        return {'insertPath': list(self.path), 'viewName': self.name}


def _visible(doc, entity) -> bool:
    if entity is None or entity.dxf.invisible or not entity.dxf.handle:
        return False
    layer = doc.layers.get(entity.dxf.layer) if entity.dxf.layer in doc.layers else None
    return not layer or not (layer.is_off() or layer.is_frozen())


def _continuous(doc, entity) -> bool:
    if not _visible(doc, entity):
        return False
    style = entity.dxf.linetype.upper()
    if style == 'BYLAYER' and entity.dxf.layer in doc.layers:
        style = doc.layers.get(entity.dxf.layer).dxf.linetype.upper()
    return style == 'CONTINUOUS'


def _unclipped(doc, path) -> bool:
    from ezdxf.xclip import XClip

    for handle in path:
        entity = doc.entitydb.get(handle)
        if not _visible(doc, entity):
            return False
        clip = XClip(entity)
        if clip.has_clipping_path and clip.is_clipping_enabled:
            return False
    return True


def _polyline_edges(entity):
    """Keep original vertex numbers, including a closing edge but never an arc chord."""
    if len(entity) > MAX_ENTITIES:
        raise ValueError('多段线顶点数超限')
    if len(entity) < 2 or entity.has_width or not entity.dxf.extrusion.isclose((0, 0, 1)):
        return
    if entity.dxftype() == 'LWPOLYLINE':
        if abs(entity.dxf.elevation) > EPS:
            return
        vertices = [(x, y, bulge) for x, y, _, _, bulge in entity]
    else:
        if not entity.is_2d_polyline or entity.dxf.flags & 6 or abs(entity.dxf.elevation.z) > EPS:
            return
        vertices = [(v.dxf.location.x, v.dxf.location.y, v.dxf.bulge) for v in entity.vertices]
    if not all(isfinite(value) for vertex in vertices for value in vertex):
        raise ValueError('多段线顶点异常')
    if entity.is_closed:
        vertices.append(vertices[0])
    for index, (start, end) in enumerate(pairwise(vertices), 1):
        if start[2] == 0:
            yield start[:2], end[:2], entity.dxf.handle, index


def _view(doc: Drawing, insert: dict, geometry=None) -> View | None:
    from cad_external_model import ProjectionGeometry

    matrix = Matrix44(insert['localToModel'])
    mapping = planar(matrix)
    if not mapping or mapping[0] <= EPS:
        return None
    block = doc.blocks.get(insert['name'])
    circles, lines = (geometry or ProjectionGeometry(doc)).block(block)
    if not (circles or lines):
        return None
    return View(tuple(insert['path']), insert['name'], block.block_record_handle,
                tuple(matrix.origin)[:2], circles, lines, mapping[1], float(format(mapping[0], '.15g')),
                matrix.origin.z)


def _edges(view: View, axis: int) -> list:
    edges = []
    for start, end, handle, segment in view.lines:
        low, high = sorted((start[1 - axis], end[1 - axis]))
        if abs(start[axis] - end[axis]) <= EPS and high - low > EPS:
            edges.append((start[axis], low, high, handle, segment))
    return edges


def _profile(side: View, axis: int):
    """Require one outer span, with no geometry beyond its projected sides."""
    edges = _edges(side, axis)
    if len(edges) < 4:
        return None
    left = min(edge[0] for edge in edges)
    right = max(edge[0] for edge in edges)
    outline = [edge for edge in edges if abs(edge[0] - left) <= EPS or abs(edge[0] - right) <= EPS]
    if len(outline) != 2:
        return None
    # 外轮廓沿用原顺序，只有孔边查找需要按投影坐标排序。
    edges.sort(key=itemgetter(0))
    bounds = min(edge[1] for edge in edges), max(edge[2] for edge in edges)
    return edges, outline, right - left, bounds


def _unique_edge(edges, target):
    # 目标值两侧各取最近两条即可判重，仍按原始差值核对容差。
    index = bisect_left(edges, target, key=itemgetter(0))
    nearby = edges[max(0, index - 2):index + 2]
    hits = [edge for edge in nearby if abs(edge[0] - target) <= EPS]
    return hits[0] if len(hits) == 1 else None


def _pair(edges: list, center: float, radius: float):
    a = _unique_edge(edges, center - radius)
    b = _unique_edge(edges, center + radius)
    if a is None or b is None:
        return None
    if abs(a[1] - b[1]) > EPS or abs(a[2] - b[2]) > EPS:
        return None
    return [a[3], b[3]], [a[4], b[4]], a[1], a[2]


def _match(face: View, side: View, axis: int, outer, *, section=None, profile=None) -> dict:
    if (face.rotation != side.rotation or (not section and not isclose(face.scale, side.scale, rel_tol=1e-10))
            or abs(face.elevation - side.elevation) > EPS):
        return {}
    profile = profile or _profile(side, axis)
    if not profile:
        return {}
    edges, outline, span, bounds = profile
    radius = outer.dxf.radius
    if abs(span - 2 * radius) > EPS:
        return {}
    center = (outline[0][0] + outline[1][0]) / 2
    origin = outer.dxf.center
    body_start, body_end = outline[0][1:3]
    if not section:
        # Small drafting shifts are allowed only after registering both concentric diameters.
        diameter = 2 * radius
        # 先把侧视原点还原到端视局部坐标，尺寸和边段号始终取原块。
        offset = (Vec2(side.origin) - Vec2(face.origin)).rotate_deg(-face.rotation) / face.scale
        if abs(center + offset[axis] - origin[axis]) > diameter * MAX_OFFSET_RATIO:
            return {}
        plane = origin[1 - axis] - offset[1 - axis]
        if bounds[0] <= plane + radius and bounds[1] >= plane - radius:
            return {}

        # Measure separation against the registered body, not a stray line near the face.
        gap = max(body_start - plane, plane - body_end) - radius
        if gap > diameter * MAX_GAP_DIAMETERS:
            return {}
    matched = {}
    references = 0
    circles = [c for c in face.circles if c.dxf.handle in section] if section else face.circles
    for circle in circles:
        delta = circle.dxf.center[axis] - origin[axis]
        pair = _pair(edges, center + delta, circle.dxf.radius)
        if not pair:
            continue
        # Equal projected holes on opposite sides of the face are indistinguishable.
        if any(other is not circle and abs(other.dxf.radius - circle.dxf.radius) <= EPS
               and abs(other.dxf.center[axis] - circle.dxf.center[axis]) <= EPS for other in circles):
            continue
        handles, segments, start, end = pair
        if dist(circle.dxf.center, origin) <= EPS:
            if circle is not outer and min(abs(end - body_start), abs(start - body_end)) > EPS:
                continue
            references += 1
        elif abs(start - body_start) > EPS or abs(end - body_end) > EPS:
            continue
        model_axis = 1 - axis if face.rotation in (90, 270) else axis
        matched[circle.dxf.handle] = {**side.source(side=True), 'axis': 'xy'[model_axis], 'edgeHandles': handles}
        if face.rotation % 90:
            matched[circle.dxf.handle]['axisAngle'] = round((face.rotation + axis * 90) % 180, 10)
        if section:
            matched[circle.dxf.handle]['section'] = section[circle.dxf.handle]
        if any(segments):
            matched[circle.dxf.handle]['edgeSegments'] = segments
    if references < 2 or outer.dxf.handle not in matched:
        return {}
    return matched


def _detail_entities(doc, block):
    if len(block) > MAX_ENTITIES:
        raise ValueError('详图块实体数超限')
    for entity in block:
        if (entity.dxftype() in ('LWPOLYLINE', 'POLYLINE') and _continuous(doc, entity)
                and not frame_role(entity.dxf.layer)):
            yield entity
        elif (entity.dxftype() in ('LEADER', 'TEXT', 'MTEXT', 'CIRCLE', *MULTI_KINDS)
                and _visible(doc, entity) and not frame_role(entity.dxf.layer)):
            yield entity


def projection_views(doc: Drawing, inserts: list[dict]):
    """先按几何核对正投影，再用成套视图路径关联尺寸和引线。"""
    if len(inserts) > MAX_VIEWS:
        raise ValueError('视图数量超限')
    if any(not all(map(isfinite, item['localToModel'])) for item in inserts):
        raise ValueError('视图变换矩阵异常')
    # 图签中的标志可能与法兰同为同心圆，也可能在下级块中。
    excluded = {item['path'][-1] for item in inserts
                if frame_role(item['name']) or frame_role(doc.entitydb[item['path'][-1]].dxf.layer)}
    valid = {item['path'][-1] for item in inserts if planar_ref(doc, item['path'])}
    valid -= excluded
    visible = [item for item in inserts if valid.issuperset(item['path'])]
    copies, independent, enlarged = enlargements(doc, visible, EPS)
    from cad_external_model import ProjectionGeometry, mixed_view
    geometry = ProjectionGeometry(doc)
    views = []
    circle_count = 0
    for item in visible:
        if tuple(item['path']) in enlarged:
            continue
        view = _view(doc, item, geometry)
        if view is None:
            continue
        circle_count += len(view.circles)
        if circle_count > MAX_CIRCLES:
            raise ValueError('视图圆数量超限')
        views.append(view)
    if views:
        direct = mixed_view(doc, geometry)
        if direct and circle_count + len(direct.circles) <= MAX_CIRCLES:
            views.append(direct)
    faces = [view for view in views if len(view.circles) >= 2]
    from cad_external_section import section_projections
    reserved, sections = section_projections(doc, faces, views, visible)
    candidates = defaultdict(list)
    uses = Counter()
    eligible = []
    for face in faces:
        outer = max(face.circles, key=lambda c: c.dxf.radius)
        if any(dist(c.dxf.center, outer.dxf.center) + c.dxf.radius > outer.dxf.radius + EPS
               for c in face.circles):
            continue
        eligible.append((face, outer))
    # 同一侧视同一轴只展开一次，匹配仍按各端视的实例变换逐一排歧。
    for side in views:
        if not eligible or side.path in reserved or len(side.lines) < 4:
            continue
        for axis in (0, 1):
            profile = _profile(side, axis)
            if not profile:
                continue
            for face, outer in eligible:
                if side is face:
                    continue
                match = _match(face, side, axis, outer, profile=profile)
                if match:
                    candidates[face.path, axis].append((side.path, match))
                    uses[side.path] += 1

    result = []
    for face in faces:
        links = defaultdict(list)
        for axis in (0, 1):
            options = candidates[face.path, axis]
            if len(options) != 1:
                continue
            path, match = options[0]
            if uses[path] != 1:
                continue
            for handle, projection in match.items():
                links[handle].append(projection)
        for handle, projection in sections.get(face.path, {}).items():
            links[handle].append(projection)
        for circle in face.circles:
            handle = circle.dxf.handle
            if handle in links:
                row = {**face.source(), 'circleHandle': handle, 'diameter': 2 * circle.dxf.radius,
                       'projections': links[handle]}
                if face.rotation or face.scale != 1:
                    row['blockTransform'] = {'rotation': face.rotation, 'scale': face.scale}
                if face.block_handle in copies:
                    row['enlargements'] = copies[face.block_handle]
                result.append(row)
    return result, faces, independent


def view_matches(doc: Drawing, inserts: list[dict], callouts=(), spaces=None, *, projections=None) -> list[dict]:
    """Return view candidates only. Never infer a machining or inspection decision."""
    result, faces, independent = projections if projections is not None else projection_views(doc, inserts)
    if result and independent:
        sources_used = {tuple(row['insertPath']) for row in result}
        independent = [item for item in independent if tuple(item['insertPath']) not in sources_used]
        faces = [face for face in faces if face.path != (face.block_handle,)
                 and (face.scale <= 1 + EPS or face.path in sources_used)]
        sources = [(face.path, _detail_entities(doc, doc.blocks.get(face.name))) for face in faces]
        # Unlinked detail titles in model space or a parent can still make a label ambiguous.
        ancestors = {face.path[:depth] for face in faces for depth in range(len(face.path))}
        for path, space in (spaces or {}).items():
            if path in ancestors:
                sources.append((path, [*space.texts.values(), *(e for e, _ in space.multileaders)]))
        targets = []
        for item in independent:
            ref = doc.entitydb[item['insertPath'][-1]]
            targets.append(({**item, 'viewName': ref.dxf.name}, _detail_entities(doc, ref.block())))
        external = [(note, doc.entitydb[note['textHandle']]) for note in callouts if 'textHandle' in note]
        external.extend((note, doc.entitydb[note['leaderHandle']]) for note in callouts
                        if 'branchCircles' in note and 'sourceCircle' in note)
        attach_details(result, sources, targets, EPS, external)
    return result
