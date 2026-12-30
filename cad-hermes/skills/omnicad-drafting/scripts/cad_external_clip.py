"""纸面视口的直边、含弧多段线、圆形与椭圆形裁剪边界。"""

from dataclasses import dataclass
from math import dist, isfinite

from ezdxf.math import has_clockwise_orientation

from cad_external_arc_outline import ArcOutline
from cad_external_ellipse import EllipseClip
from cad_external_outline import EPS, MAX_VERTICES, Outline


Point = tuple[float, float]


def _point(point):
    x, y = float(point[0]), float(point[1])
    if not isfinite(x) or not isfinite(y):
        raise ValueError('视口裁剪点坐标无效')
    return x, y


def _polygon(vertices):
    if len(vertices) > MAX_VERTICES:
        raise ValueError('视口裁剪边界顶点超限')
    points = tuple(_point(p) for p in vertices)
    if points and points[-1] == points[0]:
        points = points[:-1]
    try:
        return Outline(points)
    except ValueError as exc:
        raise ValueError('视口裁剪边界' + str(exc).removeprefix('图框')) from exc


@dataclass(frozen=True)
class Clip:
    points: tuple[Point, ...] = ()
    center: Point | None = None
    radius: float = 0.0

    def __post_init__(self):
        if self.center is None:
            if self.radius != 0:
                raise ValueError('视口裁剪圆缺少圆心')
            outline = _polygon(self.points)
            points = outline.points
            if has_clockwise_orientation(points):
                points = (points[0], *reversed(points[1:]))
            object.__setattr__(self, 'points', points)
            object.__setattr__(self, '_outline', outline)
        elif self.points or not isfinite(self.radius) or self.radius <= 0:
            raise ValueError('视口裁剪圆无效')
        else:
            object.__setattr__(self, 'center', _point(self.center))

    @property
    def bounds(self):
        if self.center is None:
            return self._outline.bounds
        x, y = self.center
        r = self.radius
        return x - r, y - r, x + r, y + r

    def contains(self, point, padding=0):
        """点或以该点为圆心的圆盘完全在边界内，允许内切。"""
        x, y = _point(point)
        if not isfinite(padding) or padding < 0:
            raise ValueError('视口裁剪留量无效')
        if self.center is not None:
            return dist((x, y), self.center) + padding <= self.radius + EPS
        return self._outline.contains((x, y), padding)

    def contains_segment(self, start, end, padding=0):
        """整段引线和两端均须满足裁剪留量，允许贴边。"""
        if self.center is not None:
            return self.contains(start, padding) and self.contains(end, padding)
        return self._outline.contains_segment(_point(start), _point(end), padding)

    def overlaps(self, point, radius):
        """圆盘与裁剪区域有公共面积，外切不算裁切。"""
        x, y = _point(point)
        if not isfinite(radius) or radius < 0:
            raise ValueError('视口裁剪检测半径无效')
        if self.center is not None:
            return dist((x, y), self.center) < self.radius + radius - EPS
        return self._outline.overlaps((x, y), radius)

    def mapped(self, fn) -> 'Clip':
        """等比映射到新坐标系，允许旋转和镜像。"""
        if self.center is None:
            return Clip(points=tuple(fn(p) for p in self.points))
        x, y = self.center
        center = _point(fn(self.center))
        rim = _point(fn((x + self.radius, y)))
        return Clip(center=center, radius=dist(center, rim))


Boundary = Clip | ArcOutline | EllipseClip


def paper_clip(entity, paper) -> Boundary:
    """按曲线极值核对纸面视口范围，端点在内仍可能有弧顶越界。"""
    kind = entity.dxftype()
    if kind not in ('LWPOLYLINE', 'POLYLINE', 'CIRCLE', 'ELLIPSE'):
        raise ValueError('不支持的视口裁剪边界类型')
    if entity.dxf.extrusion != (0, 0, 1) or (kind != 'ELLIPSE' and entity.dxf.thickness != 0):
        raise ValueError('视口裁剪边界不在纸面')
    if kind == 'ELLIPSE':
        clip = EllipseClip.from_entity(entity)
    elif kind == 'CIRCLE':
        center = entity.dxf.center
        if center.z != 0:
            raise ValueError('视口裁剪圆不在纸面')
        clip = Clip(center=_point(center), radius=entity.dxf.radius)
    else:
        if len(entity) > MAX_VERTICES:
            raise ValueError('视口裁剪边界顶点超限')
        if not entity.is_closed or entity.has_width:
            raise ValueError('视口裁剪多段线必须闭合且无宽度')
        if kind == 'POLYLINE':
            if not entity.is_2d_polyline or entity.dxf.flags & 6 or entity.dxf.elevation.z != 0:
                raise ValueError('视口裁剪多段线必须位于纸面且无拟合')
            vertices = entity.points_in_wcs()
        else:
            if entity.dxf.elevation != 0:
                raise ValueError('视口裁剪多段线不在纸面')
            vertices = entity.vertices_in_wcs()
        points = tuple(_point(p) for p in vertices)
        if entity.has_arc:
            bulges = (tuple(v.dxf.bulge for v in entity.vertices) if kind == 'POLYLINE'
                      else tuple(v[0] for v in entity.get_points('b')))
            if points[0] == points[-1] and not bulges[-1]:
                points, bulges = points[:-1], bulges[:-1]
            clip = ArcOutline(points, bulges)
        else:
            clip = Clip(points=points)
    limits = clip.bounds[:2], clip.bounds[2:]
    left, bottom, right, top = paper
    if any(not (left - EPS <= x <= right + EPS and bottom - EPS <= y <= top + EPS) for x, y in limits):
        raise ValueError('裁剪边界超出纸面视口')
    return clip
