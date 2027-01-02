"""Locate a valve connection-end anchor in a vector PDF without inferring dimensions."""

from collections import defaultdict
import hashlib
import json
from math import atan2, degrees, hypot
from pathlib import Path

from pypdf import PdfReader
from pypdf.generic import ContentStream
from cad_connection_profile_paths import form_paths
from cad_connection_profile_view import profile_view
from cad_valve_connection_pdf_contours import reconstruct_hatch_contours
from cad_valve_connection_pdf_views import (is_page_frame, is_page_frame_segment,
                                            partition_pdf_views, select_pdf_view_evidence)


def _multiply(left, right):
    a, b, c, d, e, f = left
    g, h, i, j, k, l = right
    return (a * g + c * h, b * g + d * h, a * i + c * j, b * i + d * j,
            a * k + c * l + e, b * k + d * l + f)


def _transform(matrix, point):
    a, b, c, d, e, f = matrix
    x, y = point
    return [a * x + c * y + e, b * x + d * y + f]


def _page_paths(page, reader, *, operations=None):
    paths, path = [], []
    matrix = (1, 0, 0, 1, 0, 0)
    stack = []

    def finish():
        nonlocal path
        if path:
            paths.append(path)
            path = []

    instructions = ContentStream(page.get_contents(), reader).operations if operations is None else operations
    for operands, operator in instructions:
        op = operator.decode() if isinstance(operator, bytes) else str(operator)
        if op == 'q':
            stack.append(matrix)
        elif op == 'Q':
            finish()
            if stack:
                matrix = stack.pop()
        elif op == 'cm':
            matrix = _multiply(matrix, tuple(float(value) for value in operands))
        elif op == 'm':
            finish()
            path = [_transform(matrix, (float(operands[0]), float(operands[1])))]
        elif op == 'l' and path:
            path.append(_transform(matrix, (float(operands[0]), float(operands[1]))))
        elif op == 'c' and path:
            path.extend(_transform(matrix, (float(operands[index]), float(operands[index + 1])))
                        for index in (0, 2, 4))
        elif op == 're':
            finish()
            x, y, width, height = (float(value) for value in operands)
            path = [_transform(matrix, point) for point in (
                (x, y), (x + width, y), (x + width, y + height), (x, y + height))]
        elif op in ('h', 's', 'b', 'b*') and path and path[0] != path[-1]:
            path.append(path[0])
        if op in ('S', 's', 'f', 'f*', 'F', 'B', 'b', 'B*', 'b*', 'n'):
            finish()
    finish()
    return paths


def _circle_candidates(page, reader):
    candidates = []
    for points in _page_paths(page, reader):
        if len(points) < 8:
            continue
        xs = [point[0] for point in points]
        ys = [point[1] for point in points]
        left, right, bottom, top = min(xs), max(xs), min(ys), max(ys)
        width, height = right - left, top - bottom
        if width <= 5 or height <= 5 or abs(width - height) > max(0.75, width * 0.03):
            continue
        center = ((left + right) / 2, (bottom + top) / 2)
        radius = (width + height) / 4
        radial_error = max(abs(hypot(point[0] - center[0], point[1] - center[1]) - radius)
                           for point in points)
        if radial_error > max(1.5, radius * 0.16):
            continue
        candidates.append({'center': [round(center[0], 9), round(center[1], 9)],
                           'diameter': round(radius * 2, 9), 'points': len(points)})
    return candidates


def _contour_area(points):
    return sum(left[0] * right[1] - right[0] * left[1]
               for left, right in zip(points, [*points[1:], points[0]])) / 2


def _bounds(points):
    return [round(min(point[0] for point in points), 9),
            round(min(point[1] for point in points), 9),
            round(max(point[0] for point in points), 9),
            round(max(point[1] for point in points), 9)]


def _segment_row(start, end):
    length = hypot(end[0] - start[0], end[1] - start[1])
    return {
        'start': [round(start[0], 9), round(start[1], 9)],
        'end': [round(end[0], 9), round(end[1], 9)],
        'length': round(length, 9),
        'directionDegrees': round(degrees(atan2(end[1] - start[1], end[0] - start[0])) % 180, 9),
    }


def _pdf_section_paths(page, reader):
    width, height = float(page.cropbox.width), float(page.cropbox.height)
    left, bottom = float(page.cropbox.left), float(page.cropbox.bottom)
    segments = []
    contours = []
    paths = _page_paths(page, reader)
    paths.extend(form_paths(page, reader))
    for points in paths:
        if len(points) < 2:
            continue
        bounds = _bounds(points)
        path_width, path_height = bounds[2] - bounds[0], bounds[3] - bounds[1]
        page_frame = is_page_frame([bounds[0] - left, bounds[1] - bottom, bounds[2] - left, bounds[3] - bottom], width, height)
        closed = len(points) >= 4 and hypot(points[0][0] - points[-1][0], points[0][1] - points[-1][1]) <= 1e-6
        if closed and not page_frame and path_width >= 4 and path_height >= 4:
            area = abs(_contour_area(points[:-1]))
            radius = (path_width + path_height) / 4
            center = ((bounds[0] + bounds[2]) / 2, (bounds[1] + bounds[3]) / 2)
            radial_error = max(abs(hypot(point[0] - center[0], point[1] - center[1]) - radius)
                               for point in points[:-1])
            if area >= 4 and radial_error > max(1.5, radius * 0.16):
                contours.append({
                    'points': [[round(point[0], 9), round(point[1], 9)] for point in points[:257]],
                    'bounds': bounds, 'area': round(area, 9), 'closed': True,
                })
        for start, end in zip(points, points[1:]):
            length = hypot(end[0] - start[0], end[1] - start[1])
            if length >= 0.05 and not page_frame and (closed or not is_page_frame_segment(
                    _bounds([(x - left, y - bottom) for x, y in (start, end)]), width, height)):
                segments.append(_segment_row(start, end))
    unique = {}
    for segment in segments:
        endpoints = sorted((segment['start'], segment['end']))
        key = tuple(round(value, 6) for point in endpoints for value in point)
        unique[key] = segment
    return list(unique.values()), contours


def _point_distance(left, right):
    return hypot(left[0] - right[0], left[1] - right[1])


def _anchor_transform(anchor):
    center = anchor['modelCenter']
    scale = anchor['pointsPerUnit']
    pdf_center = anchor['pdfCenter']
    return (scale, 0, 0, scale,
            pdf_center[0] - center[0] * scale,
            pdf_center[1] - center[1] * scale)


def _binding_score(expected, candidate):
    direct = (_point_distance(expected['start'], candidate['start']) +
              _point_distance(expected['end'], candidate['end'])) / 2
    reverse = (_point_distance(expected['start'], candidate['end']) +
               _point_distance(expected['end'], candidate['start'])) / 2
    endpoint_error = min(direct, reverse)
    length_error = abs(candidate['length'] - expected['length']) / max(expected['length'], 1)
    angle_error = abs(expected['directionDegrees'] - candidate['directionDegrees'])
    angle_error = min(angle_error, 180 - angle_error) / 90
    midpoint = [(expected['start'][0] + expected['end'][0]) / 2,
                (expected['start'][1] + expected['end'][1]) / 2]
    candidate_midpoint = [(candidate['start'][0] + candidate['end'][0]) / 2,
                          (candidate['start'][1] + candidate['end'][1]) / 2]
    midpoint_error = _point_distance(midpoint, candidate_midpoint) / max(expected['length'], 1)
    return endpoint_error / max(4, expected['length'] * 0.1) + length_error * 2 + angle_error + midpoint_error


def _expected_pdf_segment(segment, anchor, coordinate_transform=None):
    matrix = coordinate_transform or _anchor_transform(anchor)
    return _segment_row(_transform(matrix, segment['start']), _transform(matrix, segment['end']))


def _expected_pdf_region(region, anchor, coordinate_transform=None):
    matrix = coordinate_transform or _anchor_transform(anchor)
    points = [_transform(matrix, point) for point in region['points']]
    determinant = abs(matrix[0] * matrix[3] - matrix[1] * matrix[2])
    return {'bounds': _bounds(points), 'area': region['area'] * determinant}


def _region_binding_score(expected, candidate):
    left, top, right, bottom = expected['bounds']
    size = max(right - left, bottom - top, 1)
    bounds_error = sum(abs(a - b) for a, b in zip(expected['bounds'], candidate['bounds'])) / (size * 4)
    area_error = abs(expected['area'] - candidate['area']) / max(expected['area'], 1)
    return bounds_error + area_error


def section_vector_evidence(pdf: Path, geometry: dict, anchor: dict, page_number: int = 1) -> dict | None:
    """Extract PDF section paths and keep DWG-to-PDF matches as reviewable candidates."""
    if not pdf.is_file() or page_number < 1:
        return None
    reader = PdfReader(str(pdf))
    if page_number > len(reader.pages):
        return None
    page = reader.pages[page_number - 1]
    if '/Contents' not in page:
        return None
    segments, contours = _pdf_section_paths(page, reader)
    if not segments:
        return None
    profile = profile_view(page, segments, contours, anchor, geometry)
    size = (float(page.cropbox.width), float(page.cropbox.height))
    views = partition_pdf_views(segments, contours, size, anchor, geometry, profile)
    section_view = next(view for view in views if view['id'] == 'section-view')
    if not profile and section_view['segmentIndices']:
        reconstructed = reconstruct_hatch_contours(segments, section_view['segmentIndices'], section_view['bounds'])
        section_view['contourIndices'].extend(range(len(contours), len(contours) + len(reconstructed)))
        contours.extend(reconstructed)
    segments, contours, views = select_pdf_view_evidence(segments, contours, views, profile=profile)
    source_segments = geometry.get('sectionView', {}).get('segments', [])
    has_section_bounds = bool(geometry.get('sectionView', {}).get('bounds'))
    section_view = next(view for view in views if view['id'] == 'section-view')
    section_transform = section_view.get('coordinateTransform')
    section_segment_indices = (section_view['segmentIndices'] if section_transform and (has_section_bounds or profile) else
                               list(range(len(segments))) if section_transform and source_segments else [])
    section_contour_indices = (section_view['contourIndices'] if section_transform and (has_section_bounds or profile) else
                               list(range(len(contours))) if section_transform and geometry.get('sectionView', {}).get('regions') else [])
    bindings = []
    for ordinal, source in enumerate(source_segments):
        expected = _expected_pdf_segment(source, anchor, section_transform)
        candidates = sorted(
            ({'index': index, 'score': round(_binding_score(expected, segments[index]), 9)}
             for index in ([ordinal] if profile else section_segment_indices)),
            key=lambda item: item['score'])
        candidates = [item for item in candidates if item['score'] <= 2.5][:5]
        best = candidates[0]['score'] if candidates else None
        second = candidates[1]['score'] if len(candidates) > 1 else None
        matched = best is not None and best <= 0.35 and (second is None or second - best >= 0.08)
        status = 'matched' if matched else ('ambiguous' if candidates else 'unmatched')
        candidate_indices = [item['index'] for item in candidates]
        fingerprint = hashlib.sha256(json.dumps({
            'page': page_number, 'handle': source['handle'], 'candidateIndices': candidate_indices,
            'segments': [segments[index] for index in candidate_indices],
            'coordinateTransform': section_transform or _anchor_transform(anchor),
        }, ensure_ascii=False, sort_keys=True, separators=(',', ':')).encode('utf-8')).hexdigest()
        bindings.append({
            'handle': source['handle'], 'candidateIndices': candidate_indices,
            'status': status, 'confidence': round(max(0, min(0.99, 1 - (best if best is not None else 2.5) / 2.5)), 9),
            'needsConfirmation': True, 'evidenceFingerprint': fingerprint,
        })
    region_bindings = []
    for ordinal, region in enumerate(geometry.get('sectionView', {}).get('regions', [])):
        expected = _expected_pdf_region(region, anchor, section_transform)
        candidates = sorted(
            ({'index': index, 'score': round(_region_binding_score(expected, contours[index]), 9)}
             for index in ([ordinal] if profile else section_contour_indices)),
            key=lambda item: item['score'])
        candidates = [item for item in candidates if item['score'] <= 1.5][:5]
        best = candidates[0]['score'] if candidates else None
        second = candidates[1]['score'] if len(candidates) > 1 else None
        matched = best is not None and best <= 0.35 and (second is None or second - best >= 0.08)
        status = 'matched' if matched else ('ambiguous' if candidates else 'unmatched')
        candidate_indices = [item['index'] for item in candidates]
        candidate_details = [{
            'index': item['index'], 'score': item['score'], 'bounds': contours[item['index']]['bounds'],
            'area': contours[item['index']]['area'],
            'areaError': round(abs(expected['area'] - contours[item['index']]['area']) /
                               max(expected['area'], 1), 9),
        } for item in candidates]
        fingerprint = hashlib.sha256(json.dumps({
            'page': page_number, 'regionId': region['id'], 'candidateIndices': candidate_indices,
            'category': region.get('category'), 'kind': region.get('kind'),
            'kindCandidates': region.get('kindCandidates'), 'hatchAllowed': region.get('hatchAllowed'),
            'contours': [contours[index] for index in candidate_indices],
            'expectedBounds': expected['bounds'], 'expectedArea': round(expected['area'], 9),
            'coordinateTransform': section_transform or _anchor_transform(anchor),
        }, ensure_ascii=False, sort_keys=True, separators=(',', ':')).encode('utf-8')).hexdigest()
        region_bindings.append({
            'regionId': region['id'], 'candidateIndices': candidate_indices,
            'status': status, 'confidence': round(max(0, min(0.99, 1 - (best if best is not None else 1.5) / 1.5)), 9),
            'needsConfirmation': True, 'evidenceFingerprint': fingerprint,
            'expectedBounds': expected['bounds'], 'expectedArea': round(expected['area'], 9),
            'candidates': candidate_details,
            **({'category': region['category']} if region.get('category') else {}),
        })
    if profile:
        profile.locate(page, segments, contours, bindings, region_bindings)
    return {
        'page': page_number, 'method': 'vector-section-binding',
        **({'previewBounds': profile.preview} if profile else {}),
        'segmentCount': len(segments), 'contourCount': len(contours),
        'segments': segments, 'closedContours': contours, 'bindings': bindings,
        'regionBindings': region_bindings[:64], 'viewPartitions': views,
    }


def connection_page_anchor(pdf: Path, geometry: dict, page_number: int = 1) -> dict | None:
    """Return a PDF-point anchor for the most credible concentric circle group."""
    if not pdf.is_file() or page_number < 1:
        return None
    reader = PdfReader(str(pdf))
    if page_number > len(reader.pages):
        return None
    candidates = _circle_candidates(reader.pages[page_number - 1], reader)
    groups = defaultdict(list)
    for candidate in candidates:
        key = tuple(round(value, 1) for value in candidate['center'])
        groups[key].append(candidate)
    groups = [items for items in groups.values() if len(items) >= 2]
    if not groups:
        return None
    group = max(groups, key=lambda items: max(item['diameter'] for item in items))
    outer = max(group, key=lambda item: item['diameter'])
    expected = float(geometry['connectionEnd']['outer']['diameter'])
    if expected <= 0:
        return None
    scale = outer['diameter'] / expected
    if not 0.01 < scale < 100:
        return None
    center = geometry['connectionEnd']['center']
    return {
        'page': page_number,
        'modelCenter': [float(center[0]), float(center[1])],
        'pdfCenter': outer['center'],
        'pointsPerUnit': round(scale, 9),
        'confidence': round(min(0.99, 0.75 + min(0.2, (len(group) - 2) * 0.05)), 9),
        'method': 'vector-concentric-circles',
    }
