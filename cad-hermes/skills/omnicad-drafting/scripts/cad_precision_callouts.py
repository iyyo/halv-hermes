"""关联模型或祖先块中的 LEADER 与其下级实例圆、同空间文字。"""

from dataclasses import dataclass, field
from math import isfinite
import re

from ezdxf.lldxf.encoding import decode_dxf_unicode
from ezdxf.math import Matrix44, Vec3

from cad_external_leader import valid_leader
from cad_external_multileader import MULTI_KINDS, branches
from cad_external_transform import orthogonal_ref, planar_ref, projection_paths
from cad_external_views import _continuous, _visible
from cad_precision_source_circle import MAX_CIRCLE_INSTANCES, TOL, _rigid, _translation
from cad_precision_title import MAX_DEPTH, MAX_ENTITIES, _LABEL


MAX_INSERTS = 500
MAX_LEADERS = 200
MAX_VERTICES = 256
MAX_TEXTS = 4000
_TITLE = re.compile(
    r'标题栏|图名|图纸名称|制图|设计|审核|校对|批准|签字|日期|比例|页码|共\s*\d+\s*张|'
    r'\b(?:title|drawing|dwg|drawn|checked|approved|date|sheet|scale|revision)\b', re.I)


@dataclass
class _Space:
    path: tuple
    matrix: Matrix44
    usable: bool
    circles: list = field(default_factory=list)
    leaders: list = field(default_factory=list)
    texts: dict = field(default_factory=dict)
    inverse: Matrix44 | None = None
    source_allowed: bool = True
    multileaders: list = field(default_factory=list)


def _spaces(doc, inserts, paired=(), scaled=(), *, matches=()):
    if len(inserts) > MAX_INSERTS:
        raise ValueError('引线图块实例超限')
    root = _Space((), Matrix44(), True)
    spaces = {(): root}
    owners = {(): doc.modelspace().block_record_handle}
    if matches:
        paired, scaled = (), ()
    allowed = {path[:depth] for path in paired for depth in range(1, len(path) + 1)}
    scaled_prefixes = {path[:depth] for path in scaled for depth in range(1, len(path) + 1)}
    projected, prefixes = projection_paths(matches)
    rigid = {(): True}
    translated = {(): True}
    for row in inserts:
        path = tuple(row['path'])
        if not path or len(path) > MAX_DEPTH or path in spaces or path[:-1] not in spaces:
            raise ValueError('引线图块路径异常')
        parent = spaces[path[:-1]]
        ref = doc.entitydb.get(path[-1])
        if (ref is None or ref.dxftype() != 'INSERT' or ref.dxf.owner != owners[parent.path]
                or ref.mcount != 1 or ref.block() is None):
            raise ValueError('引线图块引用异常')
        owners[path] = ref.block().block_record_handle
        matrix = ref.matrix44() @ parent.matrix
        check = _rigid if path in allowed else _translation
        rigid[path] = rigid[parent.path] and check(doc, path)
        translated[path] = rigid[path] and translated[parent.path] and ref.dxf.rotation == 0
        usable = rigid[path] or (parent.usable and (
            (path in prefixes and planar_ref(doc, path))
            or (path in scaled_prefixes and orthogonal_ref(doc, path))))
        source = translated[path] or path in paired or path in scaled or path in projected
        spaces[path] = _Space(path, matrix, usable, source_allowed=source)
    return spaces


def _scan(doc, spaces):
    visited = leaders = circles = texts = 0
    for path, space in spaces.items():
        layout = doc.entitydb[path[-1]].block() if path else doc.modelspace()
        for entity in layout:
            visited += 1
            if visited > MAX_ENTITIES:
                raise ValueError('引线关联遍历超限')
            kind = entity.dxftype()
            if kind == 'INSERT' and (*path, entity.dxf.handle) not in spaces:
                raise ValueError('引线关联图块遍历不完整')
            if kind == 'CIRCLE':
                circles += 1
                if circles > MAX_CIRCLE_INSTANCES:
                    raise ValueError('引线关联圆实例超限')
                center = entity.ocs().to_wcs(entity.dxf.center)
                normal = entity.dxf.extrusion.normalize()
                radius = entity.dxf.radius
                if not all(map(isfinite, (*center, *normal, radius))) or radius <= 0:
                    raise ValueError('引线关联圆几何异常')
                space.circles.append((center, normal, radius, entity))
            elif kind in MULTI_KINDS and space.usable and _visible(doc, entity):
                try:
                    paths = branches(entity)
                except (ValueError, ArithmeticError):
                    continue
                leaders += len(paths)
                if leaders > MAX_LEADERS:
                    raise ValueError('引线或顶点数量超限')
                space.multileaders.append((entity, paths))
            elif kind == 'LEADER' and space.usable and _visible(doc, entity):
                leaders += 1
                if leaders > MAX_LEADERS or len(entity.vertices) > MAX_VERTICES:
                    raise ValueError('引线或顶点数量超限')
                space.leaders.append(entity)
            elif kind in ('TEXT', 'MTEXT') and space.usable and _visible(doc, entity):
                texts += 1
                if texts > MAX_TEXTS:
                    raise ValueError('引线候选文字数量超限')
                space.texts[entity.dxf.handle] = entity
        if space.circles:
            # 非平移实例仍要逆变换回本地圆排歧，包括缩放后的椭圆。
            space.inverse = space.matrix.copy()
            space.inverse.inverse()


def _source(doc, spaces, parent, start):
    hit = None
    for space in spaces:
        if space.inverse is None:
            continue
        point = space.inverse.transform(start)
        for center, normal, radius, circle in space.circles:
            delta = point - center
            if abs(delta.dot(normal)) > TOL or abs(delta.magnitude - radius) > TOL:
                continue
            # 同层、其他分支、隐藏和裁剪的圆均能否决唯一性。
            path = space.path
            if (hit is not None or not space.usable or not space.source_allowed or len(path) <= len(parent)
                    or path[:len(parent)] != parent or not _continuous(doc, circle)
                    or circle.dxf.extrusion != (0, 0, 1) or abs(center.z) > TOL):
                return None
            hit = {'insertPath': list(path), 'handle': circle.dxf.handle}
    return hit


def _placement(text):
    if text.dxftype() == 'MTEXT':
        return text.dxf.insert, text.dxf.char_height
    return text.get_placement()[1], text.dxf.height


def _valid_label(text):
    dxf = text.dxf
    mtext = text.dxftype() == 'MTEXT'
    raw = text.text if mtext else dxf.text
    if len(raw) > 2048 or dxf.extrusion != (0, 0, 1):
        return False
    anchor, height = _placement(text)
    if not 0 < height <= 1e6 or not all(map(isfinite, anchor)):
        return False
    value = decode_dxf_unicode(text.plain_text()).strip()
    return bool(value) and not any(_LABEL.match(line.strip()) or _TITLE.search(line)
                                   for line in value.splitlines())


def _text_handle(leader, texts, end):
    handle = leader.dxf.annotation_handle
    if handle and handle != '0':
        # 显式引用断裂、跨空间或指向非文字时，不替换成附近的其他文字。
        return handle if handle in texts and abs(texts[handle][0].z - end.z) <= TOL else None
    found = None
    for candidate, (anchor, height) in texts.items():
        if abs(anchor.z - end.z) <= TOL and anchor.distance(end) <= height / 2 + TOL:
            if found is not None:
                return None
            found = candidate
    return found


def _multi_notes(doc, spaces, space):
    # 同一条说明只绘制一次。全部箭头必须唯一落到同一实例，避免截取或误配分支。
    for entity, paths in space.multileaders:
        hits = [_source(doc, spaces.values(), space.path, space.matrix.transform(path[0])) for path in paths]
        if not all(hits) or any(hit['insertPath'] != hits[0]['insertPath'] for hit in hits):
            continue
        note = {'insertPath': list(space.path), 'leaderHandle': entity.dxf.handle,
                'viewPath': hits[0]['insertPath'], 'branchCircles': [hit['handle'] for hit in hits]}
        if len(hits) == 1:
            note['sourceCircle'] = hits[0]
        yield note


def scan_callouts(doc, inserts, paired=(), scaled=(), *, matches=()) -> tuple[list[dict], dict[tuple, _Space]]:
    """同步保留同一次遍历的实例、文字和圆，供详图排歧及气泡避让使用。"""
    if not inserts:
        return [], {}
    spaces = _spaces(doc, inserts, paired, scaled, matches=matches)
    _scan(doc, spaces)
    result = []
    for space in spaces.values():
        result.extend(_multi_notes(doc, spaces, space))
        if not space.leaders:
            continue
        texts = {handle: _placement(text) for handle, text in space.texts.items() if _valid_label(text)}
        for leader in space.leaders:
            if not valid_leader(leader, TOL):
                continue
            circle = _source(doc, spaces.values(), space.path, space.matrix.transform(leader.vertices[0]))
            if circle is None:
                continue
            row = {'insertPath': list(space.path), 'leaderHandle': leader.dxf.handle, 'sourceCircle': circle}
            handle = _text_handle(leader, texts, Vec3(leader.vertices[-1]))
            if handle:
                row['textHandle'] = handle
            result.append(row)
    return result, spaces
