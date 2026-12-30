"""读取多重引线的原始分支，首点为箭头落点，终点由同组引线共享。"""

from math import isfinite

from ezdxf.math import Vec3


MULTI_KINDS = ('MULTILEADER', 'MLEADER')
MAX_BRANCHES = 64
MAX_VERTICES = 256
EPS = 1e-7


def branches(entity) -> tuple[tuple[Vec3, ...], ...]:
    if entity.dxftype() not in MULTI_KINDS or not entity.has_mtext_content or entity.has_block_content:
        raise ValueError('多重引线须含内嵌文字')
    content = entity.get_mtext_content()
    if not content.strip() or len(content) > 2048 or entity.dxf.leader_type not in (1, 2):
        raise ValueError('多重引线文字或线型无效')
    context = entity.context
    normal = context.plane_x_axis.cross(context.plane_y_axis)
    if (not normal.magnitude or not context.plane_z_axis.isclose((0, 0, 1))
            or not 1 <= len(context.leaders) <= MAX_BRANCHES):
        raise ValueError('多重引线平面或引线组数量异常')
    anchor = context.mtext.insert
    if not all(map(isfinite, anchor)):
        raise ValueError('多重引线文字坐标异常')
    result = []
    count = 0
    for group in context.leaders:
        # 保留原始箭头落点供跨块归属。断点在渲染时核对，避免异常分支被扫描阶段静默丢弃。
        if not group.lines or len(result) + len(group.lines) > MAX_BRANCHES:
            raise ValueError('多重引线分支数量异常')
        end = group.last_leader_point
        if not all(map(isfinite, end)) or abs(end.z - anchor.z) > EPS:
            raise ValueError('多重引线末点异常')
        for line in group.lines:
            count += len(line.vertices)
            if not line.vertices or count > MAX_VERTICES:
                raise ValueError('多重引线分支顶点异常')
            points = tuple(Vec3(p) for p in line.vertices)
            if any(not all(map(isfinite, p)) or abs(p.z - anchor.z) > EPS for p in points):
                raise ValueError('多重引线分支坐标异常')
            if any(a.distance(b) <= EPS for a, b in zip(points, (*points[1:], end))):
                raise ValueError('多重引线分支退化')
            result.append(points)
    return tuple(result)
