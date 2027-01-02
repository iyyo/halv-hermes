"""Resolve a position frame's explicit hole count and leader on a source page."""

from cmath import phase, rect
from math import isfinite, tau

from cad_source_hole_rings import _Circle, _MAX_CIRCLES, _MAX_HOLES, _RADIUS_RATIO, _visible


def _flange_axis(circles: list[_Circle], anchor: _Circle) -> complex | None:
    """Require a concentric bore and rim bracketing the entire indicated hole."""
    tolerance = anchor.radius * .05
    axis = None
    for rim in circles:
        pitch = abs(anchor.point - rim.point)
        if rim.radius <= pitch + anchor.radius or pitch <= anchor.radius:
            continue
        if not any(abs(bore.point - rim.point) <= tolerance
                   and bore.radius + anchor.radius < abs(anchor.point - bore.point)
                   for bore in circles):
            continue
        if axis is not None and abs(rim.point - axis) > tolerance:
            return None
        axis = rim.point
    return axis


def _group(circles: list[_Circle], anchor: _Circle, axis: complex, count: int) -> list[_Circle]:
    spoke = anchor.point - axis
    pitch = abs(spoke)
    # Count the whole same-size track before checking seats. Other diameters
    # may share this pitch, but extra same-size holes preclude a unique group.
    band = min(.025 * pitch, .3 * anchor.radius)
    holes = [circle for circle in circles
             if anchor.radius / _RADIUS_RATIO <= circle.radius <= anchor.radius * _RADIUS_RATIO
             and abs(abs(circle.point - axis) - pitch) <= band]
    if len(holes) != count:
        return []
    sizes = [hole.radius for hole in holes]
    if max(sizes) > min(sizes) * _RADIUS_RATIO:
        return []

    # Page y increases downwards. Anchor the expected seats to the observed
    # leader target. For two holes this checks opposition about the flange axis.
    holes.sort(key=lambda hole: phase(hole.point - axis) % tau)
    start = holes.index(anchor)
    error = min(pitch * .01, anchor.radius * .1)
    for index, hole in enumerate(holes):
        expected = axis + spoke * rect(1, (index - start) * tau / count)
        if abs(hole.point - expected) > error:
            return []
        for other in circles:
            if abs(other.point - axis) <= error:
                continue  # Bore, rim and optional pitch circle.
            distance = abs(other.point - hole.point)
            if .05 * hole.radius < distance <= hole.radius + other.radius:
                return []
    return holes


def match_group(
    circles: list[tuple[float, float, float]],
    tip: tuple[float, float],
    count: int,
    aspect: float,
) -> list[dict]:
    """Return observed centers clockwise from +X, or [] on ambiguous evidence.

    Coordinates use page fractions from the top left. Radii use page width.
    """
    if type(count) is not int or not 2 <= count <= _MAX_HOLES:
        return []
    if not isfinite(aspect) or aspect <= 0 or not count + 2 <= len(circles) <= _MAX_CIRCLES:
        return []
    if not tip or len(tip) != 2 or not all(0 <= value <= 1 for value in tip):
        return []
    point = complex(tip[0], tip[1] / aspect)
    visible = _visible(circles, aspect)
    hits = [circle for circle in visible
            if abs(abs(circle.point - point) - circle.radius) <= .05 * circle.radius]
    if not hits:
        return []
    # A pitch circle through a hole center can also pass through its edge.
    # Only an independently established flange axis can explain that second hit.
    anchor = min(hits, key=lambda circle: circle.radius)
    axis = _flange_axis(visible, anchor)
    if axis is None:
        return []
    if any(circle is not anchor and abs(circle.point - axis) > .05 * anchor.radius
           for circle in hits):
        return []
    holes = _group(visible, anchor, axis, count)
    return [{'x': hole.x, 'y': hole.y} for hole in holes]
