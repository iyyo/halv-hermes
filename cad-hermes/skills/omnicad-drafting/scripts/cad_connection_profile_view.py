"""Verify projected side profiles against visible PDF strokes before view partitioning."""

from dataclasses import dataclass

from pypdf import PageObject
from cad_valve_table import point_origin_ratio


@dataclass(frozen=True)
class ProfileView:
    segments: list[int]
    contours: list[int]
    preview: list[float]

    def locate(self, page: PageObject, segments: list, contours: list, bindings: list, regions: list) -> None:
        """Index the selected page paths, after remapping to the compact evidence arrays."""
        for row in bindings + regions:
            if row['status'] != 'matched' or len(row['candidateIndices']) != 1:
                continue
            index = row['candidateIndices'][0]
            if 'handle' in row:
                line = segments[index]
                points = [line['start'], line['end']]
            else:
                points = contours[index]['points']
            ratios = [point_origin_ratio(page, *point) for point in points]
            if not all(ratios):
                continue
            xs, ys = zip(*ratios)
            # A horizontal or vertical stroke needs a visible box, including at a crop edge.
            pad = 0.012 if 'handle' in row else 0.004
            row['previewBounds'] = [max(0, min(xs) - pad), max(0, min(ys) - pad),
                                    min(1, max(xs) + pad), min(1, max(ys) + pad)]


def _edge(start: list, end: list) -> tuple:
    points = (tuple(round(value, 6) for value in point) for point in (start, end))
    return tuple(sorted(points))


def profile_view(page: PageObject, segments: list, contours: list, anchor: dict, geometry: dict) -> ProfileView | None:
    """Preserve the source page's indices until the normal evidence selection step."""
    if anchor.get('method') != 'vector-hole-pattern':
        return None
    # The PDF path readers share the parser that calls this function.
    from cad_connection_profile import aligned_profile
    from cad_connection_profile_visibility import visible_profile_paths
    from cad_stroke_dimensions import _bounds as preview_bounds

    matched = aligned_profile(segments, contours, anchor, geometry)
    if not matched:
        return None
    visible = visible_profile_paths(page, page.pdf)
    if not visible:
        return None
    lines, loops = visible
    indices, regions = matched
    for index in regions:
        points = contours[index]['points']
        loop = frozenset(_edge(a, b) for a, b in zip(points, points[1:]))
        if loop not in loops:
            return None
    endpoints = []
    for index in indices:
        line = segments[index]
        if _edge(line['start'], line['end']) not in lines:
            return None
        endpoints.extend((line['start'], line['end']))
    if not endpoints:
        return None
    xs, ys = zip(*endpoints)
    box = preview_bounds(page, (min(xs), max(xs), min(ys), max(ys)))
    if not box:
        return None
    return ProfileView(indices, regions, [box[key] for key in ('left', 'top', 'right', 'bottom')])
