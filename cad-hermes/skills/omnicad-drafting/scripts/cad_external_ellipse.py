"""纸面闭合椭圆视口，按实际法向净距判断圆盘与引线。"""

from dataclasses import dataclass
from math import cos, hypot, isfinite, pi, sin, tau

from ezdxf.math import Vec2

from cad_external_outline import EPS, _point


@dataclass(frozen=True)
class EllipseClip:
    center: Vec2
    major: Vec2
    ratio: float

    def __post_init__(self):
        _point(self.center)
        length = self.major.magnitude
        if not EPS < length <= 1e12 or not 0 < self.ratio <= 1 or length * self.ratio <= EPS:
            raise ValueError('椭圆视口长短轴异常')

    @classmethod
    def from_entity(cls, entity):
        dxf = entity.dxf
        if dxf.center.z or dxf.major_axis.z or dxf.extrusion != (0, 0, 1):
            raise ValueError('椭圆视口不在纸面')
        if not abs(dxf.end_param - dxf.start_param - tau) <= 1e-10:
            raise ValueError('椭圆视口必须完整闭合')
        return cls(Vec2(dxf.center), Vec2(dxf.major_axis), dxf.ratio)

    @property
    def bounds(self):
        x, y = self.center
        u, v = self.major
        dx = hypot(u, v * self.ratio)
        dy = hypot(v, u * self.ratio)
        return x - dx, y - dy, x + dx, y + dy

    def mapped(self, fn):
        center = _point(fn(tuple(self.center)))
        tip = _point(fn(tuple(self.center + self.major)))
        return EllipseClip(center, tip - center, self.ratio)

    def _clearance(self, point):
        delta = _point(point) - self.center
        a = self.major.magnitude
        b = a * self.ratio
        axis = self.major / a
        x, y = abs(delta.dot(axis)), abs(delta.det(axis))
        if a == b:
            return a - hypot(x, y)
        # 最近点必在同一象限。距离平方导数除以 sin(t) 后单调递增。
        low, high = 0.0, pi / 2
        difference = (a - b) * (a + b)
        for _ in range(54):
            t = (low + high) / 2
            if a * x * sin(t) < (difference * sin(t) + b * y) * cos(t):
                low = t
            else:
                high = t
        distance = hypot(x - a * cos(t), y - b * sin(t))
        return distance if hypot(x / a, y / b) <= 1 else -distance

    def contains(self, point, padding=0):
        if not isfinite(padding) or padding < 0:
            raise ValueError('椭圆视口留量无效')
        return self._clearance(point) >= padding - EPS

    def contains_segment(self, start, end, padding=0):
        # 椭圆及其等距内缩区域均为凸集。
        return self.contains(start, padding) and self.contains(end, padding)

    def overlaps(self, point, radius):
        if not isfinite(radius) or radius < 0:
            raise ValueError('椭圆视口检测半径无效')
        return radius > 0 and self._clearance(point) > EPS - radius
