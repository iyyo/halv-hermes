"""Planar circle evidence for a single connection end in model coordinates."""

from dataclasses import dataclass
from math import atan2, degrees, dist, isclose, isfinite

from ezdxf.math import Vec3

from cad_external_views import _continuous, _visible


EPS = 1e-6


@dataclass(frozen=True)
class Circle:
    handle: str
    center: Vec3
    radius: float


def planar_circles(doc, layer, *, geometry=False):
    if layer not in doc.layers:
        return
    visible = _continuous if geometry else _visible
    for item in doc.modelspace().query('CIRCLE'):
        if item.dxf.layer.casefold() != layer.casefold() or not visible(doc, item):
            continue
        # Reflections can reverse the OCS normal and leave the stored X unchanged.
        normal = item.dxf.extrusion
        if normal.x or normal.y or not normal.z:
            continue
        center = item.ocs().to_wcs(item.dxf.center)
        radius = item.dxf.radius
        if radius > EPS and isfinite(radius) and all(map(isfinite, center)):
            yield Circle(item.dxf.handle, center, radius)


def _uniform_holes(outer, bore, holes):
    if len(holes) < 3:
        return None
    center = outer.center
    pitch_radius = dist(center, holes[0].center)
    radius = holes[0].radius
    angles = []
    for hole in holes:
        radial = dist(center, hole.center)
        if radial - hole.radius <= bore.radius + EPS or radial + hole.radius >= outer.radius - EPS:
            return None
        if abs(radial - pitch_radius) > EPS or abs(hole.radius - radius) > EPS:
            return None
        angle = degrees(atan2(hole.center.y - center.y, hole.center.x - center.x))
        angles.append((round(angle, 9) % 360, hole))
    angles.sort(key=lambda pair: pair[0])
    step = 360 / len(angles)
    for index, (angle, hole) in enumerate(angles):
        previous_angle, previous = angles[index - 1]
        if not isclose((angle - previous_angle) % 360, step, rel_tol=0, abs_tol=1e-5):
            return None
        if dist(hole.center, previous.center) <= hole.radius + previous.radius + EPS:
            return None
    return angles


def connection_end(circles):
    """Require a unique concentric pair and a single complete ring inside its outline."""
    candidate = None
    for outer in circles:
        concentric = [other for other in circles if other is not outer
                      and dist(other.center, outer.center) <= EPS]
        if len(concentric) != 1 or concentric[0].radius >= outer.radius - EPS:
            continue
        bore, = concentric
        holes = [other for other in circles if other is not outer and other is not bore
                 and abs(other.center.z - outer.center.z) <= EPS
                 and dist(other.center, outer.center) <= outer.radius + EPS]
        angles = _uniform_holes(outer, bore, holes)
        if angles:
            if candidate is not None:
                return None
            candidate = outer, bore, angles
    return candidate
