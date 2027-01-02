"""Complete rings of circular outlines measured on a grayscale drawing."""

from math import atan2, ceil, cos, sin, tau

import numpy as np
from PIL import Image

from cad_source_hole_rings import hole_rings


_MIN_RADIUS = 7
_MAX_RADIUS = 80
_MAX_STROKES = 150_000
_MAX_SEEDS = 4096
_INK = 185
_Circle = tuple[float, float, float]


def _visible(x: np.ndarray, y: np.ndarray, radius: np.ndarray, shape: tuple[int, int]) -> np.ndarray:
    """Leave three pixels around each outline for radial sampling."""
    height, width = shape
    return ((x >= radius + 3) & (x < width - radius - 3)
            & (y >= radius + 3) & (y < height - radius - 3))


def _seeds(ink: np.ndarray, band: np.ndarray) -> list[_Circle] | None:
    """Opposite short strokes give a diameter even across a pitch line or bolt head."""
    width = ink.shape[1]
    padded = np.pad(ink, ((0, 0), (1, 1)))
    changes = padded[:, 1:] != padded[:, :-1]
    if np.count_nonzero(changes) > 2 * _MAX_STROKES:
        return None
    edges = np.flatnonzero(changes).reshape(-1, 2)
    rows = edges[:, 0] // (width + 1)
    left, right = (edges % (width + 1)).T
    thin = right - left <= 5
    mid = (left + right - 1) * .5

    seeds = []
    for step in range(1, 5):
        same_row = rows[step:] == rows[:-step]
        radius = (mid[step:] - mid[:-step]) * .5
        keep = same_row & thin[step:] & thin[:-step]
        keep &= (radius >= _MIN_RADIUS) & (radius <= _MAX_RADIUS)
        x = mid[:-step][keep] + radius[keep]
        y, r = rows[:-step][keep], radius[keep]
        keep = _visible(x, y, r, ink.shape)
        # Check the perpendicular diameter before spending work on the arcs.
        for i in (4, 12, 2, 6, 10, 14, 1, 3, 5, 7, 9, 11, 13, 15):
            x, y, r = x[keep], y[keep], r[keep]
            angle = i * tau / 16
            ix = np.rint(x + r * cos(angle)).astype(int)
            iy = np.rint(y + r * sin(angle)).astype(int)
            keep = band[iy, ix]
        if len(seeds) + np.count_nonzero(keep) > _MAX_SEEDS:
            return None
        seeds.extend(zip(x[keep].tolist(), y[keep].tolist(), r[keep].tolist()))
    return seeds


def _fit(gray: np.ndarray, seeds: list[_Circle]) -> list[_Circle]:
    """Measure subpixel offsets from the ink centroid on each radial spoke."""
    angles = np.arange(64) * (tau / 64)
    dx, dy = np.cos(angles), np.sin(angles)
    x, y, r = np.array(seeds).T
    for span in (2.5, 2, 1.5):
        offsets = np.arange(-span, span + .25, .5)
        distance = r[:, None, None] + offsets
        ix = np.rint(x[:, None, None] + distance * dx[:, None]).astype(int)
        iy = np.rint(y[:, None, None] + distance * dy[:, None]).astype(int)
        weights = 255 - gray[iy, ix]
        shift = (weights * offsets).sum(axis=2) / weights.sum(axis=2).clip(min=1)
        # The constant term changes the radius. The two first harmonics
        # measure horizontal and vertical displacement of the candidate.
        x += 2 * (shift * dx).mean(axis=1)
        y += 2 * (shift * dy).mean(axis=1)
        r += shift.mean(axis=1)
        keep = _visible(x, y, r, gray.shape)
        keep &= (weights.max(axis=2) > 255 - _INK).mean(axis=1) >= .6
        keep &= shift.std(axis=1) < span * .25
        x, y, r = x[keep], y[keep], r[keep]
    valid = (r >= _MIN_RADIUS) & (r <= _MAX_RADIUS)
    return list(zip(x[valid].tolist(), y[valid].tolist(), r[valid].tolist()))


def _circles(gray: np.ndarray) -> list[_Circle]:
    ink = gray < _INK
    if not ink.any() or ink.all():
        return []
    # Allow one pixel of rounding at each probe. The fit uses the original ink.
    near = ink.copy()
    near[:, 1:] |= ink[:, :-1]
    near[:, :-1] |= ink[:, 1:]
    band = near.copy()
    band[1:] |= near[:-1]
    band[:-1] |= near[1:]
    horizontal = _seeds(ink, band)
    if horizontal is None:
        return []
    vertical = _seeds(ink.T, band.T)
    if vertical is None or len(horizontal) + len(vertical) > _MAX_SEEDS:
        return []
    seeds = horizontal + [(x, y, r) for y, x, r in vertical]
    circles = []
    for i in range(0, len(seeds), 256):
        circles.extend(_fit(gray, seeds[i:i + 256]))
    return circles


def _closed(dx: np.ndarray, dy: np.ndarray, radius: float) -> bool:
    """A one-pixel diagonal can leave a gap of sqrt(2) along the circumference."""
    angles = np.sort(np.arctan2(dy, dx))
    gaps = np.diff(angles, append=angles[:1] + tau)
    return bool(len(gaps) and gaps.max() * radius < 1.85)


def _round_edge(dx: np.ndarray, dy: np.ndarray, radius: float, weights: np.ndarray) -> bool:
    """Measure the stroke center in two-pixel arcs to reject thick polygons."""
    offset = np.hypot(dx, dy) - radius
    near = abs(offset) < 3
    angles = np.arctan2(dy[near], dx[near]) % tau
    bins = (angles * round(tau * radius / 2) / tau).astype(int)
    total = np.bincount(bins, weights[near])
    shift = np.bincount(bins, weights[near] * offset[near]) / total.clip(min=1)
    return bool(shift.std() < .28)


def _outline(gray: np.ndarray, circle: _Circle, cx: float, cy: float) -> str | None:
    x, y, radius = circle
    size = int(radius + 3)
    left, top = round(x) - size, round(y) - size
    patch = gray[top:top + 2 * size + 1, left:left + 2 * size + 1]
    iy, ix = np.nonzero(patch < _INK)
    dx, dy = ix + left - x, iy + top - y
    distance = np.hypot(dx, dy)
    edge = abs(distance - radius) < 1.4
    if not _closed(dx[edge], dy[edge], radius):
        return None

    inside = distance < radius - 2.25
    pitch = np.hypot(x - cx, y - cy)
    track = np.hypot(dx[inside] + x - cx, dy[inside] + y - cy)
    if np.all(abs(track - pitch) < 2.5):
        if not _round_edge(dx, dy, radius, 255 - patch[iy, ix]):
            return None
        return 'pitch' if inside.any() else 'empty'

    # A bolt head can have a closed concentric contour crossed by a radial axis.
    # Letters, digits and solid marks must not supply seats in a partial set.
    dx, dy = dx[inside], dy[inside]
    inner = distance[inside]
    head = (inner > .45 * radius) & (inner < .76 * radius)
    radial = abs(dx * (y - cy) - dy * (x - cx)) < 1.5 * pitch
    if np.all(head | radial) and _closed(dx[head], dy[head], .6 * radius):
        return 'head'
    return None


def _extra_arc(gray: np.ndarray, circles: list[_Circle], cx: float, cy: float,
               pitch: float, radius: float) -> bool:
    """Reject a smaller regular subset when broken outlines survive between seats."""
    first = atan2(circles[0][1] - cy, circles[0][0] - cx)
    step = tau / len(circles)
    count = ceil(tau * pitch)
    angles = np.arange(count) * (tau / count)
    gap = (angles - first) % step
    free = angles[np.minimum(gap, step - gap) * pitch > 2 * radius]
    x = cx + pitch * np.cos(free)
    y = cy + pitch * np.sin(free)
    probes = np.arange(24) * (tau / 24)
    radii = radius + np.array([-1, 0, 1])[:, None]
    ix = np.rint(x[:, None, None] + radii * np.cos(probes)).astype(int)
    iy = np.rint(y[:, None, None] + radii * np.sin(probes)).astype(int)
    covered = (gray[iy, ix] < _INK).any(axis=1)
    return bool((covered.sum(axis=1) >= 14).any())


def _confirmed(gray: np.ndarray, circles: list[_Circle]) -> bool:
    cx, cy, radius = np.mean(circles, axis=0)
    pitch = np.mean([np.hypot(x - cx, y - cy) for x, y, _ in circles])
    height, width = gray.shape
    if min(cx, cy, width - 1 - cx, height - 1 - cy) < pitch + radius + 2:
        return False
    outlines = {_outline(gray, circle, cx, cy) for circle in circles}
    if len(outlines) != 1 or None in outlines or _extra_arc(gray, circles, cx, cy, pitch, radius):
        return False
    if outlines == {'empty'}:
        return True

    # Require an actual common pitch line or enclosing rim to explain interior ink.
    offsets = np.arange(radius, 2 * radius, .5) if 'head' in outlines else np.arange(-1, 1.5, .5)
    radii = (pitch + offsets)[:, None]
    angles = np.arange(128) * (tau / 128)
    ix = np.rint(cx + radii * np.cos(angles)).astype(int)
    iy = np.rint(cy + radii * np.sin(angles)).astype(int)
    visible = ((ix >= 0) & (ix < width) & (iy >= 0) & (iy < height)).all(axis=1)
    support = gray[iy[visible], ix[visible]] < _INK
    return bool((support.mean(axis=1) > .8).any())


def scan_hole_rings(image: Image.Image) -> list[list[dict[str, float]]]:
    """Return complete clockwise groups in unrotated source-image coordinates.

    Measure dark circles of radius 7–80 px on a light L-mode page up to 2048 px
    per side. Normalize pixel centers by width and height before display rotation.
    Return an empty list if a page exceeds the stroke or candidate budget.
    """
    width, height = image.size
    if image.mode != 'L' or min(image.size) < 2 * _MIN_RADIUS or max(image.size) > 2048:
        return []
    gray = np.asarray(image)
    observed = {((x + .5) / width, (y + .5) / height): (x, y, r) for x, y, r in _circles(gray)}
    circles = [(x, y, r / width) for (x, y), (_, _, r) in observed.items()]
    groups = hole_rings(circles, width / height)
    return [group for group in groups
            if _confirmed(gray, [observed[p['x'], p['y']] for p in group])]
