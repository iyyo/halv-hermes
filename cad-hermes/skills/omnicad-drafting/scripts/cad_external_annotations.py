"""端视块本地可见标注及与 SVG 共用坐标的气泡避让几何。"""

from dataclasses import dataclass, replace
from math import ceil, isfinite, remainder
from xml.etree import ElementTree as ET

from ezdxf.colors import RGB
from ezdxf.document import Drawing
from ezdxf.math import Matrix44, Vec2, arc_angle_span_deg

from cad_external_annotation_text import Label, ink, labels, leader_text_frame
from cad_external_annotation_sources import callout_sources, dimension_sources, model_sources
from cad_external_leader import spline_points
from cad_external_multileader import MULTI_KINDS
from cad_external_multileader_render import multi_entities
from cad_external_transform import planar, planar_ref, projection_paths
from cad_external_views import MAX_ENTITIES, View
from cad_precision_source_circle import TOL, _translation, same_radius


MAX_PARTS = 1600
MAX_POINTS = 6000
MAX_COMPONENTS = 256


@dataclass
class Shape:
    kind: str
    color: RGB
    points: list
    radius: float = 0
    span: float = 0
    width: float = 0
    center: tuple[float, float] | None = None

    def paint(self, parent, pixel, scale, segments, boxes, rotation=0) -> None:
        pts = [pixel(p) for p in self.points]
        color = self.color.to_hex()
        solid = self.kind in ('SOLID', 'TRACE')
        if solid or self.width or self.kind == 'TEXT_FRAME':
            xs, ys = zip(*pts)
            pad = self.width * scale / 2
            boxes.append((min(xs) - pad, min(ys) - pad, max(xs) + pad, max(ys) + pad))
        if not solid:
            segments.extend(zip(pts, pts[1:]))
        if parent is None:
            return
        attrs = {'data-kind': self.kind, 'stroke': color, 'fill': 'none',
                 'stroke-width': str(max(1, self.width * scale))}
        x, y = pts[0]
        end_x, end_y = pts[-1]
        if self.kind == 'LINE':
            ET.SubElement(parent, 'line', attrs, x1=str(x), y1=str(y), x2=str(end_x), y2=str(end_y))
        elif self.kind == 'ARC':
            radius = self.radius * scale
            # pixel 将 Y 轴翻转，DXF 的逆时针弧对应 SVG sweep=0。
            flags = f'{int(abs(self.span) > 180)} {int(self.span < 0)}'
            ET.SubElement(parent, 'path', attrs, d=f'M{x} {y} A{radius} {radius} 0 {flags} {end_x} {end_y}')
        elif self.kind == 'CIRCLE' and self.center is not None:
            cx, cy = pixel(self.center)
            ET.SubElement(parent, 'circle', attrs, cx=str(cx), cy=str(cy), r=str(self.radius * scale))
        else:
            vertices = ' '.join(f'{a},{b}' for a, b in pts)
            if solid:
                ET.SubElement(parent, 'polygon', fill=color, points=vertices, attrib={'data-kind': self.kind})
            else:
                ET.SubElement(parent, 'polyline', attrs, points=vertices)

@dataclass
class Annotations:
    groups: list[tuple[str, str, list[Shape | Label]]]
    points: list[tuple[float, float]]

    def paint(self, parent: ET.Element | None, pixel, scale: float, rotation=0, *, clip_bounds=None) -> tuple[list, list]:
        """前端预览、SVG 和 Excel 均返回相同的绝对图纸坐标。"""
        if not isfinite(scale) or scale <= 0:
            raise ValueError('标注缩放无效')
        segments, boxes = [], []
        for kind, handle, parts in self.groups:
            group = None
            if parent is not None:
                group = ET.SubElement(parent, 'g', {'data-annotation': kind, 'data-handle': handle})
            for part in parts:
                part.paint(group, pixel, scale, segments, boxes, rotation)
        return segments, boxes


def _style(doc, entity, parent_layer, parent_color):
    dxf = entity.dxf
    name = parent_layer if dxf.layer == '0' else dxf.layer
    layer = doc.layers.get(name) if name in doc.layers else None
    if dxf.invisible or (layer and (layer.is_off() or layer.is_frozen())):
        return None
    if entity.rgb is not None:
        return name, entity.rgb
    if dxf.color == 0:
        return name, parent_color
    if dxf.color == 256:
        return name, (layer.rgb or ink(layer.color)) if layer else ink(7)
    return name, ink(dxf.color)


def _xy(point):
    if len(point) > 2 and (not isfinite(point[2]) or abs(point[2]) > 1e-6):
        raise ValueError('标注图元不在端视平面')
    return float(point[0]), float(point[1])


def _arc(entity, color):
    dxf = entity.dxf
    circle = entity.dxftype() == 'CIRCLE'
    start = 0 if circle else dxf.start_angle
    span = 360 if circle else arc_angle_span_deg(start, dxf.end_angle)
    if not (0 < dxf.radius <= 1e12 and 0 < span <= 360):
        raise ValueError('标注圆弧异常')
    # 仅避让用折线，额外采集象限点使缩放范围覆盖弧顶。
    count = ceil(span / 3)
    offsets = {span * i / count for i in range(count + 1)}
    offsets.update(a for a in ((q - start) % 360 for q in (0, 90, 180, 270)) if a < span)
    points = [_xy(p) for p in entity.vertices(start + a for a in sorted(offsets))]
    center = _xy(entity.ocs().to_wcs(dxf.center))
    return Shape('CIRCLE' if span == 360 else 'ARC', color, points, dxf.radius, span * dxf.extrusion.z,
                 center=center)


def _parts(doc, entity, style, depth=0, z_offset=0):
    layer, color = style
    dxf = entity.dxf
    kind = entity.dxftype()
    if kind == 'POINT':
        return
    if dxf.hasattr('extrusion') and not dxf.extrusion.isclose((0, 0, 1)):
        if kind not in ('ARC', 'CIRCLE', 'SOLID') or not dxf.extrusion.isclose((0, 0, -1)):
            raise ValueError('标注方向不支持')
    if kind in ('TEXT', 'MTEXT'):
        yield from labels(entity, color)
    elif kind == 'LINE':
        yield Shape(kind, color, [_xy(dxf.start), _xy(dxf.end)])
    elif kind in ('ARC', 'CIRCLE'):
        yield _arc(entity, color)
    elif kind in ('SOLID', 'TRACE'):
        yield Shape(kind, color, [_xy(p) for p in entity.wcs_vertices()])
    elif kind == 'LWPOLYLINE':
        if len(entity) > MAX_COMPONENTS or len(entity) < 2 or entity.has_arc:
            raise ValueError('标注多段线异常或含弧段')
        points = [_xy(p) for p in entity.vertices_in_wcs()]
        if entity.closed:
            points.append(points[0])
        yield Shape(kind, color, points, width=dxf.const_width)
    elif kind == 'SPLINE':
        points = [_xy(p) for p in spline_points(entity)]
        yield Shape(kind, color, points)
    elif kind in MULTI_KINDS:
        if depth:
            raise ValueError('不支持嵌套多重引线')
        for child in multi_entities(entity, MAX_COMPONENTS, z_offset):
            child_style = _style(doc, child, layer, color)
            if not child_style:
                raise ValueError('多重引线子图元不可见')
            parts = _parts(doc, child, child_style, depth + 1)
            first = next(parts, None)
            if first is None:
                raise ValueError('多重引线文字或图形缺失')
            if child.dxftype() == 'MTEXT':
                runs = [first, *parts]
                frame = leader_text_frame(entity, runs)
                if frame:
                    yield Shape('TEXT_FRAME', child_style[1], frame)
                yield from runs
            else:
                yield first
                yield from parts
    elif kind in ('DIMENSION', 'LEADER', 'INSERT'):
        if kind == 'DIMENSION':
            block = entity.get_geometry_block()
            if depth or len(block) > MAX_COMPONENTS:
                raise ValueError('尺寸图形块嵌套或超限')
        elif kind == 'LEADER':
            if depth or not 2 <= len(entity.vertices) <= MAX_COMPONENTS:
                raise ValueError('引线顶点缺失或超限')
        else:
            block = entity.block()
            if depth != 1 or not block or len(block) > MAX_COMPONENTS:
                raise ValueError('尺寸箭头块缺失、嵌套或超限')
        for index, child in enumerate(entity.virtual_entities()):
            if index >= MAX_COMPONENTS:
                raise ValueError('标注子图元超限')
            child_style = _style(doc, child, layer, color)
            if child_style:
                # 尺寸缓存可能在零高程，也可能在标注平面。只移动虚拟副本。
                if z_offset and kind == 'DIMENSION':
                    for key in ('start', 'insert', 'center', 'vtx0'):
                        if child.dxf.hasattr(key):
                            if abs(child.dxf.get(key).z + z_offset) <= TOL:
                                child.translate(0, 0, z_offset)
                            break
                yield from _parts(doc, child, child_style, depth + 1)
    else:
        raise ValueError(f'不支持的标注子图元 {kind}')


def _mapped(part, transform, factor, angle):
    if isinstance(part, Label):
        return replace(part, origin=transform(part.origin), angle=part.angle + angle,
                       width=part.width * factor, height=part.height * factor)
    points = [tuple(transform(p)) for p in part.points]
    center = tuple(transform(part.center)) if part.center is not None else None
    return replace(part, points=points, center=center, radius=part.radius * factor, width=part.width * factor)


def _to_local(part, matrix):
    # 只变换渲染副本，尺寸图形块与原始显示文字保持不变。
    factor = matrix.ux.magnitude
    angle = matrix.ux.angle_deg
    return _mapped(part, lambda p: Vec2(matrix.transform(p)), factor, angle)


def _check_path(doc, view):
    paths = [view.path[:i + 1] for i in range(len(view.path))]
    if not all(planar_ref(doc, path) for path in paths):
        raise ValueError('跨块标注需要纯平移或已核对的平面旋转、正等比缩放')
    if view.rotation or view.scale != 1 or all(_translation(doc, path) for path in paths):
        return
    # 父子变换抵消时报告没有 blockTransform，须核对完整实例路径，不能只认祖先。
    from cad_dwg_precision import precision_review

    report = precision_review(doc)
    paired, _ = projection_paths(report['viewMatches'])
    if report.get('viewMatchesIncomplete') or view.path not in paired:
        raise ValueError('非纯平移的跨块标注缺少成套视图配对，请重新读图')


def _sources(doc, view, dimensions, callouts, side):
    block = doc.blocks.get(view.name)
    if block is None or block.block_record_handle != view.block_handle or len(block) > MAX_ENTITIES:
        raise ValueError('端视图块缺失、已变化或超限')
    style = ('0', ink(7))
    ancestors = {}
    owner = doc.modelspace().block_record_handle
    if view.path[:1] == (owner,) and view.block_handle == owner:
        for entity in model_sources(block, view, side, callouts, dimensions):
            yield entity, style, None
        return
    refs = []
    for handle in view.path:
        ref = doc.entitydb.get(handle)
        if ref is None or ref.dxftype() != 'INSERT' or ref.dxf.owner != owner or ref.block() is None:
            raise ValueError('端视图引用缺失')
        ancestors[view.path[:len(refs)]] = (owner, style)
        refs.append(ref)
        owner = ref.block().block_record_handle
        style = _style(doc, ref, *style)
        if not style:
            return
    if owner != view.block_handle:
        raise ValueError('端视图引用已变化，请重新读图')
    for entity in block:
        if entity.dxftype() in ('TEXT', 'MTEXT', 'DIMENSION', 'LEADER', *MULTI_KINDS):
            yield entity, style, None

    transforms = None

    def projected(rows):
        nonlocal transforms
        for row in rows:
            source = row.get('sourceCircle') or row.get('sourceEdges')
            target = source['insertPath'] if source else row.get('viewPath')
            if not target or tuple(target) != view.path:
                continue
            path = tuple(row['insertPath'])
            if path not in ancestors:
                continue
            if transforms is None:
                # 从端视块向上累积，matrix44 已扣除各块基点。
                transforms = [Matrix44()] * (len(refs) + 1)
                _check_path(doc, view)
                for i in reversed(range(len(refs))):
                    inverse = refs[i].matrix44()
                    inverse.inverse()
                    transforms[i] = inverse @ transforms[i + 1]
                mapping = planar(transforms[0])
                if (not mapping or abs(remainder(mapping[1] + view.rotation, 360)) > 1e-8
                        or not same_radius(mapping[0] * view.scale, 1)):
                    raise ValueError('跨块标注变换与已核对的纯平移、旋转或缩放不符，请重新读图')
            owner, parent_style = ancestors[path]
            yield row, owner, parent_style, transforms[len(path)]

    circles = {circle.dxf.handle for circle in view.circles}
    yield from dimension_sources(doc, block, view, projected(dimensions), circles)
    yield from callout_sources(doc, block, projected(callouts), circles, _style, MAX_COMPONENTS)


def annotations(doc: Drawing, view: View, dimensions=(), callouts=(), *, side=None) -> Annotations:
    """读取本块标注和匹配到该实例的上级尺寸、引线与文字。"""
    result = Annotations([], [])
    count = 0
    for entity, style, transform in _sources(doc, view, dimensions, callouts, side):
        kind = entity.dxftype()
        source = _style(doc, entity, *style)
        if not source:
            continue
        handle = entity.dxf.handle
        if not handle:
            raise ValueError('原图标注缺少源句柄')
        if kind == 'DIMENSION' and not entity.get_geometry_block():
            raise ValueError(f'原图尺寸 #{handle} 缺少尺寸图形块，请重新读图')
        parts = []
        try:
            # _parts 在来源空间检查高程，逆矩阵的 Z 平移须先还原为来源单位。
            z_offset = transform.origin.z / transform.uz.z if transform is not None else 0
            if z_offset and kind in ('LEADER', 'TEXT', 'MTEXT'):
                entity = entity.copy()
                entity.translate(0, 0, z_offset)
            for part in _parts(doc, entity, source, z_offset=z_offset):
                if transform is not None:
                    part = _to_local(part, transform)
                count += 1
                points = part.points
                if count > MAX_PARTS or len(result.points) + len(points) > MAX_POINTS:
                    raise OverflowError('端视图标注数量超限')
                if not points or not all(abs(v) <= 1e12 for point in points for v in point):
                    raise ValueError('标注坐标异常')
                result.points.extend(points)
                parts.append(part)
        except OverflowError as exc:
            raise ValueError(f'端视图标注 #{handle} 数量或数值超限') from exc
        except (ValueError, TypeError, ArithmeticError, AttributeError, LookupError) as exc:
            raise ValueError(f'原图标注 {kind} #{handle} 读取不完整，请核对图形块、坐标和数量') from exc
        if kind in ('LEADER', 'DIMENSION') and not any(isinstance(p, Shape) for p in parts):
            raise ValueError(f'原图 {kind} #{handle} 缺少可见图形')
        if kind == 'DIMENSION' and entity.dxf.text != ' ':
            texts = [p.text for p in parts if isinstance(p, Label)]
            if not texts or any('<>' in text for text in texts):
                raise ValueError(f'原图尺寸 #{handle} 缺少实际显示文字')
        if parts:
            result.groups.append((kind, handle, parts))
    return result
