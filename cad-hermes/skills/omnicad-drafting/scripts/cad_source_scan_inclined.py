"""Fit shallow raster dimension lines and estimate the common page tilt."""

from collections.abc import Iterator

import numpy as np

_MAX_SLOPE = .046  # About 2.6 degrees.
BASELINE_ROW = 46
AxisLines = list[tuple[float, float]]


def row_strokes(ink: np.ndarray, minimum: int) -> np.ndarray:
    """Return pairs of run offsets in rows padded by one column on the right."""
    changes = np.diff(np.pad(ink, ((0, 0), (1, 1))), axis=1)
    if np.count_nonzero(changes) > 300_000:
        return np.empty((0, 2), dtype=np.intp)
    edges = np.flatnonzero(changes).reshape(-1, 2)
    return edges[edges[:, 1] - edges[:, 0] >= minimum]


def _ends(ink: np.ndarray, offsets: np.ndarray) -> np.ndarray:
    """Find a crossing at the end of a run and the long side of its extension."""
    height, width = ink.shape
    y, x = np.divmod(offsets, width + 1)
    valid = (y >= 10) & (y < height - 10) & (x > 3) & (x < width - 4)
    y, x = y[valid], x[valid]
    rows = y[:, None]
    cols = x[:, None] + np.arange(-2, 3)
    up = ink[rows - 1, cols] & ink[rows - 2, cols]
    down = ink[rows + 1, cols] & ink[rows + 2, cols]
    cross = up & down & ink[rows, cols]
    for distance in range(3, 10):
        up &= ink[rows - distance, cols]
        down &= ink[rows + distance, cols]
    # A tilted grid line can change columns as it crosses the rule.
    through = np.ones(len(x), dtype=bool)
    for distance in (6, 8, 10):
        through &= ink[rows - distance, cols].any(axis=1) & ink[rows + distance, cols].any(axis=1)
    above = (up & cross).any(axis=1)
    below = (down & cross).any(axis=1)
    keep = (above ^ below) & ~through
    return np.column_stack((x, y, above))[keep]


def _pairs(ink: np.ndarray) -> Iterator[tuple[int, int, int, int]]:
    strokes = row_strokes(ink, 12)
    if not 1 <= len(strokes) <= 8192:
        return
    left = _ends(ink, strokes[:, 0])
    right = _ends(ink, strokes[:, 1] - 1)
    if max(len(left), len(right)) > 768:
        return
    dx = right[:, 0] - left[:, 0, None]
    dy = abs(right[:, 1] - left[:, 1, None])
    same_side = right[:, 2] == left[:, 2, None]
    first, last = np.nonzero(same_side & (dx >= 46) & (dy >= 2) & (dy <= _MAX_SLOPE * dx + 2))
    if not 1 <= len(first) <= 4096:
        return
    # Probe the interior before tracing every pixel of a possible shaft.
    start, end = left[first, :2], right[last, :2]
    probes = np.linspace(start, end, 19)[1:-1]
    cols, rows = np.rint(probes).astype(np.intp).T
    solid = ink[rows, cols] | ink[rows - 1, cols] | ink[rows + 1, cols]
    nearby = ink[rows - 3, cols] | ink[rows + 3, cols]
    hits = np.flatnonzero(solid.all(axis=1) & (nearby.sum(axis=1) < 7))
    if len(hits) <= 256:
        for index in hits:
            yield (*start[index].tolist(), *end[index].tolist())


def _baseline(ink: np.ndarray, left: int, y1: int, right: int, y2: int,
              lines: AxisLines | None = None) -> np.ndarray | None:
    """Refine the slope using thin strokes away from arrowheads and crossings."""
    cols = np.arange(left, right + 1)
    rows = np.rint(np.linspace(y1, y2, len(cols))).astype(np.intp)
    strip = ink[rows + np.arange(-2, 3)[:, None], cols]
    if not strip[1:4].any(axis=0).all():
        return None
    thin = ~strip[0] & ~strip[-1]
    if thin.mean() < .65:
        return None
    centers = rows + (strip[3].astype(float) - strip[1]) / strip.sum(axis=0)
    x, y = cols[thin], centers[thin]
    delta = x - x.mean()
    slope = (delta @ (y - y.mean())) / (delta @ delta)
    if not .007 < abs(slope) <= _MAX_SLOPE:
        return None
    # Keep two extra columns for the same extension check as horizontal lines.
    line = (np.arange(left - 2, right + 3) - x.mean()) * slope + y.mean()
    baseline = np.rint(line).astype(np.intp)
    if not ink[baseline[2:-2], cols].all():
        return None
    if lines is not None and right - left >= 96:
        lines.append((float(y.mean() - x.mean() * slope), float(slope)))
    return baseline


def page_angle(axes: tuple[AxisLines, AxisLines]) -> float:
    """Require distinct long shafts on both axes with a common slope."""
    slopes = []
    for lines in axes:
        if len(lines) < 2:
            return 0.
        offsets, values = np.asarray(lines).T
        # Several pairs of antialiased endpoints can describe the same shaft.
        if np.ptp(offsets) < 12 or np.ptp(values) > .004:
            return 0.
        slopes.append(np.median(values))
    if abs(slopes[0] - slopes[1]) > .002:
        return 0.
    return float(np.degrees(np.arctan(np.mean(slopes))))


def inclined_bands(ink: np.ndarray, letters: np.ndarray,
                   lines: AxisLines | None = None) -> Iterator[tuple[int, np.ndarray, np.ndarray]]:
    """Shift each column to a common baseline, retaining its original row offset."""
    for left, y1, right, y2 in _pairs(ink):
        baseline = _baseline(ink, left, y1, right, y2, lines)
        if baseline is None:
            continue
        cols = np.arange(left - 2, right + 3)
        rows = baseline + np.arange(-BASELINE_ROW, 12)[:, None]
        band = letters[np.clip(rows, 0, len(letters) - 1), cols]
        band[(rows < 0) | (rows >= len(letters))] = False
        yield left - 2, baseline, band
