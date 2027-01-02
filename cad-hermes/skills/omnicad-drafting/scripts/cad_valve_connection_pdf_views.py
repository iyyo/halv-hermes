"""Partition vector PDF geometry into reviewable drawing views."""

import hashlib
import json
from collections import defaultdict, deque
from math import hypot


def is_page_frame(bounds, width, height):
    left, bottom, right, top = bounds
    path_width = right - left
    path_height = top - bottom
    margins = (left, bottom, width - right, height - top)
    minimum_margin = max(24.0, min(width, height) * 0.03)
    return (path_width >= width * 0.85 and path_height >= height * 0.85 and
            max(margins) <= max(70.0, min(width, height) * 0.09) and
            min(margins) <= minimum_margin)


def is_page_frame_segment(bounds, width, height):
    left, bottom, right, top = bounds
    edge = max(24.0, min(width, height) * 0.04)
    # Short profile edges near a crop margin can also be competing matches.
    return ((right - left >= width * 0.85 and (top <= edge or bottom >= height - edge)) or
            (top - bottom >= height * 0.85 and (right <= edge or left >= width - edge)))


def _midpoint(segment):
    return ((segment['start'][0] + segment['end'][0]) / 2,
            (segment['start'][1] + segment['end'][1]) / 2)


def _bounds(points):
    return [round(min(point[0] for point in points), 9),
            round(min(point[1] for point in points), 9),
            round(max(point[0] for point in points), 9),
            round(max(point[1] for point in points), 9)]


def _segment_bounds(segment):
    return _bounds((segment['start'], segment['end']))


def _merge_bounds(bounds):
    return _bounds([(item[0], item[1]) for item in bounds] +
                   [(item[2], item[3]) for item in bounds])


def _coordinate_transform(source_bounds, target_bounds):
    if not source_bounds or not target_bounds:
        return None
    source_width = source_bounds[2] - source_bounds[0]
    source_height = source_bounds[3] - source_bounds[1]
    target_width = target_bounds[2] - target_bounds[0]
    target_height = target_bounds[3] - target_bounds[1]
    if min(source_width, source_height, target_width, target_height) <= 0:
        return None
    scale_x = target_width / source_width
    scale_y = target_height / source_height
    if abs(scale_x - scale_y) > max(scale_x, scale_y) * 1e-3:
        return None
    return (scale_x, 0, 0, scale_y,
            target_bounds[0] - source_bounds[0] * scale_x,
            target_bounds[1] - source_bounds[1] * scale_y)


def _inside(bounds, point, padding=0):
    return (bounds[0] - padding <= point[0] <= bounds[2] + padding and
            bounds[1] - padding <= point[1] <= bounds[3] + padding)


def _segment_near(segment, center, radius):
    return any(hypot(point[0] - center[0], point[1] - center[1]) <= radius
               for point in (segment['start'], segment['end'], _midpoint(segment)))


def _fingerprint(view):
    payload = {key: value for key, value in view.items() if key != 'evidenceFingerprint'}
    return hashlib.sha256(json.dumps(payload, ensure_ascii=False, sort_keys=True,
                                     separators=(',', ':')).encode('utf-8')).hexdigest()


def _component_indices(segments, width, height, anchor_center):
    cell_size = max(12.0, min(width, height) * 0.035)
    drawing_bounds = [width * 0.12, height * 0.06, width * 0.94, height * 0.92]
    cells = defaultdict(list)
    for index, segment in enumerate(segments):
        if segment['length'] < 5:
            continue
        midpoint = _midpoint(segment)
        if not _inside(drawing_bounds, midpoint):
            continue
        cells[(int(midpoint[0] // cell_size), int(midpoint[1] // cell_size))].append(index)
    if not cells:
        return list(range(len(segments))), cell_size
    target = (int(anchor_center[0] // cell_size), int(anchor_center[1] // cell_size))
    start = min(cells, key=lambda cell: hypot(cell[0] - target[0], cell[1] - target[1]))
    visited = {start}
    queue = deque([start])
    while queue:
        x, y = queue.popleft()
        for next_cell in ((x - 1, y - 1), (x - 1, y), (x - 1, y + 1),
                          (x, y - 1), (x, y + 1), (x + 1, y - 1),
                          (x + 1, y), (x + 1, y + 1)):
            if next_cell in cells and next_cell not in visited:
                visited.add(next_cell)
                queue.append(next_cell)
    indices = {index for cell in visited for index in cells[cell]}
    eligible = [index for cell in cells.values() for index in cell]
    pending = list(indices)
    while pending:
        current = pending.pop()
        current_points = (segments[current]['start'], segments[current]['end'])
        for index in eligible:
            if index in indices:
                continue
            other_points = (segments[index]['start'], segments[index]['end'])
            if min(hypot(left[0] - right[0], left[1] - right[1])
                   for left in current_points for right in other_points) <= cell_size:
                indices.add(index)
                pending.append(index)
    return sorted(indices), cell_size


def _hatch_component(segments, body_indices):
    hatch = [index for index in body_indices
             if segments[index]['length'] >= 2 and
             abs(segments[index]['directionDegrees'] - 135) <= 3]
    if not hatch:
        return None
    cells = defaultdict(list)
    for index in hatch:
        midpoint = _midpoint(segments[index])
        cells[(int(midpoint[0] // 10), int(midpoint[1] // 10))].append(index)
    visited = set()
    components = []
    for start in cells:
        if start in visited:
            continue
        visited.add(start)
        queue = deque([start])
        indices = []
        while queue:
            x, y = queue.popleft()
            indices.extend(cells[(x, y)])
            for next_cell in ((x - 1, y - 1), (x - 1, y), (x - 1, y + 1),
                              (x, y - 1), (x, y + 1), (x + 1, y - 1),
                              (x + 1, y), (x + 1, y + 1)):
                if next_cell in cells and next_cell not in visited:
                    visited.add(next_cell)
                    queue.append(next_cell)
        intercepts = {round((segments[index]['start'][0] + segments[index]['end'][0] +
                             segments[index]['start'][1] + segments[index]['end'][1]) / 2, 1)
                      for index in indices}
        length = sum(segments[index]['length'] for index in indices)
        if len(intercepts) >= 6 and length >= 30:
            components.append((length, indices))
    if not components:
        return None
    indices = max(components, key=lambda item: item[0])[1]
    return _merge_bounds([_segment_bounds(segments[index]) for index in indices]), indices


def _view(view_id, role, bounds, segment_indices, contour_indices, confidence,
          needs_confirmation, reason, transform=None, status='located'):
    view = {
        'id': view_id, 'role': role, 'bounds': bounds,
        'segmentIndices': list(dict.fromkeys(segment_indices)),
        'contourIndices': list(dict.fromkeys(contour_indices)),
        'confidence': round(confidence, 9), 'needsConfirmation': needs_confirmation,
        'reason': reason, 'status': status,
    }
    if transform is not None:
        view['coordinateTransform'] = [round(value, 9) for value in transform]
    view['evidenceFingerprint'] = _fingerprint(view)
    return view


def partition_pdf_views(segments, contours, page_size, anchor, geometry, profile=None):
    """Find the drawing body around the anchored end view and split review candidates."""
    width, height = page_size
    anchor_center = tuple(anchor['pdfCenter'])
    component_indices, cell_size = _component_indices(segments, width, height, anchor_center)
    if not component_indices:
        component_indices = list(range(len(segments)))
    component_bounds = _merge_bounds([_segment_bounds(segments[index]) for index in component_indices])
    drawing_bounds = [width * 0.12, height * 0.06, width * 0.94, height * 0.92]
    body_indices = [index for index, segment in enumerate(segments)
                    if _inside(component_bounds, _midpoint(segment), cell_size) and
                    _inside(drawing_bounds, _midpoint(segment))]
    if not body_indices:
        body_indices = component_indices
    body_bounds = _merge_bounds([_segment_bounds(segments[index]) for index in body_indices])
    outer = geometry.get('connectionEnd', {}).get('outer', {}).get('diameter', 0)
    radius = max(float(outer) * float(anchor.get('pointsPerUnit', 1)) / 2,
                 cell_size * 3)
    end_indices = [index for index in body_indices
                   if _segment_near(segments[index], anchor_center, radius)]
    end_set = set(end_indices)
    section_indices = [index for index in body_indices if index not in end_set]
    hatch = None
    # A failed multi-loop projection must not be accepted again by bounding-box fitting.
    require_profile = (anchor.get('method') == 'vector-hole-pattern' and
                       len(geometry.get('sectionView', {}).get('regions', [])) >= 2)
    if require_profile and not profile:
        section_indices = []
    elif profile:
        section_indices = profile.segments
        body_indices = sorted(set(body_indices).union(section_indices))
        body_bounds = _merge_bounds([_segment_bounds(segments[index]) for index in body_indices])
    else:
        hatch = _hatch_component(segments, section_indices)
    if hatch:
        core_bounds, _ = hatch
        hatch_bounds = [core_bounds[0] - 8, core_bounds[1] - 8,
                        core_bounds[2] + 8, core_bounds[3] + 8]
        section_indices = [index for index in section_indices
                           if _inside(hatch_bounds, _midpoint(segments[index]))]
    end_bounds = (_merge_bounds([_segment_bounds(segments[index]) for index in end_indices])
                  if end_indices else [anchor_center[0] - radius, anchor_center[1] - radius,
                                      anchor_center[0] + radius, anchor_center[1] + radius])
    section_bounds = (_merge_bounds([_segment_bounds(segments[index]) for index in section_indices])
                      if section_indices else body_bounds)

    def contours_in(bounds):
        return [index for index, contour in enumerate(contours)
                if _inside(bounds, ((contour['bounds'][0] + contour['bounds'][2]) / 2,
                                    (contour['bounds'][1] + contour['bounds'][3]) / 2))]

    scale = float(anchor.get('pointsPerUnit', 1))
    model_center = geometry.get('connectionEnd', {}).get('center', [0, 0])
    transform = (scale, 0, 0, scale,
                 anchor_center[0] - model_center[0] * scale,
                 anchor_center[1] - model_center[1] * scale)
    section_bounds_in_model = geometry.get('sectionView', {}).get('bounds')
    section_model_geometry = geometry.get('sectionView', {})
    section_transform = (_coordinate_transform(section_bounds_in_model, section_bounds)
                         if section_indices and section_bounds_in_model else
                         transform if section_indices and
                         (section_model_geometry.get('segments') or section_model_geometry.get('regions')) else None)
    if profile:
        section_transform = transform
        section_reason = '侧视轮廓与连接端按同一比例投影，闭合边界已核对，材料和剖切关系待确认。'
    elif require_profile:
        section_reason = '未能逐边核实同页侧视轮廓的完整性、唯一性和可见性，请对照原图。'
    elif section_transform is None:
        section_reason = '当前没有足够的独立剖视几何或等比例坐标依据，保留待确认状态。'
    elif hatch:
        section_reason = '剖视候选由斜线填充簇定位，需按轮廓和标注核对。'
    else:
        section_reason = '剖视候选由主图区域扣除端视候选得到，需按轮廓和标注核对。'
    section_status = 'located' if section_transform is not None else 'unresolved'
    projected_section_indices = section_indices if section_transform is not None else []
    section_contours = profile.contours if profile else contours_in(section_bounds)
    views = [
        _view('drawing-body', 'drawing-body', body_bounds, body_indices,
              contours_in(body_bounds), 0.86, True, '主图候选由锚点附近的矢量线群确定。'),
        _view('connection-end-A', 'connection-end', end_bounds, end_indices,
              contours_in([anchor_center[0] - radius, anchor_center[1] - radius,
                           anchor_center[0] + radius, anchor_center[1] + radius]),
              float(anchor.get('confidence', 0)), True, '端视同心圆锚点，仍需确认视图归属。', transform),
        _view('section-view', 'section', section_bounds, projected_section_indices,
              section_contours if section_transform is not None else [],
              0.68 if hatch else 0.54, True,
              section_reason, section_transform, status=section_status),
        _view('front-view', 'front-view', section_bounds, [], [], 0.12, True,
              '当前 PDF 缺少独立主视证据，不能自动确认。', status='unresolved'),
    ]
    return views


def select_pdf_view_evidence(segments, contours, views, limit=5000, profile=None):
    body = next((view for view in views if view['id'] == 'drawing-body'), None)
    selected = body['segmentIndices'] if body else list(range(len(segments)))
    contour_indices = sorted({index for view in views for index in view['contourIndices']})
    if profile:
        # Keep the unique one-to-one matches in DWG order, ahead of contextual paths.
        selected = list(dict.fromkeys([*profile.segments, *selected]))
        contour_indices = list(dict.fromkeys([*profile.contours, *contour_indices]))
    selected = selected[:limit]
    contour_indices = contour_indices[:64]
    segment_map = {old: new for new, old in enumerate(selected)}
    contour_map = {old: new for new, old in enumerate(contour_indices)}
    selected_views = []
    for view in views:
        selected_view = {key: value for key, value in view.items()
                         if key not in ('segmentIndices', 'contourIndices', 'evidenceFingerprint')}
        selected_view['segmentIndices'] = [segment_map[index] for index in view['segmentIndices']
                                           if index in segment_map]
        selected_view['contourIndices'] = [contour_map[index] for index in view['contourIndices']
                                           if index in contour_map]
        selected_view['evidenceFingerprint'] = _fingerprint(selected_view)
        selected_views.append(selected_view)
    return ([segments[index] for index in selected],
            [contours[index] for index in contour_indices], selected_views)
