"""以原图坐标核对端视图所属图框，在当前局部视图内投影可见边界。"""

from math import dist, isfinite
from xml.etree import ElementTree as ET

from ezdxf.math import Matrix44, Vec2

from cad_external_arc_outline import ArcOutline
from cad_external_ellipse import EllipseClip
from cad_external_layout import WIDTH
from cad_external_outline import Outline
from cad_external_viewport import _inverse_turn
from cad_external_views import EPS


class FrameAssignmentError(ValueError):
    """保留预览供用户检查原图，禁止按未核实的图框导出。"""


def model_rim(view, insert):
    rim = max(view.circles, key=lambda circle: circle.dxf.radius)
    center = Matrix44(insert['localToModel']).transform(rim.dxf.center)
    return center, rim.dxf.radius * getattr(view, 'scale', 1)


def model_to_local(point, origin, view):
    """模型原点已含块基点偏移，先撤销平移，再撤销块转角与比例。"""
    dx, dy = point[0] - origin[0], point[1] - origin[1]
    return Vec2(_inverse_turn(dx, dy, getattr(view, 'rotation', 0))) / getattr(view, 'scale', 1)


def _boundary(frame):
    return frame.outlines[0] if frame.outlines else Outline.rectangle(frame.bounds)


def assigned_frame(view, insert, frames):
    if not frames:
        return None
    center, radius = model_rim(view, insert)
    point = center.x, center.y
    found = []
    in_notch = False
    for frame in frames:
        if abs(frame.z - center.z) > EPS:
            continue
        left, bottom, right, top = frame.bounds
        if frame.outlines:
            outline = _boundary(frame)
            if not outline.contains(point) and outline.overlaps(point, radius):
                raise FrameAssignmentError('端视外圆超出图框，请核对原图')
        if left <= center.x <= right and bottom <= center.y <= top:
            boundary = _boundary(frame)
            if boundary.contains(point):
                found.append((frame, boundary))
            else:
                in_notch = True
    if not found:
        if in_notch:
            raise FrameAssignmentError('端视图位于图框缺口外，请核对原图')
        return None
    # 等大外包框仍可能存在切角差异，必须检查完整轮廓的包含关系。
    frame, boundary = min(found, key=lambda pair: pair[1].area)
    for other, enclosing in found:
        if other is frame:
            continue
        if enclosing.area <= boundary.area + EPS or not enclosing.contains_outline(boundary):
            raise FrameAssignmentError('端视图对应多个图框，请核对原图')
    if not boundary.contains(point, radius):
        raise FrameAssignmentError('端视外圆超出图框，请核对原图')
    return frame


def _draw_box(parent, bounds, y, height, color, title=False):
    left, top, right, bottom = bounds
    x1, x2 = max(0, left), min(WIDTH, right)
    y1, y2 = max(y, top), min(y + height, bottom)
    if x1 >= x2 or y1 >= y2:
        return
    if title:
        ET.SubElement(parent, 'rect', x=str(x1), y=str(y1), width=str(x2 - x1), height=str(y2 - y1),
                      fill=color, stroke='none', attrib={'fill-opacity': '0.16', 'data-reserved': 'title'})
        if x2 - x1 >= 116 and y2 - y1 >= 32:
            label = ET.SubElement(parent, 'text', x=str((x1 + x2) / 2), y=str(y1 + 22),
                                  stroke='none', fill='#475569', attrib={'font-size': '16', 'text-anchor': 'middle'})
            label.text = '标题栏预留区'
    # 局部截取不能把裁剪边界画成图框线。
    for x in (left, right):
        if x1 <= x <= x2:
            ET.SubElement(parent, 'line', x1=str(x), y1=str(y1), x2=str(x), y2=str(y2))
    for level in (top, bottom):
        if y1 <= level <= y2:
            ET.SubElement(parent, 'line', x1=str(x1), y1=str(level), x2=str(x2), y2=str(level))


def drawing_projection(points, circles, y, height, rotation):
    """模型几何、视口边界和气泡共用同一个局部坐标到像素的映射。"""
    def orient(point):
        return _inverse_turn(point[0], point[1], -rotation % 360)

    # 旋转圆心后再取半径范围，斜放时原包围框的对角点不能代表圆的极值。
    bounds = [orient(point) for point in points]
    for circle in circles:
        x, v = orient(circle.center)
        bounds.extend((x + d, v + d) for d in (-circle.radius, circle.radius))
    xs, ys = zip(*bounds)
    min_x, min_y = min(xs), min(ys)
    width, depth = max(xs) - min_x, max(ys) - min_y
    span = max(width, depth)
    if not isfinite(span) or span <= 0:
        raise ValueError('图块范围异常')
    scale = (height - 32) / span
    middle = y + height / 2
    dx, dy = width * scale / 2, depth * scale / 2

    def pixel(point):
        u, w = orient(point)
        x = (u - min_x) * scale - dx
        v = (w - min_y) * scale - dy
        return WIDTH / 2 + x, middle - v

    return pixel, scale


def boundary_shape(parent, clip):
    """模型裁剪与边框共用像素坐标中的同一条曲线。"""
    if isinstance(clip, EllipseClip):
        x, y = clip.center
        radius = clip.major.magnitude
        return ET.SubElement(parent, 'ellipse', cx=str(x), cy=str(y), rx=str(radius),
                             ry=str(radius * clip.ratio), transform=f'rotate({clip.major.angle_deg} {x} {y})')
    if isinstance(clip, ArcOutline):
        points = clip.points
        commands = [f'M{points[0][0]} {points[0][1]}']
        for i, bulge in enumerate(clip.bulges):
            end = points[(i + 1) % len(points)]
            x, y = end
            if not bulge:
                commands.append(f'L{x} {y}')
                continue
            # 映射到屏幕时已翻转凸度，使用屏幕坐标的正向扫掠标志。
            radius = dist(points[i], end) * (abs(bulge) + 1 / abs(bulge)) / 4
            commands.append(f'A{radius} {radius} 0 {int(abs(bulge) > 1)} {int(bulge > 0)} {x} {y}')
        return ET.SubElement(parent, 'path', d=' '.join(commands) + ' Z')
    if clip.points:
        return ET.SubElement(parent, 'polygon', points=' '.join(f'{x},{v}' for x, v in clip.points))
    x, v = clip.center
    return ET.SubElement(parent, 'circle', cx=str(x), cy=str(v), r=str(clip.radius))


def _draw_boundaries(group, clip, outlines, y, height):
    # 每条实边只保留落在其余约束内部的部分，避免切角和缺口被另一层图框贯穿。
    canvas = ET.SubElement(group, 'svg', x='0', y=str(y), width=str(WIDTH), height=str(height),
                           viewBox=f'0 {y} {WIDTH} {height}', overflow='hidden', fill='none')
    shapes = (*outlines, clip) if clip else outlines
    ids = []
    if len(shapes) > 1:
        defs = ET.SubElement(canvas, 'defs')
        for index, shape in enumerate(shapes):
            key = f'frame-{y}-{index}'
            ids.append(key)
            boundary_shape(ET.SubElement(defs, 'clipPath', id=key, clipPathUnits='userSpaceOnUse'), shape)
    for index, shape in enumerate(shapes):
        parent = canvas
        for other, key in enumerate(ids):
            if other != index:
                parent = ET.SubElement(parent, 'g', {'clip-path': f'url(#{key})'})
        edge = boundary_shape(parent, shape)
        if shape is not clip:
            edge.set('data-frame-outline', 'true')


def project_frame(parent, frame, origin, pixel, y, height, color, view=None, viewport=None):
    if frame is None:
        return None

    def project(box):
        left, bottom, right, top = box
        x, y = pixel(model_to_local((left, top), origin, view))
        u, v = pixel(model_to_local((right, bottom), origin, view))
        bounds = min(x, u), min(y, v), max(x, u), max(y, v)
        if not all(map(isfinite, bounds)) or bounds[0] >= bounds[2] or bounds[1] >= bounds[3]:
            raise ValueError('图框或标题栏范围无效')
        return bounds

    bounds = project(frame.bounds)
    reserved = tuple(project(box) for box in frame.reserved)

    def screen(point):
        return pixel(model_to_local(point, origin, view))

    outlines = tuple(outline.mapped(screen) for outline in frame.outlines)
    clip = viewport.clip if viewport else None
    if clip:
        clip = clip.mapped(screen)
    if parent is not None:
        key = '/'.join((*frame.path, frame.handle))
        group = ET.SubElement(parent, 'g', stroke=color, attrib={'data-frame': key, 'stroke-width': '1.5'})
        if clip or outlines:
            _draw_boundaries(group, clip, outlines, y, height)
        else:
            _draw_box(group, bounds, y, height, color)
        for box in reserved:
            _draw_box(group, box, y, height, color, title=True)
    if outlines:
        return bounds, reserved, clip, outlines
    return (bounds, reserved, clip) if clip else (bounds, reserved)
