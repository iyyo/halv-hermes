"""Reconstruct reviewable section contours from regular PDF hatch strokes."""

from collections import defaultdict
from math import atan2, sqrt


def _bounds(points):
    return [round(min(point[0] for point in points), 9),
            round(min(point[1] for point in points), 9),
            round(max(point[0] for point in points), 9),
            round(max(point[1] for point in points), 9)]


def _area(points):
    return abs(sum(left[0] * right[1] - right[0] * left[1]
                   for left, right in zip(points, [*points[1:], points[0]])) / 2)


def _hatch_rows(segments, segment_indices, bounds):
    rows = []
    for index in segment_indices:
        segment = segments[index]
        midpoint = ((segment['start'][0] + segment['end'][0]) / 2,
                    (segment['start'][1] + segment['end'][1]) / 2)
        if not (bounds[0] <= midpoint[0] <= bounds[2] and
                bounds[1] <= midpoint[1] <= bounds[3]):
            continue
        if segment['length'] < 2 or abs(segment['directionDegrees'] - 135) > 3:
            continue
        start, end = segment['start'], segment['end']
        scale = sqrt(2)
        normal = (start[0] + start[1] + end[0] + end[1]) / (2 * scale)
        tangent = ((start[0] - start[1]) / scale,
                   (end[0] - end[1]) / scale)
        rows.append((normal, min(tangent), max(tangent), segment))
    regular = []
    for row in rows:
        normal, start, end, _ = row
        neighbours = 0
        for other in rows:
            distance = abs(other[0] - normal)
            overlap = max(0, min(end, other[2]) - max(start, other[1]))
            if 3 <= distance <= 5 and overlap >= min(end - start, other[2] - other[1]) * 0.15:
                neighbours += 1
        if neighbours >= 2:
            regular.append(row)
    return regular


def _mark_hatch(rows, bounds, step):
    x0, y0 = bounds[0] - 2 * step, bounds[1] - 2 * step
    width, height = bounds[2] - x0, bounds[3] - y0
    nx, ny = int(width / step) + 1, int(height / step) + 1
    occupied = set()

    def mark(point):
        x = round((point[0] - x0) / step)
        y = round((point[1] - y0) / step)
        if 0 <= x < nx and 0 <= y < ny:
            occupied.add((x, y))

    for _, _, _, segment in rows:
        start, end = segment['start'], segment['end']
        count = max(1, int(segment['length'] / (step * 0.5)))
        for index in range(count + 1):
            ratio = index / count
            mark((start[0] + (end[0] - start[0]) * ratio,
                  start[1] + (end[1] - start[1]) * ratio))
    for _ in range(2):
        occupied |= {(x + dx, y + dy) for x, y in occupied
                     for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1))
                     if 0 <= x + dx < nx and 0 <= y + dy < ny}
    return occupied, x0, y0


def _components(occupied):
    remaining = set(occupied)
    result = []
    while remaining:
        first = remaining.pop()
        queue = [first]
        component = [first]
        while queue:
            x, y = queue.pop()
            for neighbour in ((x + 1, y), (x - 1, y), (x, y + 1), (x, y - 1)):
                if neighbour in remaining:
                    remaining.remove(neighbour)
                    queue.append(neighbour)
                    component.append(neighbour)
        result.append(component)
    return result


def _boundary_loop(component):
    cells = set(component)
    edges = []
    for x, y in cells:
        if (x, y - 1) not in cells:
            edges.append(((x, y), (x + 1, y)))
        if (x + 1, y) not in cells:
            edges.append(((x + 1, y), (x + 1, y + 1)))
        if (x, y + 1) not in cells:
            edges.append(((x + 1, y + 1), (x, y + 1)))
        if (x - 1, y) not in cells:
            edges.append(((x, y + 1), (x, y)))
    outgoing = defaultdict(list)
    for index, (start, _) in enumerate(edges):
        outgoing[start].append(index)
    unused = set(range(len(edges)))
    loops = []
    while unused:
        current = unused.pop()
        start = edges[current][0]
        loop = [start]
        while True:
            edge_start, edge_end = edges[current]
            loop.append(edge_end)
            if edge_end == start:
                break
            candidates = [index for index in outgoing[edge_end] if index in unused]
            if not candidates:
                break
            incoming_x = edge_end[0] - edge_start[0]
            incoming_y = edge_end[1] - edge_start[1]

            def turn(index):
                next_start, next_end = edges[index]
                next_x = next_end[0] - next_start[0]
                next_y = next_end[1] - next_start[1]
                return atan2(incoming_x * next_y - incoming_y * next_x,
                             incoming_x * next_x + incoming_y * next_y)

            current = min(candidates, key=turn)
            unused.remove(current)
        if len(loop) >= 4 and loop[-1] == start:
            loops.append(loop)
    return max(loops, key=_area) if loops else []


def _simplify(points):
    simplified = []
    for point in points:
        if len(simplified) >= 2:
            previous, current = simplified[-2], simplified[-1]
            if ((previous[0] == current[0] == point[0]) or
                    (previous[1] == current[1] == point[1])):
                simplified[-1] = point
                continue
        simplified.append(point)
    if simplified[-1] != simplified[0]:
        simplified.append(simplified[0])
    return simplified


def reconstruct_hatch_contours(segments, segment_indices, bounds):
    """Return approximate closed contours for regular hatch-filled material islands."""
    rows = _hatch_rows(segments, segment_indices, bounds)
    if len(rows) < 3:
        return []
    step = max(0.75, min(1.25, (bounds[2] - bounds[0]) / 180))
    occupied, x0, y0 = _mark_hatch(rows, bounds, step)
    contours = []
    for component in _components(occupied):
        if len(component) < 40:
            continue
        raw_loop = _boundary_loop(component)
        if len(raw_loop) < 4:
            continue
        grid_loop = _simplify(raw_loop)
        points = [[round(x0 + point[0] * step, 9),
                   round(y0 + point[1] * step, 9)] for point in grid_loop]
        area = _area(points[:-1])
        if area < 20:
            continue
        if len(points) > 257:
            stride = max(2, int(len(points) / 256) + 1)
            points = points[::stride]
            if points[-1] != points[0]:
                points.append(points[0])
        contours.append({'points': points, 'bounds': _bounds(points),
                         'area': round(_area(points[:-1]), 9), 'closed': True})
    return sorted(contours, key=lambda item: item['area'], reverse=True)[:64]
