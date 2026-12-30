"""唯一端视轮廓内的文字及紧邻轮廓的明确说明，仅用于显示和避让。"""

from math import hypot
import re

from ezdxf.lldxf.encoding import decode_dxf_unicode
from ezdxf.math import Vec2, Vec3

from cad_external_annotation_text import ink, labels
from cad_external_frame import _collect
from cad_external_transform import planar
from cad_external_views import _continuous, _view
from cad_frame_role import frame_role
from cad_precision_callouts import _placement, _valid_label
from cad_precision_source_circle import TOL


_VIEW = re.compile(r'(?:法兰)?(?:端视|主视|正视|端面)(?:图)?|(?:END|FRONT|FACE)\s+VIEW', re.I)
_NOTE = re.compile(
    r'去毛刺|倒角|倒钝|均布|通孔|盲孔|螺纹孔|沉孔|锪平|钻孔|攻丝|'
    r'\b(?:THRU|THROUGH|TYP|DEBURR|CHAMFER|DRILL|TAP|CBORE|CSK|PCD)\b|'
    r'(?:^|\s)(?:\d+\s*[-×X]\s*)?(?:[ØΦ⌀]|M)\s*\d', re.I)
_METADATA = re.compile(
    r'图签|图框|图号|版次|版本|材料|重量|代号|名称|技术要求|明细栏|'
    r'\b(?:REV|PART|MATERIAL|WEIGHT|BOM|TITLE|BORDER|STAMP)\b', re.I)


def _bounds(space):
    # 非平移、隐藏或裁剪的圆仍可造成归属歧义，按变换后外包框保守排除。
    matrix = space.matrix
    dx, dy, dz = [matrix.transform_direction(axis) for axis in
                  ((1, 0, 0), (0, 1, 0), (0, 0, 1))]
    sx, sy = hypot(dx.x, dy.x, dz.x), hypot(dx.y, dy.y, dz.y)
    boxes = []
    for point, _, radius, _ in space.circles:
        center = matrix.transform(point)
        boxes.append((center.x - sx * radius, center.y - sy * radius,
                      center.x + sx * radius, center.y + sy * radius))
    left, bottom, right, top = zip(*boxes)
    return min(left), min(bottom), max(right), max(top)


def _independent(space, text, anchor, height):
    if not _valid_label(text):
        return False
    for leader in space.leaders:
        if leader.dxf.annotation_handle == text.dxf.handle:
            return False
        if leader.vertices and anchor.distance(Vec3(leader.vertices[-1])) <= height / 2 + TOL:
            return False
    return True


def _overlap(a, b):
    return a[0] <= b[2] and b[0] <= a[2] and a[1] <= b[3] and b[1] <= a[3]


def _distance(a, b):
    """两个轴对齐包围框的最短距离，点可表示为零尺寸框。"""
    return hypot(max(0, a[0] - b[2], b[0] - a[2]), max(0, a[1] - b[3], b[1] - a[3]))


def _description(doc, parent, text, view_name):
    # 0 层依次继承引用的图层。标题栏中的文字即使命中机械词也不能转给视图。
    layer = text.dxf.layer
    for handle in reversed(parent.path):
        ref = doc.entitydb[handle]
        if frame_role(ref.dxf.name) or frame_role(ref.dxf.layer):
            return False
        if layer == '0':
            layer = ref.dxf.layer
    if frame_role(layer) or _METADATA.search(decode_dxf_unicode(layer)):
        return False
    value = decode_dxf_unicode(text.plain_text()).strip()
    if len(value) > 80 or _METADATA.search(value):
        return False
    if _VIEW.fullmatch(value) or (len(value) >= 3 and value.casefold() == view_name.casefold()):
        return True
    return all(_NOTE.search(line) for line in value.splitlines())


def _neighbors(doc, spaces, bounds):
    # 圆形视图之外，侧视/剖视可能只有直线和多段线。统一在模型空间排歧。
    boxes = list(bounds.items())
    for path, space in spaces.items():
        if not path:
            continue
        ref = doc.entitydb[path[-1]]
        if frame_role(ref.dxf.name) or frame_role(ref.dxf.layer):
            continue
        view = _view(doc, {'path': path, 'name': ref.dxf.name, 'localToModel': list(space.matrix)})
        if view and view.lines:
            points = [space.matrix.transform(p) for line in view.lines for p in line[:2]]
            xs, ys, _ = zip(*points)
            boxes.append((path, (min(xs), min(ys), max(xs), max(ys))))
    # 复用图框模块的标题栏网格识别，覆盖文字在 0 层、外框在图签层的情形。
    transforms = ((path, space.matrix) for path, space in spaces.items())
    titles = [frame for role, frame in _collect(doc, doc.modelspace(), transforms) if role == 'title']
    return boxes, titles


def _nearby(box, center, radius, height):
    # 整段估算框须在圆外。只取上下左右紧邻区域，拒绝远处说明和角落文字。
    x, y = center.x, center.y
    gap = _distance(box, (x, y, x, y)) - radius
    if not TOL < gap <= min(.3 * radius, 4 * height):
        return False
    far_x = max(abs(box[0] - x), abs(box[2] - x))
    far_y = max(abs(box[1] - y), abs(box[3] - y))
    if hypot(far_x, far_y) > 1.65 * radius:
        return False
    offset = min(abs((box[0] + box[2]) / 2 - x), abs((box[1] + box[3]) / 2 - y))
    return offset <= .4 * radius


def _leader_at_box(parent, box, center, height):
    # 无显式文字句柄的引线也可能停在字串中间或末尾。
    for leader in parent.leaders:
        if leader.vertices:
            end = parent.matrix.transform(leader.vertices[-1])
            if abs(end.z - center.z) <= TOL and _distance(box, (end.x, end.y, end.x, end.y)) <= height / 2:
                return True
    return False


def _unique(path, box, center, radius, neighbors):
    boxes, titles = neighbors
    if any(abs(frame.z - center.z) <= TOL and _overlap(box, frame.bounds) for frame in titles):
        return False
    for other, bounds in boxes:
        if other == path:
            continue
        span = max(bounds[2] - bounds[0], bounds[3] - bounds[1])
        if _distance(box, bounds) <= .3 * max(radius, span / 2) + TOL:
            return False
    return True


def free_text(doc, spaces, matches):
    faces = {tuple(row['insertPath']) for row in matches}
    if not faces:
        return []
    bounds = {path: _bounds(space) for path, space in spaces.items() if space.circles}
    neighbors = None
    result = []
    for path in sorted(faces):
        face = spaces[path]
        mapping = planar(face.matrix)
        if not face.usable or not face.source_allowed or not mapping:
            continue
        circles = [(point, radius) for point, normal, radius, entity in face.circles
                   if normal == (0, 0, 1) and abs(point.z) <= TOL and _continuous(doc, entity)]
        if not circles:
            continue
        point, radius = max(circles, key=lambda item: item[1])
        center = face.matrix.transform(point)
        radius *= mapping[0]
        name = decode_dxf_unicode(doc.entitydb[path[-1]].dxf.name)
        others = [box for key, box in bounds.items() if key != path and _overlap(box, bounds[path])]
        for depth in range(len(path)):
            parent = spaces[path[:depth]]
            if not parent.usable:
                continue
            for handle, text in parent.texts.items():
                anchor, height = _placement(text)
                point = parent.matrix.transform(anchor)
                distance = point.distance(center)
                if abs(point.z - center.z) > TOL or distance > 1.65 * radius:
                    continue
                if not _independent(parent, text, anchor, height):
                    continue
                outside = distance > radius
                if outside and not _description(doc, parent, text, name):
                    continue
                if anchor.z:
                    text = text.copy()
                    text.translate(0, 0, -anchor.z)
                points = [Vec2(parent.matrix.transform(p)) for part in labels(text, ink(7)) for p in part.points]
                if not points:
                    continue
                xs, ys = zip(*points)
                box = min(xs), min(ys), max(xs), max(ys)
                if outside:
                    size = height * parent.matrix.ux.magnitude
                    nearby = _nearby(box, center, radius, size)
                    if not nearby and mapping[1] % 90:
                        # 成套视图的上下左右随块旋转。用原始字框顶点绕圆心回转，保持模型单位。
                        offsets = [(p - Vec2(center)).rotate_deg(-mapping[1]) for p in points]
                        dx, dy = zip(*offsets)
                        aligned = min(dx), min(dy), max(dx), max(dy)
                        nearby = _nearby(aligned, Vec2(), radius, size)
                    if not nearby or _leader_at_box(parent, box, center, size):
                        continue
                    if neighbors is None:
                        neighbors = _neighbors(doc, spaces, bounds)
                    if not _unique(path, box, center, radius, neighbors):
                        continue
                elif (any(p.distance(Vec2(center)) >= radius - TOL for p in points)
                      or any(_overlap(box, other) for other in others)):
                    continue
                result.append({'insertPath': list(parent.path), 'viewPath': list(path), 'textHandle': handle})
    return result
