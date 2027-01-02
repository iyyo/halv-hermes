"""Complete, equally spaced sets of visible circles for source-page review."""

from bisect import bisect_left
from cmath import phase
from heapq import nsmallest
from itertools import combinations, islice
from math import isfinite, tau
from operator import attrgetter
from typing import NamedTuple


_MAX_RINGS = 32
_MAX_HOLES = 64
_MAX_CIRCLES = _MAX_RINGS * _MAX_HOLES
_MAX_NEIGHBOUR_CHECKS = 256_000
_MAX_PROBES = 4
_RADIUS_RATIO = 1.04


class _Circle(NamedTuple):
    x: float
    y: float
    radius: float
    point: complex  # Both axes in page widths, y down.


def _visible(circles, aspect: float) -> list[_Circle]:
    result = []
    for x, y, radius in sorted(circles):
        height = radius * aspect
        if not (0 < radius <= x <= 1 - radius and height <= y <= 1 - height):
            continue
        # Repeated PDF strokes must not occupy two seats or crowd out neighbours.
        point = complex(x, y / aspect)
        tolerance = radius * .05
        start = bisect_left(result, x - tolerance, key=attrgetter('x'))
        if any(abs(point - other.point) <= tolerance and abs(radius - other.radius) <= tolerance
               for other in result[start:]):
            continue
        result.append(_Circle(x, y, radius, point))
    return result


def _probes(anchor: _Circle, circles: list[_Circle]):
    """Two equal chords from a vertex locate a possible axis, even on odd rings."""
    minimum = anchor.radius / _RADIUS_RATIO
    maximum = anchor.radius * _RADIUS_RATIO
    nearby = nsmallest(20, (
        (abs(other.point - anchor.point), other)
        for other in circles if other is not anchor and minimum <= other.radius <= maximum
    ))
    for (short, first), (long, second) in combinations(nearby, 2):
        if short <= anchor.radius + first.radius or long - short > min(short * .03, anchor.radius * .25):
            continue
        bisector = (first.point + second.point) / 2 - anchor.point
        length = abs(bisector)
        if length < short * .12:  # Nearly straight rows of callouts.
            continue
        pitch = (short * short + long * long) / (4 * length)
        center = anchor.point + bisector * (pitch / length)
        yield center, pitch


def _on_pitch(circles: list[_Circle], center: complex, pitch: float, radius: float) -> list[_Circle]:
    # Collect the whole track before checking spacing. Filtering by diameter
    # alone can turn a broken eight-hole pattern into an apparent square.
    band = min(.025 * pitch, .3 * radius)
    track = [item for item in circles if abs(abs(item.point - center) - pitch) <= band]
    holes = [item for item in track if radius / _RADIUS_RATIO <= item.radius <= radius * _RADIUS_RATIO]
    if not 3 <= len(holes) <= _MAX_HOLES:
        return []
    sizes = [hole.radius for hole in holes]
    if max(sizes) > min(sizes) * _RADIUS_RATIO:
        return []
    if len(track) != len(holes):
        for item in track:
            if not any(abs(item.point - hole.point) <= .05 * radius for hole in holes):
                return []
    return holes


def _uniform(holes: list[_Circle], circles: list[_Circle]) -> list[_Circle]:
    # Use the closed angular-gap and clearance checks from cad_flange_candidate._ring,
    # allowing small stroke quantization errors in the source instead of CAD precision.
    center = sum(hole.point for hole in holes) / len(holes)
    distances = [abs(hole.point - center) for hole in holes]
    pitch = sum(distances) / len(holes)
    error = min(pitch * .01, holes[0].radius * .1)
    if not pitch or any(abs(distance - pitch) > error for distance in distances):
        return []
    angles = sorted((phase(hole.point - center) % tau, hole) for hole in holes)
    step = tau / len(angles)
    tolerance = min(step * .04, 2 * error / pitch)
    for index, (angle, hole) in enumerate(angles):
        previous, neighbour = angles[index - 1]
        if abs((angle - previous) % tau - step) > tolerance:
            return []
        if abs(hole.point - neighbour.point) <= hole.radius + neighbour.radius:
            return []
    # The seed axis may be biased by stroke rounding. On the measured axis,
    # every position on this track must still belong to the same complete set.
    if _on_pitch(circles, center, pitch, holes[0].radius) != holes:
        return []
    return [hole for _, hole in angles]


def _ambiguous(ring: list[_Circle], circles: list[_Circle]) -> bool:
    # Do not select an arbitrary triangle or square from a grid of serial bubbles.
    if len(ring) > 4:
        return False
    side = abs(ring[0].point - ring[1].point)
    tolerance = min(side * .02, ring[0].radius * .2)
    for other in circles:
        if other in ring or not 1 / _RADIUS_RATIO <= other.radius / ring[0].radius <= _RADIUS_RATIO:
            continue
        if any(abs(abs(other.point - hole.point) - side) <= tolerance for hole in ring):
            return True
    return False


def hole_rings(circles: list[tuple[float, float, float]], aspect: float) -> list[list[dict[str, float]]]:
    """Return clockwise source points before sideways display rotation.

    x and radius are fractions of page width, y of height. aspect is width / height.
    Every probe checks the whole page. Discard oversized or over-budget pages
    because omitted circles could invalidate a ring.
    """
    if not isfinite(aspect) or aspect <= 0 or not 3 <= len(circles) <= _MAX_CIRCLES:
        return []
    visible = _visible(circles, aspect)
    checked = set()
    matched = set()
    candidates = []
    remaining = _MAX_NEIGHBOUR_CHECKS
    for anchor in visible:
        if anchor.point in matched:
            continue
        remaining -= len(visible)
        if remaining < 0:
            return []
        for center, pitch in islice(_probes(anchor, visible), _MAX_PROBES):
            holes = _on_pitch(visible, center, pitch, anchor.radius)
            key = tuple(hole.point for hole in holes)
            if not holes or key in checked:
                continue
            checked.add(key)
            ordered = _uniform(holes, visible)
            if not ordered or _ambiguous(ordered, visible):
                continue
            candidates.append(ordered)
            matched.update(key)
            break

    result = []
    claimed = set()
    for ring in sorted(candidates, key=len, reverse=True):
        if any(hole.point in claimed for hole in ring):
            continue
        claimed.update(hole.point for hole in ring)
        result.append([{'x': hole.x, 'y': hole.y} for hole in ring])
        if len(result) == _MAX_RINGS:
            break
    return result
