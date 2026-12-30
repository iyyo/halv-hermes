"""纸面视口及裁剪边界与模型 XY 平面的坐标约定。"""

from dataclasses import dataclass, replace
from math import isclose, isfinite, remainder
from sys import float_info

from ezdxf.document import Drawing
from ezdxf.layouts import Paperspace
from ezdxf.lldxf import const
from ezdxf.lldxf.encoding import decode_dxf_unicode
from ezdxf.math import Vec2

from cad_external_clip import Boundary, Clip, paper_clip

Bounds = tuple[float, float, float, float]
Point = tuple[float, float]


def _inverse_turn(x, y, rotation):
    if rotation == 90:
        return y, -x
    if rotation == 180:
        return -x, -y
    if rotation == 270:
        return -y, x
    if rotation:
        return tuple(Vec2(x, y).rotate_deg(-rotation))
    return x, y


@dataclass(frozen=True)
class Viewport:
    handle: str
    paper: Bounds
    model: Bounds
    scale: float
    rotation: int
    clip: Boundary | None = None

    def to_model(self, point: Point) -> Point:
        """以两空间矩形中心为基准，反向旋转并还原比例，允许外推图框。"""
        px, py, right, top = self.paper
        mx, my, xmax, ymax = self.model
        dx = (point[0] - px - (right - px) / 2) / self.scale
        dy = (point[1] - py - (top - py) / 2) / self.scale
        x, y = _inverse_turn(dx, dy, self.rotation)
        return mx + (xmax - mx) / 2 + x, my + (ymax - my) / 2 + y


def _bounds(x, y, width, height) -> Bounds:
    box = x - width / 2, y - height / 2, x + width / 2, y + height / 2
    if not all(map(isfinite, box)) or box[0] >= box[2] or box[1] >= box[3]:
        raise ValueError('图纸空间视口范围无效')
    return box


def _viewport(dxf) -> Viewport:
    if dxf.flags & const.VSF_PERSPECTIVE_MODE:
        raise ValueError(f'视口 #{dxf.handle} 为透视视图')
    if dxf.flags & (const.VSF_FRONT_CLIPPING | const.VSF_BACK_CLIPPING):
        raise ValueError(f'视口 #{dxf.handle} 含前后裁剪')
    direction = dxf.view_direction_vector
    if not all(map(isfinite, direction)) or direction.z <= 0 or direction.x or direction.y:
        raise ValueError(f'视口 #{dxf.handle} 不是正向俯视')
    angle = dxf.view_twist_angle
    if not isfinite(angle) or abs(angle - round(angle / 90) * 90) > 1e-7:
        raise ValueError(f'视口 #{dxf.handle} 扭转角须为 90 度的整数倍')
    rotation = round(angle / 90) * 90 % 360
    dimensions = ('width', 'height', 'view_height')
    if (not dxf.hasattr('center') or not dxf.hasattr('view_center_point')
            or not all(dxf.hasattr(k) and 0 < dxf.get(k) < float('inf') for k in dimensions)):
        raise ValueError(f'视口 #{dxf.handle} 缺少有效中心或尺寸')
    scale = dxf.height / dxf.view_height
    if not isfinite(scale) or scale <= 0:
        raise ValueError(f'视口 #{dxf.handle} 比例无效')
    paper = _bounds(dxf.center.x, dxf.center.y, dxf.width, dxf.height)
    # DXF 组码 12 为视图坐标系中心，组码 17 为模型空间目标点。
    # 先将中心反向旋转，再叠加目标点，目标点本身不参与旋转。
    center = dxf.view_center_point
    x, y = _inverse_turn(center.x, center.y, rotation)
    target = dxf.view_target_point
    width, height = dxf.width / scale, dxf.view_height
    if rotation in (90, 270):
        width, height = height, width
    model = _bounds(target.x + x, target.y + y, width, height)
    return Viewport(dxf.handle, paper, model, scale, rotation)


def viewports(doc: Drawing, layout: Paperspace) -> list[Viewport]:
    """仅返回当前纸面布局内可见的业务视口，保留实体句柄。"""
    if layout.doc is not doc or not layout.is_any_paperspace:
        raise ValueError('请选择当前图纸的纸面布局')
    result = []
    ids = set()
    for entity in layout.query('VIEWPORT'):
        dxf = entity.dxf
        # 视口边界可单独关层，模型内容是否显示由视口自身控制。
        if dxf.invisible or dxf.flags & const.VSF_TURN_VIEWPORT_OFF:
            continue
        if (dxf.id == 1 and dxf.status <= 1) or (dxf.hasattr('status') and dxf.status <= 0):
            continue
        # ezdxf 会为缺失的组码 68、69 分别提供 0、2，不能据此退回模型或认领视口。
        if not dxf.hasattr('status') or not dxf.hasattr('id') or dxf.id <= 1 or dxf.id in ids:
            raise ValueError(f'视口 #{dxf.handle} 状态或编号缺失、无效或重复')
        ids.add(dxf.id)
        if (not dxf.handle or dxf.owner != layout.block_record_handle or entity.doc is not doc
                or doc.entitydb.get(dxf.handle) is not entity):
            raise ValueError('视口与纸面布局归属不符')
        viewport = _viewport(dxf)
        handle = dxf.clipping_boundary_handle
        clipped = bool(dxf.flags & const.VSF_NON_RECTANGULAR_CLIPPING)
        if clipped != (handle not in (None, '0')):
            raise ValueError(f'视口 #{dxf.handle} 非矩形裁剪标志与边界不符')
        if clipped:
            boundary = doc.entitydb.get(handle)
            if (boundary is None or not boundary.is_alive or boundary.doc is not doc
                    or boundary.dxf.owner != layout.block_record_handle):
                raise ValueError(f'视口 #{dxf.handle} 裁剪边界缺失或与纸面布局归属不符')
            clip = paper_clip(boundary, viewport.paper)
            viewport = replace(viewport, clip=clip.mapped(viewport.to_model))
        result.append(viewport)
    return result


def layer_key(name):
    return decode_dxf_unicode(name).casefold()


def _number(value):
    return type(value) in (int, float) and abs(value) <= float_info.max


def _coordinates(values, expected):
    return (isinstance(values, list) and len(values) == len(expected)
            and all(_number(v) and abs(v - ref) <= 1e-6 for v, ref in zip(values, expected)))


def _same_polygon(points, expected):
    # 两个内核可从不同顶点起步、方向相反，但不能重排边或用外包框替代凹口。
    if not isinstance(points, list) or len(points) != len(expected):
        return False
    for start, vertex in enumerate(expected):
        if not _coordinates(points[0], vertex):
            continue
        for step in (1, -1):
            if all(_coordinates(p, expected[(start + step * i) % len(expected)]) for i, p in enumerate(points)):
                return True
    return False


def _check_window(raw, window, row):
    label = f'视口 #{window.handle}'
    if type(row.get('id')) is not int or row['id'] != raw.dxf.id:
        raise ValueError(f'{label} 编号不符')
    angle = row.get('twist_deg')
    if (row.get('non_plan') is not False or row.get('perspective') is not False
            or not _number(angle) or abs(remainder(angle - window.rotation, 360)) > 1e-7):
        raise ValueError(f'{label} 投影方向或扭转角不符')
    # scale_ratio 为四舍五入后的显示文字，使用原始比例复核。
    scale = row.get('lambda')
    if not _number(scale) or not isclose(scale, window.scale, rel_tol=1e-9):
        raise ValueError(f'{label} 比例不符')
    frozen = row.get('frozen_layers_in_vp')
    if (not isinstance(frozen, list) or not all(isinstance(name, str) and name for name in frozen)
            or {layer_key(name) for name in frozen} != {layer_key(name) for name in raw.frozen_layers}):
        raise ValueError(f'{label} 冻结图层不符')
    if not _coordinates(row.get('paper_bbox'), window.paper):
        raise ValueError(f'{label} 纸面范围不符')
    if window.clip is None:
        bounds = window.model
        left, bottom, right, top = bounds
        polygon = ((left, bottom), (right, bottom), (right, top), (left, top))
    elif isinstance(window.clip, Clip) and window.clip.points:
        bounds = window.clip.bounds
        polygon = window.clip.points
    else:
        raise ValueError(f'{label} 曲线裁剪不能仅凭多边形核对')
    if (not _coordinates(row.get('clip_model_bbox'), bounds)
            or not _same_polygon(row.get('clip_model_polygon'), polygon)):
        raise ValueError(f'{label} 模型裁剪范围不符')


def check_viewport_evidence(doc, pages, evidence):
    """复核同一原图 cad_eval 返回的全布局 viewports 数据。"""
    if (not isinstance(evidence, dict) or evidence.get('ok') is not True
            or evidence.get('degraded') or evidence.get('truncated')):
        raise ValueError('卖鱼佬视口查询未成功')
    rows = evidence.get('result')
    if not isinstance(rows, list) or len(rows) != len(pages):
        raise ValueError('卖鱼佬视口清单缺失或数量不符')
    expected = {(decode_dxf_unicode(layout.name), window.handle): window for layout, window, _ in pages}
    for row in rows:
        if (not isinstance(row, dict) or not isinstance(row.get('layout'), str)
                or not isinstance(row.get('handle'), str)):
            raise ValueError('卖鱼佬视口缺少布局或句柄')
        window = expected.pop((row['layout'], row['handle'].upper()), None)
        if window is None:
            raise ValueError('卖鱼佬视口布局或句柄不符、重复')
        _check_window(doc.entitydb[window.handle], window, row)
