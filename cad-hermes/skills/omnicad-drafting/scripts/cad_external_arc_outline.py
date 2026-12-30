"""由直线和 DXF 凸度圆弧组成的简单闭合轮廓。"""

from dataclasses import dataclass
from math import atan, atan2, copysign, fsum, isfinite, sin, sqrt, tau

from ezdxf.math import Vec2

from cad_external_outline import EPS, MAX_VERTICES, Outline, _Edge, _nearby, _padding, _point


class _Arc(_Edge):
    def __init__(self, a, b, bulge):
        super().__init__(a, b)
        self.sweep = 4 * atan(bulge)
        self.sign = 1 if bulge > 0 else -1
        self.offset = self.length * (1 / bulge - bulge) / 4
        self.radius = self.length * (abs(bulge) + 1 / abs(bulge)) / 4
        self.center = a.lerp(b) + self.axis.orthogonal() * self.offset
        if not all(map(isfinite, (*self.center, self.radius))) or abs(self.sweep) >= tau:
            raise ValueError('圆弧半径或圆心角超限')
        self.start = (a - b) * .5 - self.axis.orthogonal() * self.offset
        extrema = [a, b]
        for direction in (Vec2(1, 0), Vec2(-1, 0), Vec2(0, 1), Vec2(0, -1)):
            if self.angle(direction) <= abs(self.sweep):
                extrema.append(self.extreme(direction))
        xs, ys = zip(*extrema)
        self.bounds = min(xs), min(ys), max(xs), max(ys)

    def angle(self, direction):
        return (self.sign * atan2(self.start.det(direction), self.start.dot(direction))) % tau

    def extreme(self, direction):
        if abs(self.sweep) < .01:
            return self.at(self.angle(direction) / abs(self.sweep))
        return self.center + direction * self.radius

    def at(self, t):
        # 相对起点旋转，避免浅弧的大半径与圆心直接相消。
        angle = t * self.sweep
        delta = self.start.orthogonal() * sin(angle) - self.start * (2 * sin(angle / 2) ** 2)
        return self.a + delta

    def segment_area(self):
        t = self.sweep
        if abs(t) < .01:
            return (self.radius * t) ** 2 * t * (1 - t * t / 20 + t ** 4 / 840) / 12
        return self.radius * self.radius * (t - sin(t)) / 2

    def power(self, point):
        # 用弦端点表示圆方程，在浅弧附近也能保留小净距。
        q = point - self.a
        return q.dot(point - self.b) - 2 * self.offset * self.axis.det(q)

    def distance(self, point):
        delta = point - self.center
        if self.angle(delta) > abs(self.sweep):
            return min(point.distance(self.a), point.distance(self.b))
        return abs(self.power(point)) / (delta.magnitude + self.radius)


def _line_arc(line, arc):
    offset = arc.center - line.a
    along = offset.dot(line.axis)
    # 在投影点求半弦长，浅弧避免两大半径相减；远根与近根的积为起点圆幂。
    half_squared = -arc.power(line.a + line.axis * along)
    if half_squared < -EPS * (2 * arc.radius + EPS):
        return
    far = along + copysign(sqrt(max(0, half_squared)), along)
    near = arc.power(line.a) / far if far else 0
    for t in (near, far):
        if -EPS <= t <= line.length + EPS:
            point = line.a + line.axis * t
            if arc.distance(point) <= EPS:
                yield point


def _arc_arc(first, second):
    delta = second.center - first.center
    d = delta.magnitude
    r, s = first.radius, second.radius
    if d <= EPS or d > r + s + EPS or d < abs(r - s) - EPS:
        return
    axis = delta / d
    along = (d + (r - s) * (r + s) / d) / 2
    half = sqrt(max(0, (r - along) * (r + along)))
    base = first.center + axis * along
    normal = axis.orthogonal() * half
    for point in (base + normal, base - normal):
        if first.distance(point) <= EPS and second.distance(point) <= EPS:
            yield point


def _hits(first, second):
    if isinstance(first, _Arc):
        if isinstance(second, _Arc):
            yield from _arc_arc(first, second)
        else:
            yield from _line_arc(second, first)
    elif isinstance(second, _Arc):
        yield from _line_arc(first, second)
    else:
        point = first.intersection(second)
        if point is not None:
            yield point


def _validate(edges):
    for i, edge in enumerate(edges):
        for other in _nearby(edges[:i], edge.bounds, EPS):
            shared = [p for p in edge.line if p in other.line]
            # 共线、共圆时没有离散交点，检查端点落在另一段内部的情况。
            for one, two in ((edge, other), (other, edge)):
                if any(p not in shared and two.distance(p) <= EPS for p in one.line):
                    raise ValueError('圆弧轮廓自接触或重叠')
            if len(shared) == 2:
                if not isinstance(edge, _Arc) and not isinstance(other, _Arc):
                    raise ValueError('轮廓退化为线段')
                if isinstance(edge, _Arc) and other.distance(edge.at(.5)) <= EPS:
                    raise ValueError('圆弧轮廓回折')
                continue
            for point in _hits(edge, other):
                if not any(point.distance(p) <= EPS for p in shared):
                    raise ValueError('圆弧轮廓自交')


def _parameter(edge, point):
    if isinstance(edge, _Arc):
        return edge.angle(point - edge.center) / abs(edge.sweep)
    return (point - edge.a).dot(edge.axis) / edge.length


def _contained(edge, outer, clearance=0):
    # 已确认两端。共边或共弧时以对方端点切分，其余情况按解析交点切分。
    cuts = [0., 1.]
    for side in _nearby(outer._edges, edge.bounds, clearance + EPS):
        if clearance:
            if any(edge.distance(p) < clearance for p in side.line):
                return False
            if isinstance(side, _Arc):
                normal = edge.axis.orthogonal()
                for direction in (normal, -normal):
                    if side.angle(direction) <= abs(side.sweep) and edge.distance(side.extreme(direction)) < clearance:
                        return False
        for point in _hits(edge, side):
            if clearance:
                return False
            cuts.append(_parameter(edge, point))
        for point in side.line:
            if edge.distance(point) <= EPS:
                cuts.append(_parameter(edge, point))
    cuts = sorted(t for t in cuts if 0 <= t <= 1)
    for low, high in zip(cuts, cuts[1:]):
        if high > low:
            t = (low + high) / 2
            p = edge.at(t) if isinstance(edge, _Arc) else edge.a.lerp(edge.b, t)
            if not outer.contains(p):
                return False
    return True


@dataclass(frozen=True)
class ArcOutline(Outline):
    bulges: tuple[float, ...]

    def __post_init__(self):
        if not 2 <= len(self.points) <= MAX_VERTICES or len(self.points) != len(self.bulges):
            raise ValueError('圆弧轮廓需要 2 至 256 个顶点及对应凸度')
        vertices = tuple(_point(p) for p in self.points)
        points = tuple((p.x, p.y) for p in vertices)
        if len(set(points)) != len(points):
            raise ValueError('圆弧轮廓顶点重复')
        try:
            bulges = tuple(float(b) for b in self.bulges)
            if not all(map(isfinite, bulges)):
                raise ValueError('圆弧凸度必须有限')
            edges = tuple(_Arc(a, b, k) if k else _Edge(a, b)
                          for a, b, k in zip(vertices, vertices[1:] + vertices[:1], bulges))
            origin = vertices[0]
            terms = [(e.a - origin).det(e.b - origin) / 2 for e in edges]
            terms.extend(e.segment_area() for e in edges if isinstance(e, _Arc))
            area = abs(fsum(terms))
        except (TypeError, ArithmeticError) as exc:
            raise ValueError('圆弧轮廓参数异常') from exc
        left, bottom, right, top = zip(*(e.bounds for e in edges))
        bounds = min(left), min(bottom), max(right), max(top)
        if not isfinite(area) or area <= EPS * max(bounds[2] - bounds[0], bounds[3] - bounds[1]):
            raise ValueError('圆弧轮廓面积退化或超限')
        _validate(edges)
        object.__setattr__(self, 'points', points)
        object.__setattr__(self, 'bulges', bulges)
        object.__setattr__(self, 'area', area)
        object.__setattr__(self, 'bounds', bounds)
        object.__setattr__(self, '_edges', edges)
        object.__setattr__(self, '_convex', False)
        object.__setattr__(self, '_rectangle', False)

    @classmethod
    def rectangle(cls, bounds):
        return cls(Outline.rectangle(bounds).points, (0.,) * 4)

    def mapped(self, fn) -> 'ArcOutline':
        points = tuple(_point(fn(p)) for p in self.points)
        edge = max(self._edges, key=lambda e: e.length)
        origin = _point(fn(tuple(edge.a)))
        u = _point(fn(tuple(edge.b))) - origin
        v = _point(fn(tuple(edge.a + (edge.b - edge.a).orthogonal()))) - origin
        if min(u.magnitude, v.magnitude) <= EPS or max(
                abs(u.magnitude - v.magnitude), abs(u.dot(v)) / u.magnitude) > EPS + 1e-10 * u.magnitude:
            raise ValueError('圆弧映射须为平面等比变换')
        bulges = self.bulges if u.det(v) > 0 else tuple(-b for b in self.bulges)
        return ArcOutline(points, bulges)

    def _inside_polygon(self, point):
        # 弦多边形的射线奇偶性，再逐弧异或弓形区域。大弧同样适用。
        inside = False
        for edge in self._edges:
            a, b = edge.line
            q = point - a
            cross = edge.axis.det(q)
            if (a.y > point.y) != (b.y > point.y) and cross * edge.axis.y > 0:
                inside = not inside
            if isinstance(edge, _Arc):
                # 点在弦上时与射线使用相同的半开规则，取向右、再向上的微扰。
                side = cross or -edge.axis.y or edge.axis.x
                if side * edge.sign < 0 and edge.power(point) <= 0:
                    inside = not inside
        return inside

    def contains_segment(self, start, end, padding=0):
        a, b = _point(start), _point(end)
        if not self.contains(a, padding) or not self.contains(b, padding):
            return False
        return a.distance(b) <= EPS or _contained(_Edge(a, b), self, _padding(padding))

    def _contained_by(self, outer):
        return all(outer.contains(p) for p in self.points) and all(_contained(e, outer) for e in self._edges)
