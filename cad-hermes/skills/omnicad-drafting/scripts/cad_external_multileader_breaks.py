"""按原始分支的段号，在 ezdxf 已扣除箭头长度的直线段上开缺口。"""

from collections import defaultdict
from math import isfinite

from ezdxf.math import Vec3

from cad_external_multileader import EPS


def check_breaks(entity, renderer, limit):
    # 共用基线由 ezdxf 在每条分支末尾分别绘制，限额按展开后的缺口数计算。
    count = 0
    for group in entity.context.leaders:
        if not group.breaks and not any(line.breaks for line in group.lines):
            continue
        if entity.dxf.leader_type != 1 or renderer.leader_type != 1:
            raise ValueError('多重引线仅支持直线段断点')
        if not group.has_last_leader_line:
            raise ValueError('多重引线断点缺少分支末点')
        if group.breaks and (not entity.dxf.has_dogleg or not renderer.has_dogleg
                             or not group.has_horizontal_attachment or not group.has_dogleg_vector
                             or not EPS < group.dogleg_vector.magnitude <= 1e12
                             or group.dogleg_length <= EPS or len(group.breaks) % 2):
            raise ValueError('多重引线基线断点缺少有效基线或端点')
        for line in group.lines:
            if len(line.breaks) > 3 * limit:
                raise ValueError('多重引线断点数量超限')
            count += len(group.breaks) // 2 + sum(not isinstance(p, int) for p in line.breaks) // 2
            if count > limit:
                raise ValueError('多重引线断点数量超限')


def _indexed(line):
    # DXF 90 为从箭头起算的零基段号，后接一对或多对 11/12 世界坐标。
    cuts = defaultdict(list)
    index = None
    pending = False
    for item in line.breaks:
        if type(item) is int:
            if pending or not 0 <= item < len(line.vertices):
                raise ValueError('多重引线断点段号或端点数量异常')
            index = item
            pending = True
        else:
            if index is None:
                raise ValueError('多重引线断点缺少段号')
            cuts[index].append(item)
            pending = len(cuts[index]) % 2 != 0
    if pending:
        raise ValueError('多重引线断点缺少端点')
    return cuts


def _pieces(start, end, points):
    delta = end - start
    length = delta.magnitude
    if not isfinite(length) or length <= EPS:
        raise ValueError('多重引线断点所在段退化')
    axis = delta / length
    distances = []
    for point in points:
        if not isinstance(point, Vec3) or not all(map(isfinite, point)):
            raise ValueError('多重引线断点坐标异常')
        offset = point - start
        distance = offset.dot(axis)
        if not EPS < distance < length - EPS or offset.cross(axis).magnitude > EPS:
            raise ValueError('多重引线断点超出可见直线段')
        distances.append(distance)
    gaps = sorted((min(a, b), max(a, b)) for a, b in zip(distances[::2], distances[1::2]))
    previous = 0
    for left, right in gaps:
        if left - previous <= EPS or right - left <= EPS:
            raise ValueError('多重引线断点重叠或退化')
        yield start + axis * previous, start + axis * left
        previous = right
    yield start + axis * previous, end


def split_branch(renderer, leader, line, first):
    """只替换当前分支末尾的 LINE，保留箭头、文字和下划线。"""
    vertices = renderer.leader_vertices(leader, line.vertices, renderer.has_dogleg)
    count = len(vertices) - 1
    offset = len(renderer.entities) - count
    if offset < first:
        raise ValueError('多重引线断点缺少对应线段')
    cuts = _indexed(line)
    if len(line.vertices) - 1 in cuts and vertices[len(line.vertices)].distance(leader.last_leader_point) > EPS:
        raise ValueError('多重引线末段断点缺少明确终点')
    if leader.breaks:
        if count != len(line.vertices) + 1:
            raise ValueError('多重引线基线断点对应关系异常')
        cuts[count - 1] = leader.breaks
    segments = renderer.entities[offset:]
    del renderer.entities[offset:]
    for index, segment in enumerate(segments):
        if (segment.dxftype() != 'LINE' or segment.dxf.end.distance(vertices[index + 1]) > EPS
                or (index and segment.dxf.start.distance(vertices[index]) > EPS)):
            raise ValueError('多重引线断点与渲染线段不匹配')
        if index not in cuts:
            renderer.entities.append(segment)
            continue
        for start, end in _pieces(segment.dxf.start, segment.dxf.end, cuts[index]):
            renderer.add_dxf_line(start, end, line.color)
