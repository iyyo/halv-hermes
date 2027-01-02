"""Match standalone outline degree labels to double-headed PDF dimension arcs."""

from cmath import phase, rect
from collections import defaultdict
from collections.abc import Iterator
from itertools import product
from math import degrees, radians, tan
import re

from pypdf import PageObject

from cad_pdf_dimension_candidates import _nearby
from cad_source_pdf_holes import _layer_operations, _painted_paths
from cad_valve_connection_pdf import _page_paths


_DEGREES = re.compile(r'([0-9]{1,3}(?:[.,][0-9]+)?)\s*°')
_Cubic = tuple[complex, complex, complex, complex]


def _strokes(page: PageObject):
    """Index visible open arcs and straight landings in the same PDF coordinates."""
    curves = []
    extensions = defaultdict(list)
    lines = defaultdict(list)
    stream = page.get_contents()
    if stream is None:
        return curves, extensions, lines
    paths = _page_paths(page, page.pdf)
    if len(paths) != sum(op in (b'm', b're') for _, op in stream.operations):
        return curves, extensions, lines
    resources = page['/Resources'] if '/Resources' in page else {}
    styles = resources['/ExtGState'] if '/ExtGState' in resources else {}
    operations = _layer_operations(page, stream.operations, resources)
    operations = [(args, b'n' if op in (b'B', b'B*', b'b', b'b*', b's') else op) for args, op in operations]
    for points, count, clip in _painted_paths(page, operations, paths, styles):
        if points[0] == points[-1] or len(points) != (3 * count + 1 if count else 2):
            continue
        left, bottom, right, top = clip
        if not all(left <= x <= right and bottom <= y <= top for x, y in points):
            continue
        vertices = [complex(*p) for p in points]
        if count:
            path = [tuple(vertices[i:i + 4]) for i in range(0, 3 * count, 3)]
            curves.append(path)
        a, b = vertices[0], vertices[-1]
        for start, end in ((a, b), (b, a)):
            key = round(start.real), round(start.imag)
            if count:
                extensions[key].append((start, (path, end)))
            else:
                lines[key].append((start, end))
    return curves, extensions, lines


def _samples(path: list[_Cubic]) -> Iterator[complex]:
    yield path[0][0]
    for start, first, second, end in path:
        for t in (0.25, 0.5, 0.75):
            u = 1 - t
            yield u**3 * start + 3 * u**2 * t * first + 3 * u * t**2 * second + t**3 * end
        yield end


def _arc(path: list[_Cubic], left, right):
    """Reconstruct the full sweep including the ends covered by the arrowheads."""
    base, start, size = left
    other, end, length = right
    chord = end - start
    if not 0.8 * size <= length <= 1.25 * size or not chord:
        return None

    # In chord coordinates the tips are 0 and 1. The inscribed angle at an
    # interior point gives the signed half sweep, even for unequal segments.
    points = [(point - start) / chord for point in _samples(path)]
    middle = points[len(points) // 2]
    if not middle.imag:
        return None
    half = phase(middle / (1 - middle))
    if not half:
        return None
    center = 0.5 - 0.5j / tan(half)
    radius = abs(center)
    tolerance = min(0.002, 0.05 * size / abs(chord))
    # For acute angles with outside heads, the measured arc runs tip to tip.
    # Compare curvature error to the sagitta so a nearly straight stroke cannot substitute.
    outside = abs(half) < radians(45) and ((base - start) / chord).real < 0 and ((other - end) / chord).real > 0
    if outside:
        error = max(abs(path[0][0] - start), abs(path[-1][-1] - end))
        if error > .001 * abs(chord) or any(not 0 < p.real < 1 for p in points[1:-1]):
            return None
        tolerance = min(tolerance, .05 * abs(middle.imag))
    elif abs(chord) <= size:
        return None
    if any(abs(abs(point - center) - radius) > tolerance for point in points):
        return None

    # The heads point in opposite directions along the two local tangents.
    for direction, angle in ((base - start, half), (end - other, -half)):
        tangent = -direction if outside else direction
        if abs(phase(tangent / chord) - angle) > radians(12):
            return None
    apex = start + chord * (0.5 + 0.5j * tan(half / 2))
    extension_center = start + center * chord if outside else None
    return abs(degrees(half) * 2), apex, chord / abs(chord), size, extension_center


def _landings(head, center, extensions, lines):
    """Follow the same circle beyond an outside head to the tangent under the text."""
    base, tip, size = head
    radius = abs(tip - center)
    for contact in (tip, base):
        for path, join in _nearby(extensions, contact):
            along = (join - tip) / (base - tip)
            if along.real <= 1 or abs(along.imag) > .5 * along.real:
                continue
            if any(abs(abs(p - center) - radius) > .01 * size for p in _samples(path)):
                continue
            for end in _nearby(lines, join):
                stem = end - join
                if abs(stem) < size or (stem / (join - tip)).real <= 0:
                    continue
                axis = stem / abs(stem)
                if abs(((join - center) / axis).real) <= .04 * radius:
                    yield (join + end) / 2, axis


def _supports(label: dict, apex: complex, axis: complex, size: float) -> bool:
    # A readable label may be flipped 180 degrees and lie on either side.
    if abs((rect(1, radians(label['angle'])) / axis).imag) > 0.1:
        return False
    left, bottom, right, top = label['box']
    center = complex(left + right, bottom + top) / 2
    offset = (center - apex) / axis
    return abs(offset.real) <= size and abs(offset.imag) <= 2.5 * size


def angle_labels(page: PageObject, labels: list[dict], arrows: list) -> list[dict]:
    """Return the original supported labels in input order, in PDF user space."""
    candidates = {}
    for index, label in enumerate(labels):
        match = _DEGREES.fullmatch(label['text'].strip())
        if match:
            value = float(match[1].replace(',', '.'))
            if 0 < value < 360:
                candidates[index] = value
    if not candidates or len(arrows) < 2:
        return []

    ends = defaultdict(list)
    for base, tip, size in arrows:
        head = complex(*base), complex(*tip), size
        for point in head[:2]:
            ends[round(point.real), round(point.imag)].append((point, head))

    found = set()
    curves, extensions, lines = _strokes(page)
    for path in curves:
        starts = _nearby(ends, path[0][0])
        stops = _nearby(ends, path[-1][-1])
        for left, right in product(starts, stops):
            arc = _arc(path, left, right)
            if arc is None:
                continue
            sweep, apex, axis, size, center = arc
            anchors = [(apex, axis)]
            if center is not None:
                for head in (left, right):
                    anchors.extend(_landings(head, center, extensions, lines))
            matches = [i for i, value in candidates.items() if abs(value - sweep) <= .1
                       and any(_supports(labels[i], point, direction, size) for point, direction in anchors)]
            if len(matches) == 1:
                found.add(matches[0])
    return [labels[i] for i in sorted(found)]
