"""简单直边图框的包含、净距和相交判定，允许凹槽与共边。"""

from dataclasses import dataclass, field
from math import fsum, isfinite

from ezdxf.math import Vec2, intersection_line_line_2d, is_point_in_polygon_2d


Point = tuple[float, float]
Bounds = tuple[float, float, float, float]
MAX_VERTICES = 256
EPS = 1e-7


def _point(point):
    if isinstance(point, Vec2):
        result = point
    else:
        try:
            x, y = point
            result = Vec2(float(x), float(y))
        except (TypeError, ValueError, OverflowError) as exc:
            raise ValueError('图框需要二维坐标') from exc
    if not isfinite(result.x) or not isfinite(result.y):
        raise ValueError('图框坐标必须有限')
    return result


def _padding(value):
    if not isfinite(value) or value < 0:
        raise ValueError('图框检测半径或余量无效')
    return max(0.0, value - EPS)


def _inside(box, point, padding):
    left, bottom, right, top = box
    return (left + padding <= point.x <= right - padding
            and bottom + padding <= point.y <= top - padding)


class _Edge:
    __slots__ = ('a', 'b', 'line', 'axis', 'length', 'bounds')

    def __init__(self, a, b):
        self.a, self.b = a, b
        self.line = a, b
        self.length = a.distance(b)
        if not isfinite(self.length) or self.length <= EPS:
            raise ValueError('图框含退化边')
        self.axis = (b - a) / self.length
        self.bounds = min(a.x, b.x), min(a.y, b.y), max(a.x, b.x), max(a.y, b.y)

    def distance(self, point):
        offset = point - self.a
        along = offset.dot(self.axis)
        if along <= 0:
            return offset.magnitude
        if along >= self.length:
            return point.distance(self.b)
        return abs(offset.det(self.axis))

    def intersection(self, other):
        return intersection_line_line_2d(self.line, other.line, virtual=False, abs_tol=0.0)


def _nearby(edges, bounds, margin):
    left, bottom, right, top = bounds
    left, bottom, right, top = left - margin, bottom - margin, right + margin, top + margin
    for edge in edges:
        x, y, u, v = edge.bounds
        if x <= right and y <= top and u >= left and v >= bottom:
            yield edge


def _validate(edges):
    positive = negative = False
    for i, edge in enumerate(edges):
        prev = edges[i - 1]
        turn = prev.axis.det(edge.axis)
        if abs(turn) <= 1e-12 and prev.axis.dot(edge.axis) < 0:
            raise ValueError('图框边回折')
        positive |= turn > 0
        negative |= turn < 0
        # 相邻边共享一个端点。非相邻边连点接触、局部共线重叠也须排除。
        if i < 2:
            continue
        first = 1 if i == len(edges) - 1 else 0
        for other in _nearby(edges[first:i - 1], edge.bounds, EPS):
            if (edge.intersection(other) is not None
                    or edge.distance(other.a) <= EPS or edge.distance(other.b) <= EPS
                    or other.distance(edge.a) <= EPS or other.distance(edge.b) <= EPS):
                raise ValueError('图框边自交或重叠')
    return not (positive and negative)


@dataclass(frozen=True)
class Outline:
    points: tuple[Point, ...]
    bounds: Bounds = field(init=False)
    area: float = field(init=False)

    def __post_init__(self):
        if not 3 <= len(self.points) <= MAX_VERTICES:
            raise ValueError('图框顶点数须为 3 至 256')
        vertices = [_point(p) for p in self.points]
        points = tuple((p.x, p.y) for p in vertices)
        if len(set(points)) != len(points):
            raise ValueError('图框顶点重复')
        xs, ys = zip(*points)
        bounds = min(xs), min(ys), max(xs), max(ys)
        # 平移到局部原点计算面积，避免大坐标的小图框发生消减误差。
        edges = tuple(_Edge(a, b) for a, b in zip(vertices, vertices[1:] + vertices[:1]))
        origin = vertices[0]
        try:
            size = abs(fsum((e.a - origin).det(e.b - origin) * .5 for e in edges))
        except OverflowError as exc:
            raise ValueError('图框面积超限') from exc
        if not isfinite(size) or size <= EPS * max(e.length for e in edges):
            raise ValueError('图框面积退化')
        convex = _validate(edges)
        rectangle = convex and all(e.a.x == e.b.x or e.a.y == e.b.y for e in edges)
        object.__setattr__(self, 'points', points)
        object.__setattr__(self, 'bounds', bounds)
        object.__setattr__(self, 'area', size)
        object.__setattr__(self, '_vertices', vertices + [vertices[0]])
        object.__setattr__(self, '_edges', edges)
        object.__setattr__(self, '_convex', convex)
        object.__setattr__(self, '_rectangle', rectangle)

    @classmethod
    def rectangle(cls, bounds: Bounds) -> 'Outline':
        left, bottom, right, top = bounds
        if left >= right or bottom >= top:
            raise ValueError('图框矩形范围无效')
        return cls(((left, bottom), (right, bottom), (right, top), (left, top)))

    def mapped(self, fn) -> 'Outline':
        return Outline(tuple(fn(p) for p in self.points))

    def _near_boundary(self, point, distance):
        box = point.x, point.y, point.x, point.y
        return any(e.distance(point) < distance for e in _nearby(self._edges, box, distance))

    def _inside_polygon(self, point):
        # ezdxf 对叉积施加绝对容差会放大短边误差；距离容差统一由有限边检查处理。
        return is_point_in_polygon_2d(point, self._vertices, abs_tol=0.0) >= 0

    def contains(self, point, padding=0):
        """闭圆盘整体在图框内，允许内切。"""
        p = _point(point)
        clearance = _padding(padding)
        if not _inside(self.bounds, p, padding - EPS):
            return False
        if self._rectangle:
            return True
        if not self._inside_polygon(p):
            return not clearance and self._near_boundary(p, EPS)
        return not clearance or not self._near_boundary(p, clearance)

    def overlaps(self, point, radius):
        """圆盘与图框内部有公共面积，排除零半径和外切。"""
        p = _point(point)
        clearance = _padding(radius)
        if not radius or not _inside(self.bounds, p, -radius):
            return False
        return self._inside_polygon(p) or self._near_boundary(p, clearance)

    def contains_segment(self, start, end, padding=0):
        """检查整段及其两侧和端帽的余量。"""
        a, b = _point(start), _point(end)
        if not self.contains(a, padding) or not self.contains(b, padding):
            return False
        if self._convex or a.distance(b) <= EPS:
            return True
        segment = _Edge(a, b)
        clearance = _padding(padding)
        candidates = _nearby(self._edges, segment.bounds, padding + EPS)
        if clearance:
            # 两端的净距已经验证。两条不相交线段的最短距离必在至少一条的端点取得。
            return all(segment.intersection(edge) is None and segment.distance(edge.a) >= clearance
                       for edge in candidates)

        # 边界可共线或仅触及凹顶点；逐个检查所有交点之间的开区间。
        cuts = [0.0, segment.length]
        for edge in candidates:
            hit = segment.intersection(edge)
            if hit is not None:
                cuts.append((hit - a).dot(segment.axis))
            if segment.distance(edge.a) <= EPS:
                cuts.append((edge.a - a).dot(segment.axis))
        cuts.sort()
        for low, high in zip(cuts, cuts[1:]):
            if high - low > EPS and not self.contains(a + segment.axis * ((low + high) / 2)):
                return False
        return True

    def contains_outline(self, other: 'Outline'):
        left, bottom, right, top = other.bounds
        if not (_inside(self.bounds, Vec2(left, bottom), -EPS)
                and _inside(self.bounds, Vec2(right, top), -EPS)):
            return False
        if self._rectangle:
            return True
        return other._contained_by(self)

    def _contained_by(self, outer):
        if outer._convex:
            return all(outer.contains(p) for p in self.points)
        return all(outer.contains_segment(e.a, e.b) for e in self._edges)
