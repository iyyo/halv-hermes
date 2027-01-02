"""Keep unique PDF strokes in paint order, discarding obscured edges."""

from itertools import pairwise
from math import hypot, sqrt

# Bound both the broad phase and polygon walks, including repeated overpainting.
_MAX_CHECKS = 2_000_000


def _interval(start, end, box):
    """Parameter interval of the edge inside a rectangular clip, excluding point contact."""
    low, high = 0.0, 1.0
    for axis in (0, 1):
        origin = start[axis]
        delta = end[axis] - origin
        if not delta:
            if not box[axis] <= origin <= box[axis + 2]:
                return None
            continue
        first = (box[axis] - origin) / delta
        last = (box[axis + 2] - origin) / delta
        low = max(low, min(first, last))
        high = min(high, max(first, last))
        if low >= high:
            return None
    return low, high


def _covered(start, end, interval, polygons, even_odd):
    """Sweep polygon crossings along the stroke, including holes and narrow masks."""
    x, y = start
    dx, dy = end[0] - x, end[1] - y
    crossings = []
    for points in polygons:
        # Fill operators implicitly close every subpath.
        a, b = points[-1]
        side = dx * (b - y) - dy * (a - x)
        for u, v in points:
            next_side = dx * (v - y) - dy * (u - x)
            if (side > 0) != (next_side > 0):
                position = ((a - x) * (v - b) - (b - y) * (u - a)) / (next_side - side)
                crossings.append((position, 1 if next_side > 0 else -1))
            a, b, side = u, v, next_side

    low, high = interval
    winding = 0
    previous = low
    for position, change in sorted(crossings):
        if previous < min(position, high) and (winding % 2 if even_odd else winding):
            return True
        if position >= high:
            break
        winding += change
        previous = max(low, position)
    return False


def _stroke_strips(points, axes, radius, pen):
    """Build stroke envelopes in pen space, then map offsets back to the page."""
    a, b, c, d = axes
    closed = points[0] == points[-1]
    tangents = []
    for start, end in pairwise(points):
        dx, dy = end[0] - start[0], end[1] - start[1]
        u, v = d * dx - c * dy, a * dy - b * dx
        length = hypot(u, v)
        if not length:
            continue
        if a * d < b * c:
            length = -length
        u, v = u / length, v / length
        tangents.append((start, u, v))
        nx, ny = radius * (c * u - a * v), radius * (d * u - b * v)
        x1, y1 = start
        x2, y2 = end
        # A square cap also bounds a round cap.
        if pen.cap and not closed:
            tx, ty = radius * (a * u + c * v), radius * (b * u + d * v)
            if start == points[0]:
                x1, y1 = x1 - tx, y1 - ty
            if end == points[-1]:
                x2, y2 = x2 + tx, y2 + ty
        yield [(x1 - nx, y1 - ny), (x1 + nx, y1 + ny),
               (x2 + nx, y2 + ny), (x2 - nx, y2 - ny)]

    if not tangents and pen.cap == 1:
        yield _expanded_box(points, axes, radius)
    if closed and tangents:
        tangents.append(tangents[0])
    for (_, u, v), (point, s, t) in pairwise(tangents):
        # Miter joins can extend beyond both strips. The PDF miter limit
        # switches acute corners to bevel joins.
        dot = u * s + v * t
        scale = 1
        if pen.join == 0 and dot > -1:
            ratio = sqrt(2 / (1 + dot))
            if ratio <= pen.miter:
                scale = ratio
        yield _expanded_box([point], axes, radius * scale)


def _expanded_box(points, axes, radius):
    a, b, c, d = axes
    dx, dy = radius * hypot(a, c), radius * hypot(b, d)
    left, right = min(x for x, _ in points) - dx, max(x for x, _ in points) + dx
    bottom, top = min(y for _, y in points) - dy, max(y for _, y in points) + dy
    return [(left, bottom), (left, top), (right, top), (right, bottom)]


class ProfileInk:
    """Each independent painted subpath supplies at most one occurrence per edge."""

    def __init__(self):
        self.seen = set()
        self.segments = set()
        self.loops = set()
        self.masking = False
        self.remaining = _MAX_CHECKS

    def stroke(self, edges, closed):
        for edge in edges:
            if edge in self.seen:
                self.segments.discard(edge)
            else:
                self.seen.add(edge)
                self.segments.add(edge)
        if closed:
            self.loops.add(edges)

    def cover_stroke(self, paths, controls, matrix, clip, pen, close_last):
        if not self.segments or not paths:
            return
        axes, radius = matrix[:4], pen.width / 2
        if not radius:
            # Hairline width is device-dependent. Test centreline contact
            # at the same precision as the indexed page coordinates.
            axes, radius = (1, 0, 0, 1), 1e-6
        if controls:
            vertices = [point for path in paths for point in path if point is not None]
            vertices.extend(controls)
            scale = max(pen.miter if pen.join == 0 else 1, sqrt(2) if pen.cap == 2 else 1)
            box = _expanded_box(vertices, axes, radius * scale)
            self.cover([box], [], clip, False)
            return
        for index, points in enumerate(paths):
            if len(points) < 2:
                continue
            if close_last and index == len(paths) - 1 and points[-1] != points[0]:
                points = [*points, points[0]]
            for strip in _stroke_strips(points, axes, radius, pen):
                self.cover([strip], [], clip, False)
                if not self.segments:
                    return

    def cover(self, paths, controls, clip, even_odd):
        if not self.segments or not paths:
            return
        if not clip:
            raise ValueError('Unsupported clipping of an opaque fill')
        polygons = [path for path in paths if len(path) >= 3]
        if not polygons:
            return
        vertices = [point for path in polygons for point in path if point is not None]
        vertices.extend(controls)
        box = (max(clip[0], min(x for x, _ in vertices)), max(clip[1], min(y for _, y in vertices)),
               min(clip[2], max(x for x, _ in vertices)), min(clip[3], max(y for _, y in vertices)))
        if box[0] >= box[2] or box[1] >= box[3]:
            return
        # Set iteration can also visit slots vacated by removed edges.
        self.remaining -= len(self.seen)
        if self.remaining < 0:
            raise ValueError('Profile fill scan exceeds budget')
        obscured = set()
        for edge in self.segments:
            start, end = edge
            if (end[0] < box[0] or start[0] > box[2] or
                    max(start[1], end[1]) < box[1] or min(start[1], end[1]) > box[3]):
                continue
            interval = _interval(start, end, box)
            if interval is None:
                continue
            self.remaining -= len(vertices)
            if self.remaining < 0:
                raise ValueError('Profile fill intersections exceed budget')
            # A Bézier stays within its control bounds. Withhold uncertain
            # edges there rather than treating its control polygon as ink.
            if controls or _covered(start, end, interval, polygons, even_odd):
                obscured.add(edge)
        self.segments.difference_update(obscured)

    def result(self):
        return self.segments, {ring for ring in self.loops if ring <= self.segments}
