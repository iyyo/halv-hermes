"""端视图引线的共同几何约束与样条取点。"""

from math import isfinite

from ezdxf.math import Vec3


def valid_leader(entity, tolerance):
    kind = entity.dxf.path_type
    if kind not in (0, 1) or entity.dxf.normal_vector != (0, 0, 1):
        return False
    if not (3 if kind else 2) <= len(entity.vertices) <= 256:
        return False
    points = Vec3.list(entity.vertices)
    if any(not all(map(isfinite, p)) or abs(p.z - points[0].z) > tolerance for p in points):
        return False
    if points[0].distance(points[-1]) <= tolerance or points[0].distance(points[1]) <= tolerance:
        return False
    # 重合的相邻拟合点会使样条的切向或参数退化。
    return not kind or all(a.distance(b) > tolerance for a, b in zip(points, points[1:]))


def spline_points(entity):
    """对照、气泡避让和导出共用同一条 CAD 拟合曲线。"""
    if max(len(entity.fit_points), len(entity.control_points)) > 256:
        raise ValueError('标注样条超限')
    return entity.construction_tool().approximate(96)
