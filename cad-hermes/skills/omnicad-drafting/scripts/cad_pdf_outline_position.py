"""Associate a printed position frame with its labelled and arrowed hole group."""

from collections import defaultdict
import re

from pypdf import PageObject

from cad_source_pdf_holes import _circles
from cad_source_position_group import match_group
from cad_valve_table import point_origin_ratio


_NOTE = re.compile(r'(G[1-9][0-9]{0,2})\s+([1-9][0-9]?)\s*孔')


def _note(frame: dict, labels: list[dict]) -> tuple[str, int] | None:
    left, bottom, right, top = frame['box']
    height = top - bottom
    matches = []
    for label in labels:
        match = _NOTE.fullmatch(label['text'].strip())
        if not match or label['angle'] % 360:
            continue
        x, y, end, upper = label['box']
        if (abs(x - left) <= .25 * height and end <= right + .25 * height
                and 0 <= y - top <= .5 * height and .25 * height <= upper - y <= height):
            matches.append((match[1], int(match[2])))
    return matches[0] if len(matches) == 1 else None


def _connections(lines) -> dict[complex, set[complex]]:
    # A crossing without a shared endpoint does not connect two strokes.
    neighbors = defaultdict(set)
    for start, end in lines:
        a, b = complex(*start), complex(*end)
        neighbors[a].add(b)
        neighbors[b].add(a)
    return neighbors


def _tip(frame: dict, neighbors: dict, arrows: list) -> complex | None:
    left, bottom, right, top = frame['box']
    mid = (bottom + top) / 2
    tolerance = (top - bottom) * .01
    shelves = []
    for point, ends in neighbors.items():
        if abs(point.imag - mid) > tolerance:
            continue
        for end in ends:
            if abs(end.imag - mid) > tolerance:
                continue
            if (abs(point.real - left) <= tolerance and end.real < left - tolerance
                    or abs(point.real - right) <= tolerance and end.real > right + tolerance):
                shelves.append((point, end))
    if len(shelves) != 1:
        return None
    anchor, bend = shelves[0]
    arms = neighbors[bend] - {anchor}
    if len(arms) != 1:
        return None
    end, = arms
    shaft = end - bend
    if abs(shaft) <= tolerance:
        return None

    # CAD leaders can terminate at the point itself or at the triangle base.
    tips = set()
    for base, tip, size in arrows:
        point, back = complex(*tip), complex(*base)
        if min(abs(end - point), abs(end - back)) > tolerance or not 0 < size < abs(shaft):
            continue
        direction = (point - back) / shaft
        if direction.real > 0 and abs(direction.imag) <= .05 * direction.real:
            tips.add(point)
    return tips.pop() if len(tips) == 1 else None


def position_groups(page: PageObject, labels: list[dict], frames: list[dict], geometry: tuple) -> list[dict]:
    """Return controlled holes and tolerance-value centers in rotated crop fractions."""
    _, _, lines, _, arrows = geometry
    if not arrows or len(arrows) > 2048 or len(labels) > 2048 or len(frames) > 128:
        return []
    width, height = float(page.cropbox.width), float(page.cropbox.height)
    if width <= 0 or height <= 0:
        return []
    if page.rotation % 180:
        width, height = height, width

    result = []
    neighbors = circles = None
    for frame in frames:
        if not frame['text'].startswith('位置度 '):
            continue
        note = _note(frame, labels)
        if not note:
            continue
        if neighbors is None:
            neighbors = _connections(lines)
        tip = _tip(frame, neighbors, arrows)
        if tip is None:
            continue
        target = point_origin_ratio(page, tip.real, tip.imag)
        left, bottom, right, top = frame['origin']
        origin = point_origin_ratio(page, (left + right) / 2, (bottom + top) / 2)
        if not target or not origin:
            continue
        group, count = note
        if circles is None:
            circles = _circles(page, width)
        holes = match_group(circles, tuple(target), count, width / height)
        if holes:
            result.append(dict(x=origin[0], y=origin[1], text=frame['text'], group=group, holes=holes))
    return result
