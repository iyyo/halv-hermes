"""在纸面布局内查找完整呈现端视图的视口，统一到模型单位后排布。"""

from dataclasses import dataclass, replace
from math import hypot

from ezdxf.lldxf.encoding import decode_dxf_unicode
from ezdxf.math import Matrix44, Vec2, convex_hull_2d, is_point_in_polygon_2d

from cad_external_arc_outline import ArcOutline
from cad_external_clip import Clip
from cad_external_ellipse import EllipseClip
from cad_external_frame import Frame, paper_frames
from cad_external_outline import Outline
from cad_external_frame_view import FrameAssignmentError, assigned_frame, model_rim
from cad_external_viewport import Viewport, check_viewport_evidence, layer_key, viewports
from cad_external_views import EPS


@dataclass(frozen=True)
class Placement:
    frame: Frame | None
    caption: str
    viewport: Viewport | None = None
    layout: str = ''


class ViewportEvidenceError(FrameAssignmentError):
    """卖鱼佬返回的视口与同版原图无法互证。"""


def viewport_metadata(pages, choices):
    metadata = {}
    if isinstance(pages, ViewportEvidenceError):
        metadata['viewportWarning'] = str(pages)
    if choices:
        metadata['viewportChoices'] = choices
    return metadata


def paper_views(doc, data=None):
    pages = []
    for layout in doc.layouts:
        if not layout.is_any_paperspace:
            continue
        try:
            windows = viewports(doc, layout)
            if not windows:
                continue
            if len(pages) + len(windows) > 200:
                raise ValueError('图纸空间视口数量超限')
            borders = paper_frames(doc, layout)
        except ValueError as exc:
            return FrameAssignmentError(f'请核对布局 {layout.name} 的图框和视口：{exc}')
        pages.extend((layout, viewport, borders) for viewport in windows)
    if data is not None and 'maiyulaoViewports' in data:
        try:
            check_viewport_evidence(doc, pages, data['maiyulaoViewports'])
        except ValueError as exc:
            return ViewportEvidenceError(f'卖鱼佬视口待核：{exc}')
    return pages


def _box(box, viewport):
    x, y = viewport.to_model(box[:2])
    u, v = viewport.to_model(box[2:])
    return min(x, u), min(y, v), max(x, u), max(y, v)


def _project(frame, viewport, z):
    return replace(frame, bounds=_box(frame.bounds, viewport), z=z,
                   outlines=tuple(outline.mapped(viewport.to_model) for outline in frame.outlines),
                   reserved=tuple(_box(box, viewport) for box in frame.reserved))


def _contains(box, point, radius):
    x, y = point.x, point.y
    return min(x - box[0], y - box[1], box[2] - x, box[3] - y) >= radius - EPS


def _overlaps(box, center, radius):
    # 圆心到视口最近点的距离，同时覆盖边缘与角部裁切，排除外切。
    dx = max(box[0] - center.x, 0, center.x - box[2])
    dy = max(box[1] - center.y, 0, center.y - box[3])
    return hypot(dx, dy) < radius - EPS


def _cropped(viewport, center, radius):
    if not _overlaps(viewport.model, center, radius):
        return False
    clip = viewport.clip
    if not clip or clip.overlaps((center.x, center.y), radius):
        return True
    # 凹口可裁掉整个端视圆。只拦截凸包内的缺口，保留与视口相离的模型图。
    return (isinstance(clip, Clip) and bool(clip.points)
            and is_point_in_polygon_2d(Vec2(center), convex_hull_2d(clip.points)) > 0)


def _path(frame):
    return '/'.join((*frame.path, frame.handle))


def viewport_selections(data, groups):
    selected = data.get('viewports', {})
    paths = {'/'.join(path) for path in groups}
    if not isinstance(selected, dict) or not selected.keys() <= paths or any(
            not isinstance(handle, str) for handle in selected.values()):
        raise ValueError('视口选择与源图块路径不符')
    return selected


def inherited_layers(doc, view):
    """块内 0 层沿本次 INSERT 路径继承，模型直画实体保留原图层。"""
    layers = {}
    if view.path[:1] == (doc.modelspace().block_record_handle,):
        return layers
    parent = '0'
    for handle in view.path:
        ref = doc.entitydb[handle]
        if ref.dxf.layer != '0':
            parent = layer_key(ref.dxf.layer)
        layers[ref.block().block_record_handle] = parent
    return layers


def _visible_pages(doc, view, complete):
    inherited = inherited_layers(doc, view)
    layers = set(inherited.values())
    layers.update(layer_key(c.dxf.layer) for c in view.circles)
    layers.update(layer_key(doc.entitydb[line[2]].dxf.layer) for line in view.lines)
    if inherited and '0' not in inherited.values():
        layers.discard('0')
    for page in complete:
        frozen = doc.entitydb[page[1].handle].frozen_layers
        if layers.isdisjoint(layer_key(name) for name in frozen):
            yield page


def _clip_type(clip):
    if isinstance(clip, EllipseClip):
        return 'ellipse'
    if isinstance(clip, ArcOutline):
        return 'arc'
    return 'polygon' if clip.points else 'circle'


def _choose(view, candidates, selected, choices):
    matches = [page for page in candidates if page[1].handle == selected]
    invalid = selected is not None and len(matches) != 1
    if choices is not None and (len(candidates) > 1 or invalid):
        options = []
        for layout, window, _ in candidates:
            option = {'handle': window.handle, 'layout': decode_dxf_unicode(layout.name),
                      'scale': window.scale, 'rotation': window.rotation}
            if window.clip:
                option['clip'] = _clip_type(window.clip)
            options.append(option)
        choices.append({'path': '/'.join(view.path), 'options': options})
    if invalid:
        raise FrameAssignmentError('所选视口已失效，请重新选择或清除')
    if matches:
        return matches[0]
    if len(candidates) > 1:
        raise FrameAssignmentError('多个视口完整显示端视图，请选择视口')
    return candidates[0] if candidates else None


def placement(doc, view, insert, borders, pages, selected=None, choices=None):
    if isinstance(pages, FrameAssignmentError):
        if selected is not None and choices is not None:
            choices.append({'path': '/'.join(view.path), 'options': []})
        raise pages
    if view.path[:1] == (doc.modelspace().block_record_handle,):
        insert = {'localToModel': list(Matrix44())}
    center, radius = model_rim(view, insert)
    point = center.x, center.y
    complete = [page for page in pages if _contains(page[1].model, center, radius)
                and (not page[1].clip or page[1].clip.contains(point, radius))]
    candidates = list(_visible_pages(doc, view, complete)) if complete else []
    page = _choose(view, candidates, selected, choices)
    model = assigned_frame(view, insert, borders)
    caption = '    ·    图框  ' + _path(model) if model else ''
    if page is None:
        if complete:
            raise FrameAssignmentError('视口冻结了端视图几何所在图层，请核对布局')
        if any(_cropped(viewport, center, radius) for _, viewport, _ in pages):
            raise FrameAssignmentError('端视外圆被视口裁切，请核对布局')
        return Placement(model, caption)
    layout, viewport, frames = page
    projected = [_project(frame, viewport, center.z) for frame in frames if abs(frame.z) <= EPS]
    paper = assigned_frame(view, insert, projected)
    if projected and not paper:
        raise FrameAssignmentError('端视图位于纸面图框外，请核对布局')
    name = decode_dxf_unicode(layout.name)
    caption += f'    ·    布局 {name}    视口 {viewport.handle}    比例 {viewport.scale:.6g}×'
    if viewport.rotation:
        caption += f'    旋转 {viewport.rotation}°'
    if viewport.clip:
        labels = {'ellipse': '椭圆视口', 'arc': '含弧视口', 'polygon': '多边形视口', 'circle': '圆形视口'}
        caption += '    ' + labels[_clip_type(viewport.clip)]
    if paper:
        caption += '    纸面图框 ' + _path(paper)
    limits = [viewport.model]
    reserved = set()
    active = [frame for frame in (paper, model) if frame]
    outlines = []
    complex_frame = any(frame.outlines for frame in active)
    for frame in active:
        limits.append(frame.bounds)
        reserved.update(frame.reserved)
        if complex_frame:
            outlines.extend(frame.outlines or (Outline.rectangle(frame.bounds),))
    if complex_frame and not viewport.clip:
        outlines.append(Outline.rectangle(viewport.model))
    bounds = tuple(fn(values) for fn, values in zip((max, max, min, min), zip(*limits)))
    source = paper or model or Frame(viewport.handle, (), bounds, center.z)
    frame = replace(source, bounds=bounds, reserved=tuple(sorted(reserved)), outlines=tuple(outlines))
    return Placement(frame, caption, viewport, layout.name)
