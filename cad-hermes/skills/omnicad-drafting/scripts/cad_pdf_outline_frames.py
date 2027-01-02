"""Read the ruled cells and tolerance symbols of path-only CAD sheets."""

from itertools import pairwise

from ezdxf.math import Vec2

from cad_dxf_dimension_frames import match_frames, quadrilateral
from cad_pdf_part_geometry import _arrows
from cad_source_pdf_holes import _circle, _layer_operations, _painted_paths
from cad_valve_connection_pdf import _page_paths


def outline_geometry(page, operations, report):
    """Collect visible shafts, frame graphics and arrowheads even without a PDF font resource."""
    paths = _page_paths(page, page.pdf)
    starts = [op for _, op in operations if op in (b'm', b're')]
    if len(paths) != len(starts):
        report['incomplete'] = True
        return [], [], [], [], []
    resources = page['/Resources'] if '/Resources' in page else {}
    styles = resources['/ExtGState'] if '/ExtGState' in resources else {}
    # A filled triangle is an arrow candidate. Other fill-only paths are glyphs
    # or shading, and must never contribute lines to the dimension geometry.
    painted = []
    start = end = 0
    for args, op in operations:
        if op in (b'm', b're'):
            end += 1
        elif op in (b'f', b'F', b'f*') and end == start + 1:
            path = paths[start]
            if len(path) == 3:
                path.append(path[0])
            if len(path) == 4 and path[0] == path[-1]:
                op = b'B'
        if op in (b'S', b's', b'n', b'f', b'F', b'f*', b'B', b'B*', b'b', b'b*'):
            start = end
        painted.append((args, op))
    operations = _layer_operations(page, painted, resources)
    outlines, slants, lines, circles, triangles = [], [], [], [], []
    for operator, path in zip(starts, paths, strict=True):
        if operator == b're' and len(path) == 4:
            path.append(path[0])
    for path, cubics, clip in _painted_paths(page, operations, paths, styles):
        left, bottom, right, top = clip
        if not all(left <= x <= right and bottom <= y <= top for x, y in path):
            continue
        if not cubics and len(path) == 4 and path[0] == path[-1]:
            triangles.append(path)
        elif circle := _circle(path, cubics):
            x, y, radius = circle
            circles.append((Vec2(x, y), radius))
        elif not cubics and len(path) == 5 and path[0] == path[-1]:
            shape = quadrilateral([Vec2(point) for point in path[:-1]], True)
            if shape:
                box, kind, closed = shape
                if kind == 'outer':
                    outlines.append((box, closed))
                else:
                    slants.append(box)
        elif not cubics and len(path) <= 4:
            lines.extend((Vec2(a), Vec2(b)) for a, b in pairwise(path) if a != b)
    return outlines, slants, lines, circles, _arrows(triangles)


def frame_labels(geometry, labels: list[dict], report: dict) -> tuple[list[dict], set[int]]:
    outlines, slants, lines, circles, _ = geometry
    if not outlines:
        return [], set()
    if len(outlines) * (len(lines) + len(labels) + len(circles) + len(slants)) > 2_000_000:
        report['incomplete'] = True
        return [], set()
    tokens = []
    for index, label in enumerate(labels):
        l, b, r, t = label['box']
        token = {'handle': str(index), 'text': label['text'], 'height': t - b}
        tokens.append(((l + r) / 2, (b + t) / 2, token))
    frames = match_frames(outlines, slants, tokens, lines, circles)
    result = []
    for key, frame in frames.items():
        if not frame:
            report['incomplete'] = True
            continue
        # Protect the complete frame while pointing at the printed tolerance value.
        result.append({'text': frame.text, 'box': (*frame.box.extmin, *frame.box.extmax),
                       'origin': labels[int(key)]['box']})
    return result, {int(key) for key in frames}
