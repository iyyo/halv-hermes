"""从多重引线原始上下文生成虚拟图元，绕开可能失真的代理图形。"""

from math import isfinite

from ezdxf.render.arrows import ARROWS
from ezdxf.render.mleader import RenderEngine

from cad_external_multileader import branches
from cad_external_multileader_breaks import check_breaks, split_branch


class _Renderer(RenderEngine):
    def add_leader_line(self, leader, line):
        first = len(self.entities)
        super().add_leader_line(leader, line)
        if leader.breaks or line.breaks:
            split_branch(self, leader, line, first)

    def create_arrow_block(self, name):
        # ezdxf 默认在源文档中创建箭头块。此处只读取已有自定义块。
        return name

    def add_arrow(self, name, location, direction, scale, color):
        if name.upper() not in ('_CLOSED_FILLED', '_CLOSEDFILLED'):
            return super().add_arrow(name, location, direction, scale, color)
        # 标准实心箭头直接生成 SOLID，避免套用同名、带 HATCH 的图纸块。
        for child in ARROWS.virtual_entities(ARROWS.closed_filled, location, scale, direction.angle_deg + 180,
                                            dxfattribs=self.leader_line_attribs(color)):
            if location.z:
                child.translate(0, 0, location.z)
            self.entities.append(child)


def _validate(entity, limit, z_offset):
    paths = branches(entity)
    context = entity.context
    text = context.mtext
    if abs(text.insert.z + z_offset) > 1e-6 or not text.extrusion.isclose((0, 0, 1)):
        raise ValueError('多重引线文字不在标注平面')
    if text.column_type or text.has_bg_fill:
        raise ValueError('不支持多重引线分栏或背景填充')
    if (not 0 < context.scale <= 1e12 or not 0 < context.char_height <= 1e6
            or not 0 <= context.arrow_head_size <= 1e12 or not 0 <= text.width <= 1e12
            or not 0 < text.text_direction.magnitude <= 1e12 or not 0 < text.line_spacing_factor <= 4
            or abs(text.text_direction.z) > 1e-6 or not 1 <= text.alignment <= 3):
        raise ValueError('多重引线文字或箭头参数异常')
    if len(entity.arrow_heads) > limit:
        raise ValueError('多重引线箭头数量超限')
    for group in context.leaders:
        if (not all(map(isfinite, group.dogleg_vector)) or not 0 <= group.dogleg_length <= 1e12
                or abs(group.dogleg_vector.z) > 1e-6):
            raise ValueError('多重引线基线参数异常')
    return paths


def multi_entities(entity, limit, z_offset):
    """仅生成虚拟副本，先限量并核对分支，再交给常规标注绘制及避让。"""
    try:
        paths = _validate(entity, limit, z_offset)
        renderer = _Renderer(entity, entity.doc)
        check_breaks(entity, renderer, limit)
        if renderer.leader_type not in (1, 2):
            raise ValueError('多重引线线型不支持')
        for handle in (renderer.arrow_head_handle, *renderer.arrow_heads.values()):
            if handle not in (None, '0'):
                block = entity.doc.entitydb.get(handle)
                if block is None or block.dxftype() != 'BLOCK_RECORD':
                    raise ValueError('多重引线箭头块缺失')
        children = renderer.run()
        if len(children) > limit:
            raise ValueError('多重引线子图元超限')
        kinds = [child.dxftype() for child in children]
        complete = (kinds.count('SPLINE') == len(paths) if renderer.leader_type == 2
                    else kinds.count('LINE') >= sum(map(len, paths)))
        if kinds.count('MTEXT') != 1 or not complete:
            raise ValueError('多重引线图形不完整')
        if z_offset:
            for child in children:
                child.translate(0, 0, z_offset)
        return children
    except ValueError:
        raise
    except Exception as exc:
        raise ValueError('多重引线上下文无法渲染') from exc
