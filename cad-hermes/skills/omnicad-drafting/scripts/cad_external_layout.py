"""单段气泡排布。比例坐标只在这里换算，预览和导出共用碰撞结果。"""

from dataclasses import dataclass
from math import dist

from cad_external_layout_frame import fan_points, frame_issue, frame_points
from cad_external_views import EPS


WIDTH = 1560


@dataclass
class Bubble:
    point: tuple[float, float]
    start: tuple[float, float]
    radius: float
    issue: str | None = None


def position(item):
    value = item.get('position')
    if value is None:
        return None
    if (not isinstance(value, dict) or value.keys() != {'x', 'y'}
            or any(type(v) not in (int, float) or not 0 <= v <= 1 for v in value.values())):
        raise ValueError('气泡位置须为 0 至 1 的比例坐标')
    return value['x'], value['y']


def _slots(points, middle, height):
    # Shortening two crossing leaders by swapping their ends also untangles them.
    count = len(points)
    slots = []
    left = sum(x < WIDTH / 2 - EPS for x, _ in points)
    left += (sum(abs(x - WIDTH / 2) <= EPS for x, _ in points) + 1) // 2
    left = max(count - 10, min(10, left))
    for side, amount in enumerate((left, count - left)):
        step = min(160, (height - 54) / max(1, amount - 1))
        for i in range(amount):
            slots.append((WIDTH / 2 + (1 if side else -1) * (height / 2 + 85),
                          middle + (i - (amount - 1) / 2) * step))
    for _ in range(count):
        changed = False
        for i, a in enumerate(points):
            for j in range(i):
                b, u, v = points[j], slots[i], slots[j]
                if dist(a, v) + dist(b, u) + EPS < dist(a, u) + dist(b, v):
                    slots[i], slots[j] = v, u
                    changed = True
        if not changed:
            break
    return slots


def _clearance(center, radius, slot, outlines):
    """Only a chord through an unrelated hole obstructs the visible leader."""
    length = dist(center, slot)
    if length <= radius:
        return 0
    ux, uy = (slot[0] - center[0]) / length, (slot[1] - center[1]) / length
    blocked = 0
    for (x, y), r in outlines:
        dx, dy = x - center[0], y - center[1]
        along = ux * dx + uy * dy
        if not radius < along < length:
            continue
        # Leaving an enclosing rim is necessary; touching a hole tangentially is harmless.
        if (dx - radius * ux) ** 2 + (dy - radius * uy) ** 2 <= (r + EPS) ** 2:
            continue
        if abs(uy * dx - ux * dy) < r - EPS:
            blocked += 1
    return blocked


def _automatic(centers, radii, outlines, middle, height):
    slots = _slots(centers, middle, height)
    # Move each column together to preserve bubble spacing and leader order.
    for left in (True, False):
        indices = [i for i, (x, _) in enumerate(slots) if (x < WIDTH / 2) == left]
        if not indices:
            continue
        margin = height / 2 - 24 - max(abs(slots[i][1] - middle) for i in indices)
        best, fewest = slots, float('inf')
        for offset in (0, 32, -32, 64, -64, 120, -120, 180, -180):
            if abs(offset) > margin:
                continue
            candidate = slots.copy()
            for i in indices:
                x, y = slots[i]
                candidate[i] = (x, y + offset)
            hits = sum(_clearance(centers[i], radii[i], candidate[i], outlines) for i in indices)
            if hits < fewest:
                best, fewest = candidate, hits
            if not hits:
                break
        slots = best
    return slots


def _distance(point, a, b):
    dx, dy = b[0] - a[0], b[1] - a[1]
    length2 = dx * dx + dy * dy
    if length2 <= EPS ** 2:
        return dist(point, a)
    ratio = ((point[0] - a[0]) * dx + (point[1] - a[1]) * dy) / length2
    ratio = min(1, max(0, ratio))
    return dist(point, (a[0] + ratio * dx, a[1] + ratio * dy))


def _side(a, b, p):
    return (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])


def _crosses(a, b, c, d):
    return _side(a, b, c) * _side(a, b, d) < 0 and _side(c, d, a) * _side(c, d, b) < 0


def _hits_box(start, end, box):
    left, top, right, bottom = box
    # 箭头尖端也可能与圆周落点重合，只允许从盒外朝远离边界的方向出发。
    dx, dy = end[0] - start[0], end[1] - start[1]
    if ((start[0] <= left + EPS and dx < 0 or start[0] >= right - EPS and dx > 0)
            and abs(dx) * 3 >= dist(start, end)):
        return False
    if ((start[1] <= top + EPS and dy < 0 or start[1] >= bottom - EPS and dy > 0)
            and abs(dy) * 3 >= dist(start, end)):
        return False
    # 用矩形两轴和引线法向作分离轴，避免斜线外接框造成误报。
    x, y = (left + right) / 2, (top + bottom) / 2
    half_w, half_h = (right - left) / 2 + 2, (bottom - top) / 2 + 2
    return (abs(start[0] + end[0] - 2 * x) < 2 * half_w + abs(dx)
            and abs(start[1] + end[1] - 2 * y) < 2 * half_h + abs(dy)
            and abs(_side(start, end, (x, y))) < abs(dx) * half_h + abs(dy) * half_w)


def _annotation_hit(bubble, annotations):
    segments, boxes = annotations
    if not segments and not boxes:
        return False
    a, b = bubble.start, bubble.point
    x, y = b
    margin = bubble.radius + 2
    xmin, xmax = min(a[0] - 2, x - margin), max(a[0] + 2, x + margin)
    ymin, ymax = min(a[1] - 2, y - margin), max(a[1] + 2, y + margin)
    for box in boxes:
        left, top, right, bottom = box
        if right < xmin or left > xmax or bottom < ymin or top > ymax:
            continue
        nearest = min(right, max(left, x)), min(bottom, max(top, y))
        if dist(b, nearest) < margin or _hits_box(a, b, box):
            return True

    for c, d in segments:
        if (max(c[0], d[0]) < xmin or min(c[0], d[0]) > xmax
                or max(c[1], d[1]) < ymin or min(c[1], d[1]) > ymax):
            continue
        if _distance(b, c, d) < margin:
            return True
        start = a
        # 允许尺寸界线与引线共用圆周落点，仅放过端点附近的短接触。
        if min(dist(a, c), dist(a, d)) <= 4:
            length = dist(a, b)
            if length <= 6:
                continue
            start = a[0] + (x - a[0]) * 6 / length, a[1] + (y - a[1]) * 6 / length
        if (_crosses(start, b, c, d) or _distance(start, c, d) < 2
                or _distance(c, start, b) < 2 or _distance(d, start, b) < 2):
            return True
    return False


def _conflict(first, second):
    a, b = first.start, first.point
    c, d = second.start, second.point
    if dist(b, d) < first.radius + second.radius + 3 - EPS:
        return 'overlap'
    if (_distance(b, c, d) < first.radius + 2 or _distance(d, a, b) < second.radius + 2
            or _distance(a, c, d) < EPS or _distance(c, a, b) < EPS
            or _crosses(a, b, c, d)):
        return 'leader'
    return None


def _bubble(center, radius, point, size):
    dx, dy = point[0] - center[0], point[1] - center[1]
    length = dist(center, point)
    if length <= EPS:
        start = center[0] + radius, center[1]
    else:
        start = center[0] + dx * (radius / length), center[1] + dy * (radius / length)
    return Bubble(point, start, size)


def _covers_geometry(point, size, outlines, lines):
    return (any(dist(point, c) < size + r + 2 for c, r in outlines)
            or any(_distance(point, a, b) < size + 2 for a, b in lines))


def _locked(source, size, position, top, height, outlines, lines):
    x, y = position[0] * WIDTH, top + position[1] * height
    point = min(WIDTH - size, max(size, x)), min(top + height - size, max(top + size, y))
    result = _bubble(*source, point, size)
    if dist(point, (x, y)) > EPS:
        result.issue = 'bounds'
    elif _covers_geometry(point, size, outlines, lines):
        result.issue = 'overlap'
    return result


def _alternatives(slot, size, top, height, outlines, lines):
    # All candidate columns lie outside the fitted drawing, including its linework.
    columns = [slot[0], WIDTH - slot[0], 90, WIDTH - 90, 240, WIDTH - 240]
    ys = [top + size + 3 + (height - 2 * size - 6) * i / 16 for i in range(17)]
    yield from sorted(((x, y) for x in columns for y in ys), key=lambda p: dist(slot, p))
    # 即使没有尺寸线，密集孔环也可能挡住左右两侧的引线。
    for step in range(-8, 9):
        x = WIDTH / 2 + height * step / 16
        for y in (ys[0], ys[-1]):
            if not _covers_geometry((x, y), size, outlines, lines):
                yield x, y


def _fan_out(placed, locked, sources, slots, outlines, top, height, annotations):
    """密集孔排的相邻引线会挡住单项换位。由内向外依次占用陡斜方向。"""
    candidate = placed.copy()
    fixed = [placed[i] for i in locked]
    order = sorted(set(range(len(placed))) - locked, key=lambda i: abs(sources[i][0][0] - WIDTH / 2))
    for i in order:
        size = placed[i].radius
        for point in fan_points(sources[i][0], slots[i], size, WIDTH, top, height):
            option = _bubble(*sources[i], point, size)
            if any(_conflict(option, other) for other in fixed):
                continue
            if not _clearance(*sources[i], point, outlines) and not _annotation_hit(option, annotations):
                candidate[i] = option
                fixed.append(option)
                break
        else:
            return None
    return candidate


def _fit_frame(placed, locked, sources, outlines, lines, annotations, frame, canvas, unresolved):
    hits = {i for i, bubble in enumerate(placed) if frame_issue(bubble, frame, sources[i][1])}
    for i in hits & locked:
        if placed[i].issue != 'bounds':
            placed[i].issue = frame_issue(placed[i], frame, sources[i][1])
    moving = sorted((hits | unresolved) - locked)
    if not moving:
        return placed
    best = placed
    retry_order = sorted(set(range(len(placed))) - locked, key=lambda i: (abs(sources[i][0][0] - WIDTH / 2), i))
    # 先保留其他自动位置。若唯一可用的通道已占用，再让其他自动气泡让位。
    modes = ('local', 'fan', 'outward') if locked and unresolved else ('local', 'fan')
    for mode in modes:
        order = moving if mode == 'local' else retry_order
        candidate = placed.copy()
        fixed = [bubble for i, bubble in enumerate(placed) if i not in order]
        failed = False
        for i in order:
            bubble = placed[i]
            center, radius = sources[i]
            others = candidate[:i] + candidate[i + 1:] if mode == 'local' else fixed
            for point in frame_points(bubble, center, frame, canvas, mode):
                option = _bubble(center, radius, point, bubble.radius)
                if frame_issue(option, frame, radius) or any(_conflict(option, other) for other in others):
                    continue
                if _covers_geometry(point, option.radius, outlines, lines):
                    continue
                if _clearance(center, radius, point, outlines) or _annotation_hit(option, annotations):
                    continue
                candidate[i] = option
                break
            else:
                failed = True
                if mode != 'local':
                    break
                candidate[i].issue = frame_issue(bubble, frame, radius)
            fixed.append(candidate[i])
        if not failed:
            return candidate
        if mode == 'local':
            best = candidate
    return best


def layout(rows, outlines, lines, top, height, positions, annotations=((), ()), frame=None):
    sources = [outlines[handle] for handle, _ in rows]
    centers, radii = zip(*sources)
    slots = _automatic(centers, radii, outlines.values(), top + height / 2, height)
    placed = []
    locked = {i for i, (handle, _) in enumerate(rows) if positions.get(handle) is not None}
    for i, ((handle, cells), slot) in enumerate(zip(rows, slots)):
        # Retain the auto radius when dragging. A collision must never shrink a locked bubble.
        nearest = min((dist(slot, p) for p in slots if p != slot), default=height)
        room = min(nearest / 2, slot[1] - top, top + height - slot[1]) - 3
        size = min(room, max(20, len(cells[0]) * 6))
        if i in locked:
            placed.append(_locked(sources[i], size, positions[handle], top, height, outlines.values(), lines))
        else:
            placed.append(_bubble(*sources[i], slot, size))

    needs_fan = False
    unresolved = set()
    for i, current in enumerate(placed):
        if i in locked:
            continue
        others = [(j, p) for j, p in enumerate(placed) if j != i]

        def score(option, limit=None):
            conflicts = sum(len(rows) if j in locked else 1 for j, p in others if _conflict(option, p))
            if limit and conflicts > limit[0]:
                return limit
            holes = _clearance(*sources[i], option.point, outlines.values())
            if limit and (conflicts, holes, False) >= limit:
                return limit
            return conflicts, holes, _annotation_hit(option, annotations)

        best = score(current)
        if not any(best):
            continue
        for point in _alternatives(slots[i], current.radius, top, height, outlines.values(), lines):
            option = _bubble(*sources[i], point, current.radius)
            cost = score(option, best)
            if cost < best:
                best, placed[i] = cost, option
                if not any(best):
                    break
        if any(best):
            needs_fan = True
        # 仅与原图标注冲突时保留原有扇出策略，不能向封闭尺寸线内重排。
        if best[0] or best[1]:
            unresolved.add(i)

    if needs_fan:
        candidate = _fan_out(placed, locked, sources, slots, outlines.values(), top, height, annotations)
        if candidate is not None:
            placed = candidate
            unresolved.clear()
    if frame is not None or unresolved:
        placed = _fit_frame(placed, locked, sources, outlines.values(), lines, annotations, frame,
                            (0, top, WIDTH, top + height), unresolved)
    for i, first in enumerate(placed):
        if first.issue is None and _annotation_hit(first, annotations):
            first.issue = 'annotation'
        if first.issue is None and _clearance(*sources[i], first.point, outlines.values()):
            first.issue = 'leader'
        for j in range(i):
            second = placed[j]
            issue = _conflict(first, second)
            if issue:
                for bubble in (first, second):
                    if bubble.issue in (None, 'leader'):
                        bubble.issue = issue
    return placed
