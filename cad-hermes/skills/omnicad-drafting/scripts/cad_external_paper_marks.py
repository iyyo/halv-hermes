"""将纸面标注转换为端视图的局部绘制坐标，保留原图实体和标注原文。"""

from math import isfinite
from xml.etree import ElementTree as ET

from ezdxf.lldxf.const import DXFError
from ezdxf.math import Matrix44, Vec2
from ezdxf.math.clipping import ClippingRect2d
from ezdxf.xclip import XClip

from cad_external_annotation_text import Label, ink
from cad_external_annotations import MAX_PARTS, MAX_POINTS, Annotations, _mapped, _parts, _style
from cad_external_frame_view import FrameAssignmentError, boundary_shape, model_to_local
from cad_external_multileader import MULTI_KINDS
from cad_external_paper import inherited_layers
from cad_external_transform import planar
from cad_external_viewport import layer_key
from cad_external_views import EPS, MAX_ENTITIES
from cad_frame_role import frame_role
from cad_precision_callouts import MAX_INSERTS, _placement, _valid_label
from cad_precision_title import MAX_DEPTH


def _paper_entities(doc, layout):
    """按实例展开纸面标注。块内 0 层和 BYBLOCK 颜色沿各级引用继承。"""
    visited = inserts = 0

    def visit(space, parent, matrix, ancestors):
        nonlocal visited, inserts
        visited += len(space)
        if visited > MAX_ENTITIES:
            raise FrameAssignmentError('纸面实体数超限，请核对布局')
        for entity in space:
            kind = entity.dxftype()
            if kind not in ('TEXT', 'MTEXT', 'LEADER', 'DIMENSION', 'INSERT', *MULTI_KINDS):
                continue
            style = _style(doc, entity, *parent)
            if not style or frame_role(style[0]):
                continue
            if kind != 'INSERT':
                yield entity, style, matrix
                continue
            if frame_role(entity.dxf.name):
                continue
            inserts += 1
            if inserts > MAX_INSERTS:
                raise FrameAssignmentError('纸面标注图块实例超限，请核对布局')
            block = entity.block()
            if block is None or block.block.is_xref:
                raise FrameAssignmentError('纸面标注图块引用不完整，请核对布局')
            if len(ancestors) > MAX_DEPTH or block.block_record_handle in ancestors:
                raise FrameAssignmentError('纸面标注图块嵌套超限或循环引用，请核对布局')
            clip = XClip(entity)
            # 无标注的装饰块无需映射。遇到有效标注时才拒绝无法还原的实例。
            child = None
            if matrix is not None and entity.mcount == 1 and not (clip.has_clipping_path and clip.is_clipping_enabled):
                # matrix44 已扣除块基点，先从子块到父块，再映射到纸面。
                child = entity.matrix44() @ matrix
            yield from visit(block, style, child, ancestors | {block.block_record_handle})

    yield from visit(layout, ('0', ink(7)), Matrix44(), {layout.block_record_handle})


def _bounds(points):
    xs, ys = zip(*points)
    return min(xs), min(ys), max(xs), max(ys)


def _corners(box):
    left, bottom, right, top = box
    return ((left, bottom), (right, bottom), (right, top), (left, top))


def _intersection(a, b):
    left, top = max(a[0], b[0]), max(a[1], b[1])
    right, bottom = min(a[2], b[2]), min(a[3], b[3])
    if left <= right and top <= bottom:
        return left, top, right, bottom
    return None


def _extent(part, points, scale=1):
    left, top, right, bottom = _bounds(points)
    pad = 0 if isinstance(part, Label) else part.width * scale / 2
    return left - pad, top - pad, right + pad, bottom + pad


def _clip_model(parent, clip, key):
    """几何与模型标注共用用户坐标裁剪，图框和纸面叠加层留在组外。"""
    defs = ET.Element('defs')
    parent.insert(0, defs)
    path = ET.SubElement(defs, 'clipPath', id=key, clipPathUnits='userSpaceOnUse')
    boundary_shape(path, clip)
    reference = f'url(#{key})'
    for geometry in parent.findall('g[@data-model-geometry]'):
        geometry.set('clip-path', reference)
    return ET.SubElement(parent, 'g', {'clip-path': reference})


class _PaperMarks(Annotations):
    """纸面叠加层只参与显示与避让，避免其远端坐标改变端视缩放。"""

    def __init__(self, base, view, viewport):
        super().__init__(base.groups.copy(), base.points)
        self.base = base
        self.window = [model_to_local(p, view.origin, view) for p in _corners(viewport.model)]
        self.clip = viewport.clip
        if self.clip is not None:
            self.view = view
            self.clip_key = '-'.join(('model-clip', viewport.handle, *view.path))

    def paint(self, parent, pixel, scale, rotation=0, *, clip_bounds=None):
        model = parent
        if parent is not None and self.clip is not None:
            # 同一块每 20 项重复绘制，段顶坐标在整张 SVG 内唯一，预览和导出可复现。
            top = clip_bounds[1] if clip_bounds else pixel((0, 0))[1]
            clip = self.clip.mapped(lambda p: pixel(model_to_local(p, self.view.origin, self.view)))
            model = _clip_model(parent, clip, f'{self.clip_key}-{top}')
        # 保留完整模型避让几何，SVG 和 Excel 使用相同的保守边界。
        segments, boxes = self.base.paint(model, pixel, scale, rotation)
        window = _bounds(pixel(point) for point in self.window)
        bounds = _intersection(window, clip_bounds) if clip_bounds else window
        if not bounds or bounds[2] - bounds[0] <= EPS or bounds[3] - bounds[1] <= EPS:
            return segments, boxes
        overlay = []
        for kind, handle, parts in self.groups[len(self.base.groups):]:
            visible = [part for part in parts if _intersection(
                bounds, _extent(part, (pixel(p) for p in part.points), scale))]
            if visible:
                overlay.append((kind, handle, visible))
        if not overlay:
            return segments, boxes
        if parent is not None:
            x, y, right, bottom = bounds
            width, height = right - x, bottom - y
            # 局部 SVG 保持原坐标和完整文字、圆弧，裁掉越界部分。
            parent = ET.SubElement(parent, 'svg', x=str(x), y=str(y), width=str(width), height=str(height),
                                   viewBox=f'{x} {y} {width} {height}', overflow='hidden')
        lines, areas = Annotations(overlay, []).paint(parent, pixel, scale, rotation)
        clip = ClippingRect2d(Vec2(bounds[:2]), Vec2(bounds[2:]))
        for a, b in lines:
            for start, end in clip.clip_line(Vec2(a), Vec2(b)):
                segments.append((tuple(start), tuple(end)))
        for area in areas:
            overlap = _intersection(bounds, area)
            if overlap:
                boxes.append(overlap)
        return segments, boxes


def _checked_points(part):
    points = part.points
    if not points or not all(abs(v) <= 1e12 for point in points for v in point):
        raise FrameAssignmentError('纸面标注坐标异常，请核对布局')
    if not isfinite(part.width) or part.width < 0:
        raise FrameAssignmentError('纸面标注宽度异常，请核对布局')
    return points


def _check_picture(entity, parts):
    kind = entity.dxftype()
    if kind in ('LEADER', 'DIMENSION') and not any(not isinstance(p, Label) for p in parts):
        raise FrameAssignmentError('纸面标注缺少可见图形，请核对布局')
    if kind == 'DIMENSION' and entity.dxf.text != ' ':
        texts = [part.text for part in parts if isinstance(part, Label)]
        if not texts or any('<>' in text for text in texts):
            raise FrameAssignmentError('纸面标注缺少尺寸文字，请核对布局')


def paper_marks(doc, view, page, marks):
    if not page.viewport:
        return marks
    try:
        return _collect(doc, view, page, marks)
    except FrameAssignmentError:
        raise
    except (DXFError, ValueError, TypeError, ArithmeticError, AttributeError, LookupError) as exc:
        raise FrameAssignmentError('纸面标注读取异常，请核对布局') from exc


def _collect(doc, view, page, marks):
    viewport = page.viewport
    frozen = {layer_key(name) for name in doc.entitydb[viewport.handle].frozen_layers}
    inherited = inherited_layers(doc, view) if frozen else {}
    result = Annotations([], [])
    for group in marks.groups:
        dxf = doc.entitydb[group[1]].dxf
        layer = inherited.get(dxf.owner, '0') if dxf.layer == '0' else layer_key(dxf.layer)
        if layer in frozen:
            continue
        result.groups.append(group)
        result.points.extend(p for part in group[2] for p in part.points)
    layout = doc.layouts.get(page.layout)
    result = _PaperMarks(result, view, viewport)
    count = sum(len(row[2]) for row in result.groups)
    vertices = len(result.points)
    factor = 1 / (viewport.scale * getattr(view, 'scale', 1))
    rotation = (viewport.rotation + getattr(view, 'rotation', 0)) % 360
    reserved = page.frame.reserved if page.frame else ()

    def to_local(point):
        return model_to_local(viewport.to_model(point), view.origin, view)

    for entity, style, matrix in _paper_entities(doc, layout):
        kind = entity.dxftype()
        if kind == 'DIMENSION' and not entity.get_geometry_block():
            raise FrameAssignmentError('纸面标注缺少尺寸图形块，请核对布局')
        if kind in ('TEXT', 'MTEXT'):
            anchor, height = _placement(entity)
            raw = entity.text if kind == 'MTEXT' else entity.dxf.text
            if (len(raw) > 2048 or not 0 < height <= 1e6 or not all(map(isfinite, anchor))
                    or entity.dxf.extrusion != (0, 0, 1)):
                raise FrameAssignmentError('纸面标注文字异常，请核对布局')
            if not _valid_label(entity):
                continue
        mapping = planar(matrix) if matrix is not None else None
        if not mapping or mapping[1] % 90:
            raise FrameAssignmentError('纸面标注图块含裁剪、阵列或不支持的变换，请核对布局')

        def to_paper(point, transform=matrix):
            return Vec2(transform.transform(point))

        parts = []
        converted = []
        for part in _parts(doc, entity, style):
            count += 1
            if count > MAX_PARTS:
                raise FrameAssignmentError('纸面标注数量超限，请核对布局')
            part = _mapped(part, to_paper, *mapping)
            parts.append(part)
            extent = _extent(part, _checked_points(part))
            if not _intersection(extent, viewport.paper):
                continue
            # 视口正交，纸面文字框可直接在模型空间核对，避免旋转到块内再取外包框。
            if reserved:
                model = _bounds(viewport.to_model(p) for p in _corners(extent))
                if any(_intersection(model, box) == model for box in reserved):
                    continue
            local = _mapped(part, to_local, factor, -rotation)
            points = _checked_points(local)
            vertices += len(points)
            if vertices > MAX_POINTS:
                raise FrameAssignmentError('纸面标注顶点超限，请核对布局')
            converted.append(local)
        _check_picture(entity, parts)
        if converted:
            result.groups.append((kind, entity.dxf.handle, converted))
    return result
