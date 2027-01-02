"""Collect stroked circles in the PDF crop box for manual hole-group review."""

from bisect import bisect_left
from itertools import islice, pairwise
from math import dist, isfinite, tau

from pypdf import PageObject
from pypdf.generic import IndirectObject

from cad_stroke_dimensions import _stroke
from cad_valve_connection_pdf import _bounds, _contour_area, _multiply, _page_paths
from cad_valve_table import point_origin_ratio


_MAX_BYTES = 4 * 1024 * 1024
_MAX_OPERATIONS = 150_000
_MAX_PATHS = 50_000
_MAX_LABELS = 4096
_STROKES = (b'S', b's', b'B', b'B*', b'b', b'b*')
_FINISH = (*_STROKES, b'n', b'f', b'f*', b'F')
_SHOW = (b'Tj', b'TJ', b"'", b'"')
_IDENTITY = (1, 0, 0, 1, 0, 0)
_Circle = tuple[float, float, float]


def _curve_points(path: list) -> list:
    # _page_paths retains both controls of each cubic. They lie outside the ink.
    points = [path[0]]
    for index in range(0, len(path) - 1, 3):
        a, b, c, d = (complex(*p) for p in path[index:index + 4])
        for t in (.25, .5, .75):
            u = 1 - t
            point = u**3 * a + 3 * u**2 * t * b + 3 * u * t**2 * c + t**3 * d
            points.append((point.real, point.imag))
        points.append(path[index + 3])
    return points


def _circle(path: list, cubics: int) -> _Circle | None:
    if not 9 <= len(path) <= 1025 or path[0] != path[-1]:
        return None
    if cubics:
        # Reject mixed paths and partial arcs closed with a straight chord.
        if len(path) != 3 * cubics + 1:
            return None
        path = _curve_points(path)
    left, bottom, right, top = _bounds(path)
    x, y = (left + right) / 2, (bottom + top) / 2
    radius = (right - left + top - bottom) / 4
    if not isfinite(radius) or radius <= 0:
        return None
    if any(abs(dist(point, (x, y)) - radius) > .03 * radius for point in path):
        return None
    # A close-path chord across a missing vertex can still pass the radial check.
    max_chord = radius * min(.53, 1.5 * tau / (len(path) - 1))
    if any(dist(a, b) > max_chord for a, b in pairwise(path)):
        return None
    if not 2.8 <= abs(_contour_area(path)) / radius**2 <= 3.2:
        return None
    return x, y, radius


def _clip_box(clip: tuple, paths: list) -> tuple:
    """Intersect an axis-aligned W/W* rectangle. Suppress uncertain clip regions."""
    if not clip or len(paths) != 1:
        return ()
    path = paths[0]
    if len(path) == 5 and path[0] == path[-1]:
        path = path[:-1]
    if len(path) != 4 or len({tuple(point) for point in path}) != 4:
        return ()
    left, bottom, right, top = _bounds(path)
    if any(a[0] != b[0] and a[1] != b[1] for a, b in pairwise([*path, path[0]])):
        return ()
    return max(left, clip[0]), max(bottom, clip[1]), min(right, clip[2]), min(top, clip[3])


def _layer_operations(page: PageObject, operations: list, resources: dict) -> list:
    """Keep path indices and graphics state aligned across hidden CAD layers."""
    document = page.pdf or (page.indirect_reference and page.indirect_reference.pdf)
    if '/Properties' not in resources or not document or '/OCProperties' not in document.root_object:
        return operations
    defaults = document.root_object['/OCProperties']['/D']
    off = set(defaults.get('/OFF', []))
    on = set(defaults.get('/ON', []))
    base_off = defaults.get('/BaseState') == '/OFF'
    hidden = {name for name, ref in resources['/Properties'].items()
              if isinstance(ref, IndirectObject) and (ref in off or (base_off and ref not in on))}
    if not hidden:
        return operations
    active = [True]
    result = []
    for args, op in operations:
        if op in (b'BMC', b'BDC'):
            layer = args[1] if len(args) == 2 and args[0] == '/OC' else None
            active.append(active[-1] and not (isinstance(layer, str) and layer in hidden))
        elif op == b'EMC' and len(active) > 1:
            active.pop()
        if not active[-1]:
            if op in _SHOW:
                continue
            if op in _STROKES:
                op = b'n'
        result.append((args, op))
    return result


def _painted_paths(page: PageObject, operations: list, paths: list, styles: dict):
    """Pair paint commands with the transformed subpaths in m/re order."""
    clip = tuple(map(float, page.cropbox))
    visible, solid = True, True
    stack = []
    start = end = 0
    cubics = {}
    unsupported = set()
    for args, op in operations:
        if op == b'q':
            stack.append((clip, visible, solid))
        elif op == b'Q' and stack:
            clip, visible, solid = stack.pop()
        elif op == b'gs' and args[0] in styles:
            style = styles[args[0]]
            if '/CA' in style:
                visible = float(style['/CA']) > 0
            if '/D' in style:
                solid = not style['/D'][0]
        elif op == b'd':
            solid = not args[0]
        elif op in (b'm', b're'):
            end += 1
        elif op == b'c':
            cubics[end - 1] = cubics.get(end - 1, 0) + 1
        elif op in (b'v', b'y'):
            # The shared path reader does not retain these shorthand curves.
            unsupported.add(end - 1)
        elif op in (b'W', b'W*'):
            clip = _clip_box(clip, paths[start:end])
        elif op in _FINISH:
            if op in _STROKES and clip and visible and solid:
                for index in range(start, end):
                    if index in unsupported:
                        continue
                    path = paths[index]
                    if index == end - 1 and op in (b's', b'b', b'b*') and path[-1] != path[0]:
                        path = [*path, path[0]]
                    yield path, cubics.get(index, 0), clip
            start = end


def _text_marks(page: PageObject, operations: list):
    """Locate balloon labels even when there is no decodable font."""
    for ref in page.annotations or []:
        annotation = ref.get_object()
        rect = annotation.get('/Rect')
        if annotation.get('/T') == 'AutoCAD SHX Text' and isinstance(rect, list) and len(rect) == 4:
            x1, y1, x2, y2 = map(float, rect)
            yield (x1 + x2) / 2, (y1 + y2) / 2

    matrix = text = _IDENTITY
    stack = []
    for args, op in operations:
        if op == b'q':
            stack.append(matrix)
        elif op == b'Q' and stack:
            matrix = stack.pop()
        elif op == b'cm':
            matrix = _multiply(matrix, tuple(map(float, args)))
        elif op == b'BT':
            text = _IDENTITY
        elif op == b'Tm':
            text = tuple(map(float, args))
        elif op in (b'Td', b'TD'):
            text = _multiply(text, (1, 0, 0, 1, *map(float, args)))
        elif op in _SHOW and args and args[-1]:
            yield _multiply(matrix, text)[4:]


def _has_label(circle: _Circle, marks: list) -> bool:
    x, y, radius = circle
    for index in range(bisect_left(marks, (x - radius,)), len(marks)):
        tx, ty = marks[index]
        if tx > x + radius:
            break
        if abs(ty - y) <= radius:
            return True
    return False


def _circles(page: PageObject, width: float) -> list[_Circle]:
    contents = page.get_contents()
    if contents is None or len(contents.get_data()) > _MAX_BYTES:
        return []
    operations = contents.operations
    if len(operations) > _MAX_OPERATIONS:
        return []
    count = sum(op in (b'm', b're') for _, op in operations)
    if not 3 <= count <= _MAX_PATHS:
        return []
    paths = _page_paths(page, page.pdf, operations=operations)
    if len(paths) != count:
        return []

    resources = page['/Resources'] if '/Resources' in page else {}
    styles = resources['/ExtGState'] if '/ExtGState' in resources else {}
    operations = _layer_operations(page, operations, resources)
    marks = list(islice(_text_marks(page, operations), _MAX_LABELS + 1))
    if len(marks) > _MAX_LABELS:
        return []
    candidates = []
    for path, cubics, clip in _painted_paths(page, operations, paths, styles):
        if not cubics and 4 <= len(path) <= 30 and _stroke(path).isdigit():
            left, bottom, right, top = _bounds(path)
            marks.append(((left + right) / 2, (bottom + top) / 2))
            if len(marks) > _MAX_LABELS:
                return []
            continue
        circle = _circle(path, cubics)
        if circle:
            x, y, radius = circle
            left, bottom, right, top = clip
            if left + radius <= x <= right - radius and bottom + radius <= y <= top - radius:
                candidates.append(circle)
    marks.sort()
    circles = []
    for circle in candidates:
        if _has_label(circle, marks):
            continue
        x, y, radius = circle
        origin = point_origin_ratio(page, x, y)
        if origin:
            circles.append((*origin, radius / width))
    return circles


def pdf_hole_rings(page: PageObject) -> list[list[dict[str, float]]]:
    """Return observed centers in read_page coordinates before the sideways turn."""
    from cad_source_hole_rings import hole_rings

    width, height = float(page.cropbox.width), float(page.cropbox.height)
    if page.rotation % 180:
        width, height = height, width
    if width <= 0 or height <= 0:
        return []
    circles = _circles(page, width)
    aspect = width / height
    return hole_rings(circles, aspect)
