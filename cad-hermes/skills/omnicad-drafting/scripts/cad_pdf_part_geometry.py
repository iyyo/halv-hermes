"""Trace printed callouts and hatch islands without assigning a part to a contour."""

from collections import Counter, defaultdict
from itertools import pairwise
from math import dist, isfinite

from pypdf import PageObject

from cad_valve_connection_pdf import _segment_row
from cad_valve_connection_pdf_contours import reconstruct_hatch_contours


def _arrows(paths: list) -> list:
    arrows = []
    for points in paths:
        if len(points) != 4 or points[0] != points[-1]:
            continue
        # The short side of a triangular arrowhead is at the end of its shaft.
        index = min(range(3), key=lambda i: dist(points[i], points[i + 1]))
        left, right = points[index:index + 2]
        tip = points[(index + 2) % 3]
        base = [(a + b) / 2 for a, b in zip(left, right)]
        length = dist(base, tip)
        if 0 < dist(left, right) < length:
            arrows.append((base, tip, length))
    return arrows


def _arrow_tips(bend: tuple, end: tuple, arrows: list) -> set[tuple]:
    length = dist(bend, end)
    tips = set()
    for base, tip, size in arrows:
        if size * 3 > length or dist(end, base) > size * 0.2:
            continue
        along = sum((b - a) * (d - c) for a, b, c, d in zip(bend, end, base, tip))
        if along >= length * size * 0.94:
            tips.add(tuple(tip))
    return tips


def _straight_shaft(points: list) -> bool:
    """Allow small calibration shifts, but require every step to follow the shaft."""
    start, end = points[0], points[-1]
    length = dist(start, end)
    if not length:
        return False
    dx, dy = end[0] - start[0], end[1] - start[1]
    for left, right in zip(points, points[1:]):
        step = dist(left, right)
        projection = dx * (right[0] - left[0]) + dy * (right[1] - left[1])
        if not step or projection < 0.94 * length * step:
            return False
    return True


def _leader_runs(paths: list, along: int) -> dict:
    """Index each shelf's shaft ends, retaining only unambiguous vertex sequences."""
    connections = defaultdict(set)
    shelves = set()
    shafts = defaultdict(set)
    runs = defaultdict(dict)

    def add_run(text_end: tuple, shaft: tuple) -> None:
        ends = runs[text_end, shaft[0]]
        end = shaft[-1]
        # Conflicting strokes still identify the same endpoint for arrow matching.
        if ends.setdefault(end, shaft) != shaft:
            ends[end] = None

    for path in paths:
        if len(path) in (2, 3):
            for start, end in zip(path, path[1:]):
                left, right = tuple(start), tuple(end)
                connections[left].add(right)
                connections[right].add(left)
                if abs(start[along] - end[along]) <= 0.1 and left != right:
                    shelves.add((left, right))
                    shelves.add((right, left))
        if len(path) < 3 or path[0] == path[-1]:
            continue
        # A separate shelf can meet either end of a single continuous shaft.
        if _straight_shaft(path):
            shaft = tuple(map(tuple, path))
            shafts[shaft[0]].add(shaft)
            shafts[shaft[-1]].add(shaft[::-1])
        if len(path) > 3:
            for points in (path, path[::-1]):
                text_end, bend = points[:2]
                if abs(text_end[along] - bend[along]) <= 0.1 and _straight_shaft(points[1:]):
                    add_run(tuple(text_end), tuple(map(tuple, points[1:])))
    for text_end, bend in shelves:
        for end in connections[bend]:
            add_run(text_end, (bend, end))
        # Do not trace back through the same shelf when a three-point path is nearly straight.
        for shaft in shafts[bend]:
            if shaft[1] != text_end:
                add_run(text_end, shaft)
    return runs


def _path_fields(text_end: tuple, vertices: tuple | None, target: tuple) -> dict[str, list[list[float]]]:
    """Copy the verified bend and following vertices through the actual tip or join."""
    if not vertices or len(vertices) + 2 > 128:
        return {}
    points = (text_end, *vertices, target)
    if len(set(points)) != len(points) or any(len(p) != 2 or not all(map(isfinite, p)) for p in points):
        return {}
    return {'pathPoints': [[float(x), float(y)] for x, y in points]}


def _shelf_neighbors(paths: list, shelves: dict) -> dict:
    """Keep actual incident segments, including branches on longer polylines."""
    neighbors = {point: set() for shelf in shelves for point in shelf}
    for path in paths:
        for start, end in pairwise(map(tuple, path)):
            if start == end:
                continue
            if start in neighbors:
                neighbors[start].add(end)
            if end in neighbors:
                neighbors[end].add(start)
    return neighbors


def _shared_leaders(labels: dict, shelves: dict, neighbors: dict, leaders: list,
                    shaft_bends: set, marked: set, across: int) -> list[dict]:
    """Require two labelled shelves joined directly at a single verified leader bend."""
    links = defaultdict(list)
    for (text_end, bend), offsets in shelves.items():
        for join in neighbors[bend]:
            if join in shaft_bends and abs(bend[across] - join[across]) < 0.1:
                for offset in offsets:
                    links[offset].append((text_end, bend, join))
    # Count only labels on a shaft or a physical connector. Long table rules can also
    # pass near the same printed number without being part of a callout.
    counts = Counter(labels[i]['text'] for i in marked.union(links))
    anchors = defaultdict(list)
    for leader in leaders:
        anchors[tuple(leader['bend'])].append(leader)

    shared = []
    for offset, matches in links.items():
        if offset in marked or len(matches) != 1:
            continue
        text_end, bend, join = matches[0]
        if len(shelves[text_end, bend]) != 1 or len(anchors[join]) != 1:
            continue
        token = labels[offset]
        owner = anchors[join][0]
        if counts[token['text']] != 1 or counts[owner['serial']] != 1:
            continue
        owner_end = tuple(owner['textEnd'])
        if len(shelves[owner_end, join]) != 1 or len(neighbors[join]) != 3:
            continue
        # Only the connector, shelf and shaft may meet at the primary bend.
        if (neighbors[text_end] != {bend} or neighbors[bend] != {text_end, join}
                or neighbors[owner_end] != {join}):
            continue
        width = text_end[across] - bend[across]
        owner_width = owner_end[across] - join[across]
        if width * owner_width <= 0 or dist(bend, join) >= 2 * min(abs(width), abs(owner_width)):
            continue
        branch = {'serial': token['text'], 'token': token, 'textEnd': list(text_end),
                  'bend': list(bend), 'joinPoint': list(join), 'sharedWithSerial': owner['serial']}
        if 'pathPoints' in owner:
            branch.update(_path_fields(text_end, (bend,), join))
        shared.append(branch)
    # A broken arrow still reserves the connected label from dimension extraction.
    marked.update(links)
    return sorted(shared, key=lambda item: int(item['serial']))


def trace_part_leaders(labels: dict[int, dict], paths: list, column: str) -> tuple[list[dict], list[dict], set[int]]:
    """Return arrows, shared joins and reserved offsets. Optional pathPoints use source coordinates."""
    if not labels or len(labels) > 2000:
        return [], [], set(labels)
    across = 0 if column == 'x' else 1
    along = 1 - across
    row = 'y' if column == 'x' else 'x'
    runs = _leader_runs(paths, along)
    arrows = _arrows(paths)
    candidates = []
    owners = defaultdict(set)
    marked = set()
    shaft_bends = set()
    shelves = defaultdict(set)
    for offset, token in sorted(labels.items(), key=lambda item: int(item[1]['text'])):
        matches = []
        for (text_end, bend), ends in runs.items():
            left, right = (text_end, bend) if text_end[across] <= bend[across] else (bend, text_end)
            width = right[across] - left[across]
            if width <= 0 or abs(token[row] - left[along]) > width * 0.35:
                continue
            if not left[across] - width * 0.35 <= token[column] <= right[across] + width * 0.35:
                continue
            shelves[text_end, bend].add(offset)
            for end, shaft in ends.items():
                if dist(end, bend) < 2 * width:
                    continue
                # A broken or reversed arrow still leaves a possible callout, never a dimension.
                marked.add(offset)
                shaft_bends.add(bend)
                for tip in _arrow_tips(bend, end, arrows):
                    owners[tip].add(offset)
                    matches.append({'serial': token['text'], 'token': token, 'textEnd': list(text_end),
                                    'bend': list(bend), 'arrowEnd': list(tip), **_path_fields(text_end, shaft, tip)})
        if len(matches) == 1:
            candidates.append(matches[0])
    leaders = [item for item in candidates if len(owners[tuple(item['arrowEnd'])]) == 1]
    neighbors = _shelf_neighbors(paths, shelves)
    shared = _shared_leaders(labels, shelves, neighbors, leaders, shaft_bends, marked, across)
    return leaders, shared, marked


def part_leaders(labels: dict[int, dict], paths: list, column: str) -> tuple[list[dict], set[int]]:
    """Preserve the independent-arrow interface for callers that only need direct leaders."""
    leaders, _, marked = trace_part_leaders(labels, paths, column)
    return leaders, marked


def part_contours(page: PageObject, lines: list) -> list[dict]:
    """Collect only regular hatch islands in PDF coordinates, independent of DWG alignment."""
    box = page.cropbox
    bounds = [float(box.left), float(box.bottom), float(box.right), float(box.top)]
    diagonals = {}
    for start, end in lines:
        if (end[0] - start[0]) * (end[1] - start[1]) >= 0:
            continue
        if not all(bounds[0] <= x <= bounds[2] and bounds[1] <= y <= bounds[3] for x, y in (start, end)):
            continue
        segment = _segment_row(start, end)
        if segment['length'] >= 2 and abs(segment['directionDegrees'] - 135) <= 3:
            diagonals[tuple(sorted((tuple(start), tuple(end))))] = segment
    if len(diagonals) > 2000:
        return []
    segments = list(diagonals.values())
    return reconstruct_hatch_contours(segments, range(len(segments)), bounds)
