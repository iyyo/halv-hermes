"""Locate a unique connection end in the raw coordinates used for PDF section binding."""

from cmath import phase, rect
from math import radians, tau
from pathlib import Path

from pypdf import PdfReader
from pypdf.errors import PyPdfError

from cad_pdf_evidence import MAX_CONTENT_BYTES, MAX_FILE_BYTES, MAX_PAGES
from cad_pdf_outline_forms import flattened_page
from cad_source_pdf_holes import _MAX_PATHS, _circle, _layer_operations, _painted_paths
from cad_stroke_dimensions import _bounds as preview_bounds
from cad_valve_connection_pdf import _page_paths, section_vector_evidence


_MAX_CIRCLES = 2048
_READ_ERRORS = (PyPdfError, OSError, KeyError, IndexError, TypeError, ValueError, ArithmeticError,
                RecursionError, NotImplementedError)


def _visible_circles(page, contents):
    # Keep raw PDF axes. The balloon reader converts to rotated, top-left page ratios
    # and excludes circles containing text, which can discard the outer rim.
    operations = contents.operations
    count = sum(op in (b'm', b're') for _, op in operations)
    if count > _MAX_PATHS:
        raise ValueError('Too many connection paths')
    paths = _page_paths(page, page.pdf)
    if len(paths) != count:
        raise ValueError('Cannot associate strokes with paths')
    resources = page['/Resources'] if '/Resources' in page else {}
    styles = resources['/ExtGState'] if '/ExtGState' in resources else {}
    operations = _layer_operations(page, operations, resources)
    circles = set()
    for path, cubics, clip in _painted_paths(page, operations, paths, styles):
        circle = _circle(path, cubics)
        if circle is None:
            continue
        x, y, radius = circle
        left, bottom, right, top = clip
        if left + radius <= x <= right - radius and bottom + radius <= y <= top - radius:
            # Identical overprinted paths represent one visible circle.
            circles.add((complex(round(x, 9), round(y, 9)), round(radius, 9)))
            if len(circles) > _MAX_CIRCLES:
                raise ValueError('Too many connection circles')
    return circles


def _offsets(end):
    """Verify the DWG slots once, retaining the measured phase relative to +X."""
    count = end['holeCount']
    if not 3 <= count <= _MAX_CIRCLES or len(end['holes']) != count:
        return None
    center = complex(*end['center'])
    pitch = end['pitch']['diameter'] / 2
    radius = end['holeDiameter'] / 2
    if not 0 < end['bore']['diameter'] / 2 < pitch - radius < pitch + radius < end['outer']['diameter'] / 2:
        return None
    holes = sorted(end['holes'], key=lambda hole: hole['angleDegrees'])
    first = radians(holes[0]['angleDegrees'])
    offsets = []
    for index, hole in enumerate(holes):
        offset = complex(*hole['center']) - center
        if not abs(offset - rect(pitch, first + index * tau / count)) <= 1e-6:
            return None
        if not abs(offset - rect(pitch, radians(hole['angleDegrees']))) <= 1e-6:
            return None
        if not abs(hole['radius'] - radius) <= 1e-6:
            return None
        offsets.append(offset)
    return offsets


def _matches(circles, outer, end, offsets, scale):
    center, radius = outer
    inner = scale * end['bore']['diameter'] / 2
    pitch = scale * end['pitch']['diameter'] / 2
    hole_radius = scale * end['holeDiameter'] / 2
    # Plotter rounding affects both endpoints of a diameter. Bound the allowance
    # in PDF points and relative to the features, including on reduced sheets.
    tolerance = min(.12, .002 * radius, .04 * hole_radius)
    inner_found = pitch_found = False
    occupied = set()
    for point, size in circles:
        if (point, size) == outer:
            continue
        delta = point - center
        radial = abs(delta)
        if radial <= tolerance:
            if not inner_found and abs(size - inner) <= min(tolerance, .005 * inner):
                inner_found = True
            elif not pitch_found and abs(size - pitch) <= tolerance:
                pitch_found = True
            else:
                return False
        elif inner < radial < radius:
            if abs(radial - pitch) > tolerance or abs(size - hole_radius) > min(tolerance, .02 * hole_radius):
                return False
            # One positive uniform scale and translation only. Never rotate a
            # different clocking into place or count two circles in one slot.
            slot = round(phase(delta / offsets[0]) * len(offsets) / tau) % len(offsets)
            if slot in occupied or abs(delta - scale * offsets[slot]) > tolerance:
                return False
            occupied.add(slot)
    # A dashed or omitted pitch circle is verified by every hole centre.
    return inner_found and len(occupied) == len(offsets)


def _anchors(reader, end, offsets):
    remaining = MAX_CONTENT_BYTES
    for number, source in enumerate(reader.pages, 1):
        page = flattened_page(source)
        if page is None:
            raise ValueError('Cannot rule out another connection view')
        contents = page.get_contents()
        if contents is None:
            continue
        remaining -= len(contents.get_data())
        if remaining < 0:
            raise ValueError('Connection content exceeds budget')
        circles = _visible_circles(page, contents)
        if len(circles) < len(offsets) + 2:
            continue
        for outer in circles:
            center, radius = outer
            scale = 2 * radius / end['outer']['diameter']
            if .01 < scale < 100 and _matches(circles, outer, end, offsets, scale):
                x, y = center.real, center.imag
                anchor = {
                    'page': number, 'modelCenter': end['center'], 'pdfCenter': [x, y],
                    'pointsPerUnit': round(scale, 9), 'confidence': .8, 'method': 'vector-hole-pattern',
                }
                # Preview bounds are optional. Section binding still uses raw PDF coordinates.
                try:
                    bounds = preview_bounds(page, (x - radius, x + radius, y - radius, y + radius))
                except _READ_ERRORS:
                    bounds = None
                if bounds:
                    anchor['boundsRatio'] = [bounds[key] for key in ('left', 'top', 'right', 'bottom')]
                yield anchor


def match_connection_page(pdf: Path, geometry: dict) -> dict | None:
    """Require exactly one complete match across all views and pages."""
    try:
        end = geometry['connectionEnd']
        offsets = _offsets(end)
        if not offsets or pdf.stat().st_size > MAX_FILE_BYTES:
            return None
        with pdf.open('rb') as source:
            reader = PdfReader(source)
            if len(reader.pages) > MAX_PAGES:
                return None
            matches = _anchors(reader, end, offsets)
            first = next(matches, None)
            return first if first and next(matches, None) is None else None
    except _READ_ERRORS:
        return None


def attach_connection_pdf(pdf: Path, geometry: dict) -> None:
    """Keep cross-page hatch hints separate from model-to-page evidence."""
    for key in ('pageAnchor', 'pdfSectionEvidence', 'sectionHint'):
        geometry.pop(key, None)
    anchor = match_connection_page(pdf, geometry)
    if not anchor:
        return
    geometry['pageAnchor'] = anchor
    try:
        section = section_vector_evidence(pdf, geometry, anchor, anchor['page'])
        if not section:
            return
        geometry['pdfSectionEvidence'] = section
        views = [view for view in section.get('viewPartitions', []) if view['id'] == 'section-view']
        # An unhatched side profile can coexist with an assembly section on another sheet.
        if len(views) != 1 or (views[0]['status'] != 'unresolved' and not section.get('previewBounds')):
            return
        from cad_connection_section_hint import section_hint

        hint = section_hint(pdf)
        if hint and hint['page'] != anchor['page']:
            geometry['sectionHint'] = hint
    except _READ_ERRORS:
        return
