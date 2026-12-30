"""在图框与当前绘图区的交集内寻找气泡位置。所有坐标均为图纸像素。"""

from math import atan2, ceil, dist
from typing import Literal

from cad_external_views import EPS


def _inside(point, padding, bounds):
    x, y = point
    left, top, right, bottom = bounds
    return min(x - left, right - x, y - top, bottom - y) >= padding - EPS


def _near_box(point, padding, box):
    x, y = point
    left, top, right, bottom = box
    return dist(point, (min(right, max(left, x)), min(bottom, max(top, y)))) < padding - EPS


def _cuts_box(start, end, box):
    # 裁剪引线的参数区间。即便起点在标题栏边界，也不能穿过标题栏。
    low, high = 0.0, 1.0
    for a, b, lower, upper in zip(start, end, box[:2], box[2:]):
        lower -= 2
        upper += 2
        if abs(b - a) <= EPS:
            if a < lower or a > upper:
                return False
            continue
        enter, leave = sorted(((lower - a) / (b - a), (upper - a) / (b - a)))
        low, high = max(low, enter), min(high, leave)
        if low > high:
            return False
    return True


def frame_issue(bubble, frame, source_radius):
    if frame is None:
        return None
    bounds, reserved = frame[:2]
    start, end = bubble.start, bubble.point
    tip = max(1, min(3, source_radius / 2))
    margin = bubble.radius + 2
    if len(frame) >= 3 and frame[2] is not None:
        clip = frame[2]
        if (not clip.contains(end, margin) or not clip.contains(start, tip)
                or not clip.contains_segment(start, end, 1)):
            return 'viewport'
    if not _inside(start, tip, bounds) or not _inside(end, margin, bounds):
        return 'frame'
    if len(frame) == 4:
        # 凹槽可能只切到引线中段，气泡与落点分别在内仍需检查整条线。
        for outline in frame[3]:
            if not outline.contains(end, margin):
                return 'outsideFrame'
            if not outline.contains(start, tip) or not outline.contains_segment(start, end, 1):
                return 'leaderFrame'
    if any(_near_box(end, margin, box) or _near_box(start, tip, box)
           or _cuts_box(start, end, box) for box in reserved):
        return 'frame'
    return None


def fan_points(center, slot, size, width, top, height):
    """在原列所在侧按引线从陡到缓寻找扇形排布位置。"""
    cx, cy = center
    side = 1 if slot[0] > width / 2 else -1
    columns = [width / 2 + side * (height / 2 + size + offset)
               for offset in range(0, int(width / 2 - height / 2 - 2 * size), 52)]
    ys = [top + size + 3 + (height - 2 * size - 6) * j / 32 for j in range(33)]
    return sorted(((x, y) for x in columns for y in ys),
                  key=lambda p: -abs(p[1] - cy) / abs(p[0] - cx))


def _samples(low, high, preferred, center, step):
    count = max(1, ceil((high - low) / step))
    values = {low + (high - low) * i / count for i in range(count + 1)}
    values.update((low, high, (low + high) / 2))
    values.update(v for v in (preferred, center) if low <= v <= high)
    return sorted(values)


def frame_points(bubble, center, frame, canvas, mode: Literal['local', 'fan', 'outward']):
    bounds, reserved = frame[:2] if frame is not None else (canvas, ())
    pad = bubble.radius + 2
    left, top = (max(a, b) + pad for a, b in zip(bounds[:2], canvas[:2]))
    right, bottom = (min(a, b) - pad for a, b in zip(bounds[2:], canvas[2:]))
    if left > right or top > bottom:
        return
    x, y = bubble.point
    xs = _samples(left, right, x, center[0], pad)
    ys = _samples(top, bottom, y, center[1], pad)
    # 先沿内框及标题栏边缘排布，保留窄条空白，再检查内部空隙。
    columns = {left, right}
    rows = {top, bottom}
    for l, t, r, b in reserved:
        columns.update(v for v in (l - pad, r + pad) if left <= v <= right)
        rows.update(v for v in (t - pad, b + pad) if top <= v <= bottom)
    perimeter = {(u, v) for u in columns for v in ys}
    perimeter.update((u, v) for v in rows for u in xs)

    def priority(point):
        distance = dist(point, bubble.point)
        if mode == 'local':
            return distance, point
        dx, dy = point[0] - center[0], point[1] - center[1]
        if mode == 'outward':
            # 侧向通道被锁定引线挡住时，从孔心朝较近的上下沿扇出，避免反向穿过邻孔。
            rise = dy if center[1] < (canvas[1] + canvas[3]) / 2 else -dy
            return atan2(rise, abs(dx)), distance, point
        return dx * (x - center[0]) < 0, abs(dx) / max(EPS, abs(dy)), distance, point

    yield from sorted(perimeter, key=priority)
    if frame is None:
        # 无框时只补搜居中投影区两侧的空白，避免钻进封闭尺寸线内部。
        mid = (canvas[0] + canvas[2]) / 2
        xs = [u for u in xs if abs(u - mid) >= (canvas[3] - canvas[1]) / 2]
    interior = ((u, v) for u in xs for v in ys if u not in columns and v not in rows)
    yield from sorted(interior, key=priority)
