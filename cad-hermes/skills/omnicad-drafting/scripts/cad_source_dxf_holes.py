"""Collect visible model-space circles in the source preview's coordinate system."""

from math import dist, isclose, isfinite, pi, tau
import re

from ezdxf import bbox
from ezdxf.document import Drawing
from ezdxf.math import Matrix44, Vec2
from ezdxf.math.rtree import RTree

from cad_dxf_dimension_candidates import _BOM_LAYER, _page_bounds
from cad_external_arc_outline import ArcOutline
from cad_external_frame import MAX_VERTICES, _paper_transforms, _polyline
from cad_external_outline import Outline
from cad_external_views import _continuous, _visible
from cad_frame_role import frame_role
from cad_precision_callouts import MAX_TEXTS
from cad_precision_source_circle import MAX_CIRCLE_INSTANCES, _index
from cad_precision_title import MAX_ENTITIES


Circle = tuple[float, float, float]
_MARKS = re.compile(r'气泡|球标|标号|编号|中心线|分度圆|BALLOON|BUBBLE|CALLOUT|CENTER(?:LINE)?$', re.I)


def _annotation(name: str) -> bool:
    return bool(frame_role(name) or _BOM_LAYER.search(name) or _MARKS.search(name))


def _outline(doc: Drawing, entity) -> bool:
    data = entity.dxf
    return (not data.thickness and not data.extrusion.xy
            and not _annotation(data.layer) and _continuous(doc, entity))


def _round_outline(entity, matrix: Matrix44) -> Circle | None:
    """Use only closed contours. Calibrated DWGs may store circles as short straight chords."""
    if entity.has_width or not 2 <= len(entity) <= MAX_VERTICES:
        return None
    data = _polyline(entity, matrix)
    if not data:
        return None
    points, _, bulges = data
    if points[0] == points[-1] and not bulges[-1]:
        points, bulges = points[:-1], bulges[:-1]
    curved = any(bulges)
    if (curved and not all(bulges)) or (not curved and len(points) < 16):
        return None
    try:
        outline = ArcOutline(points, bulges) if curved else Outline(points)
    except ValueError:
        # Self-intersections and degenerate paths cannot describe a complete hole.
        return None
    left, bottom, right, top = outline.bounds
    width, height = right - left, top - bottom
    center = (left + right) / 2, (bottom + top) / 2
    radius = (width + height) / 4
    if curved:
        if not isclose(width, height, rel_tol=1e-6) or not isclose(outline.area, pi * radius ** 2, rel_tol=1e-6):
            return None
    else:
        # Calibrated Q944F contours vary by up to 6.4% in aspect and 8.6% in vertex radius.
        if not isclose(width, height, rel_tol=.07):
            return None
        if any(abs(dist(p, center) - radius) > .09 * radius for p in points):
            return None
        # A long closing chord can hide a missing arc even when all vertices are on the circle.
        max_chord = radius * min(.4, 1.5 * tau / len(points))
        if any(dist(a, b) > max_chord for a, b in zip(points, points[1:] + points[:1])):
            return None
    return (*center, radius)


def _label_points(doc: Drawing, entity, matrix: Matrix44):
    if not _visible(doc, entity) or not entity.dxf.hasattr('insert') or not entity.plain_text().strip():
        return
    if entity.dxftype() == 'ATTRIB' and entity.is_invisible:
        return
    anchor = entity.dxf.insert if entity.dxftype() == 'MTEXT' else entity.get_placement()[1]
    yield Vec2(matrix.transform(anchor))
    box = bbox.extents([entity])
    if box.has_data:
        yield Vec2(matrix.transform(box.center))


def _native_circles(doc: Drawing, matrices: dict):
    for bucket in _index(doc, matrices).values():
        for center, path, entity in bucket:
            if not _outline(doc, entity):
                continue
            scale = matrices[path].transform_direction((1, 0, 0)).magnitude
            radius = entity.dxf.radius * scale
            if radius > 0 and isfinite(radius):
                yield center.x, center.y, radius


def _model_circles(doc: Drawing) -> list[Circle]:
    root = doc.modelspace()
    matrices = {}
    circles = []
    labels = []
    remaining = MAX_ENTITIES
    # Walk only placed, visible, unclipped instances, starting at the renderer's model layout.
    for path, matrix in _paper_transforms(doc, root):
        layout = doc.entitydb[path[-1]].block() if path else root
        remaining -= len(layout)
        if remaining < 0:
            return []
        if path:
            ref = doc.entitydb[path[-1]]
            if path[:-1] not in matrices or _annotation(ref.dxf.name) or _annotation(ref.dxf.layer):
                continue
        matrices[path] = matrix
        for entity in layout:
            kind = entity.dxftype()
            if kind in ('TEXT', 'MTEXT', 'ATTRIB') or (kind == 'ATTDEF' and entity.is_const):
                labels.extend(_label_points(doc, entity, matrix))
            elif kind == 'INSERT' and _visible(doc, entity):
                # Attached attributes are already positioned in the parent's coordinates.
                remaining -= len(entity.attribs)
                if remaining < 0 or len(entity.attribs) > MAX_TEXTS:
                    return []
                for attribute in entity.attribs:
                    labels.extend(_label_points(doc, attribute, matrix))
            elif kind in ('LWPOLYLINE', 'POLYLINE'):
                remaining -= len(entity)
                if remaining < 0:
                    return []
                if not entity.is_closed or not _outline(doc, entity):
                    continue
                if circle := _round_outline(entity, matrix):
                    circles.append(circle)
            if len(labels) > 2 * MAX_TEXTS or len(circles) > MAX_CIRCLE_INSTANCES:
                return []

    circles.extend(_native_circles(doc, matrices))
    if len(circles) > MAX_CIRCLE_INSTANCES:
        return []
    if not labels or not circles:
        return circles
    marks = RTree(labels)
    return [(x, y, r) for x, y, r in circles
            if next(marks.points_in_sphere(Vec2(x, y), r), None) is None]


def dxf_hole_rings(doc: Drawing) -> list[list[dict[str, float]]]:
    """Return candidate rings on the unrotated page, using the same bounds as dimension labels."""
    from cad_source_hole_rings import hole_rings

    try:
        model = _model_circles(doc)
    except (ValueError, ArithmeticError):
        # Incomplete block traversal or invalid geometry cannot establish a complete ring.
        return []
    if len(model) < 3:
        return []
    bounds = _page_bounds(doc, None)
    if not bounds:
        return []
    left, bottom, right, top = bounds
    width, height = right - left, top - bottom
    if width <= 0 or height <= 0:
        return []
    circles = [((x - left) / width, (top - y) / height, r / width) for x, y, r in model]
    return hole_rings(circles, width / height)
