"""Locate printed readings along horizontal, vertical and slightly tilted dimension lines."""

from collections.abc import Iterator

import numpy as np
from PIL import Image

from cad_source_scan_inclined import (
    BASELINE_ROW,
    AxisLines,
    inclined_bands,
    page_angle,
    row_strokes,
)

_Box = tuple[int, int, int, int]
_Tile = tuple[Image.Image, dict | None]
_MIN_SPAN = 30
_MAX_HEIGHT = 36
_MAX_REGIONS = 128
TEXT_THRESHOLD = 190


def _shafts(ink: np.ndarray) -> Iterator[_Box]:
    """Combine adjacent scanlines into one thin shaft, including its faint edges."""
    width = ink.shape[1]
    strokes = row_strokes(ink, _MIN_SPAN)
    if len(strokes) > 4096:
        return
    for start, end in strokes.tolist():
        row, left = divmod(start, width + 1)
        right = end % (width + 1)
        if row < 9 or row + 9 >= len(ink):
            continue
        band = ink[row - 4:row + 5, left:right]
        solid = band.mean(axis=1) >= .8
        top = row + 1 - int(np.argmax(~solid[4::-1]))
        bottom = row + int(np.argmax(~solid[4:]))
        if top > row or bottom <= row or bottom - top > 4:
            continue
        # Use the row reaching farthest into both arrow tips.
        strip = ink[top:bottom, max(0, left - 6):right + 6]
        if top + int(strip.sum(axis=1).argmax()) == row:
            yield left, top, right, bottom


def _reading_span(ink: np.ndarray, line: _Box) -> tuple[int, int] | None:
    """Require two transverse extension lines, with an overrun beyond the shaft."""
    left, top, right, bottom = line
    start = max(0, left - 2)
    strip = ink[:, start:right + 2]
    above = strip[top - 9:top]
    below = strip[bottom:bottom + 9]
    if len(above) < 9 or len(below) < 9:
        return None
    up, down = above.all(axis=0), below.all(axis=0)
    crossing = (up | down) & above[-2:].all(axis=0) & below[:2].all(axis=0)
    columns = np.flatnonzero(crossing)
    if len(columns) < 2 or len(columns) > 10:
        return None
    bars = np.split(columns, np.flatnonzero(np.diff(columns) > 1) + 1)
    if len(bars) != 2 or (up & down)[columns].all():
        return None
    first, last = bars
    if not ((up[first].any() and up[last].any()) or (down[first].any() and down[last].any())):
        return None
    a, b = start + int(first[-1]), start + int(last[0])
    if a - left <= 6 and right - b <= 7:
        return a + 3, b - 2
    # A short measurement can carry the reading on an outside shelf.
    if b - a <= 40 and right - left <= 160:
        if a - left > right - b and right - b <= 24:
            return left, a - 2
        if right - b > a - left and a - left <= 24:
            return b + 3, right
    return None


def _value_shape(ink: np.ndarray) -> bool:
    """Reject straight strokes, outlines and standalone field symbols before OCR."""
    height, width = ink.shape
    if not .4 * height <= width <= 7 * height or not .1 < ink.mean() < .72:
        return False
    if width > height:
        transitions = np.diff(ink, axis=1).sum(axis=1)
        if ink.all(axis=1).any() or transitions.max() < 3:
            return False
    # Short field names (D, L2, DN) start with a long vertical stem.
    stems = ink.mean(axis=0) >= .9
    if width < 2 * height and stems[:round(height * .18)].any():
        return False
    if width < height and ink[:, :width // 2].mean(axis=0).max() >= .8:
        return False
    # Lowercase ascenders in symbolic hole callouts rise above the entire bowl.
    if height < 12 or width < 2 * height:
        return True
    tail = ink[:, -round(height * .5):]
    # A printed 4 has a crossbar extending past the stem. A d ends on the stem.
    if tail[height // 2:height * 4 // 5].all(axis=1).any() and not tail[height * 4 // 5:, -1].any():
        return True
    upper = tail[:height // 4, :height // 5]
    lower = tail[height // 2:height * 3 // 4, :height // 5]
    return not (not upper.any() and lower.any() and tail.mean(axis=0).max() >= .8)


def _label(ink: np.ndarray, span: tuple[int, int], baseline: int) -> _Box | None:
    left, right = span
    center = (left + right) // 2
    left, right = max(left, center - 120), min(right, center + 120)
    if right - left < 4:
        return None
    start = max(0, baseline - _MAX_HEIGHT - 8)
    strip = ink[start:baseline, left:right]
    rows = np.flatnonzero(strip.any(axis=1))
    if not len(rows) or len(strip) - rows[-1] > 7:
        return None
    breaks = np.flatnonzero(np.diff(rows) > 3)
    first = int(rows[breaks[-1] + 1]) if len(breaks) else int(rows[0])
    end = int(rows[-1]) + 1
    height = end - first
    if not 6 <= height <= _MAX_HEIGHT:
        return None
    label = strip[first:end]
    columns = np.flatnonzero(label.any(axis=0))
    # Antialiased arrow tips can reach into the bottom row of the label.
    groups = np.split(columns, np.flatnonzero(np.diff(columns) > 1) + 1)
    columns = np.concatenate([g for g in groups if label[:-2, g].any()])
    x1, x2 = int(columns[0]), int(columns[-1]) + 1
    # A resampled arrow can join a glyph along the single row against the shaft.
    if height >= 12 and end == len(strip) and (x1 == 0 or x2 == label.shape[1]):
        body = np.flatnonzero(label[:-1].any(axis=0))
        if x1 == 0 and body[0] <= height // 3:
            x1 = int(body[0])
        if x2 == label.shape[1] and x2 - body[-1] - 1 <= height // 3:
            x2 = int(body[-1]) + 1
    if x1 == 0 or x2 == label.shape[1] or np.diff(columns).max(initial=0) > 1.3 * height:
        return None
    if abs(left + (x1 + x2) / 2 - center) > max(height, (right - left) * .12):
        return None
    occupied = np.flatnonzero(label[:, x1:x2].any(axis=1))
    end = first + int(occupied[-1]) + 1
    first += int(occupied[0])
    if end - first < 6 or not _value_shape(strip[first:end, x1:x2]):
        return None
    return left + x1, start + first, left + x2, start + end


def _region(box: _Box, shape: tuple[int, int], turns: int) -> dict:
    left, top, right, bottom = box
    height, width = shape
    for _ in range(turns):
        left, top, right, bottom = height - bottom, left, height - top, right
        height, width = width, height
    return {'left': left / width, 'right': right / width, 'top': top / height,
            'bottom': bottom / height, 'turns': turns}


def _thin_span(gray: np.ndarray, left: int, baseline: np.ndarray, band: np.ndarray) -> tuple[int, int] | None:
    """Recheck a one-pixel shaft whose resampled edges shorten the apparent overrun."""
    above, center, below = band[BASELINE_ROW - 1:BASELINE_ROW + 2].mean(axis=1)
    if center < .8 or max(above, below) >= .8:
        return None
    columns = left + np.arange(len(baseline))
    strip = gray[baseline + np.arange(-1, 2)[:, None], columns]
    # A true two-pixel shaft must still have two pixels of overrun past its edges.
    if (strip < 128).sum(axis=0).mean() >= 1.5:
        return None
    return _reading_span(band, (2, BASELINE_ROW, len(baseline) - 2, BASELINE_ROW + 1))


def _inclined_boxes(gray: np.ndarray, rules: np.ndarray, letters: np.ndarray,
                    lines: AxisLines | None) -> Iterator[tuple[_Box, bool]]:
    for left, baseline, band in inclined_bands(rules, letters, lines):
        top = BASELINE_ROW - int(band[BASELINE_ROW - 1].mean() > .2)
        bottom = BASELINE_ROW + 1 + int(band[BASELINE_ROW + 1].mean() > .2)
        span = _reading_span(band, (2, top, band.shape[1] - 2, bottom))
        recovered = span is None
        if recovered:
            span = _thin_span(gray, left, baseline, band)
        if span is None:
            continue
        box = _label(band, span, top)
        if box is None:
            continue
        x1, y1, x2, y2 = box
        height = y2 - y1
        # A long reading would intersect the shaft in an axis-aligned OCR crop.
        drift = abs(baseline[-1] - baseline[0]) * (x2 - x1) / (len(baseline) - 1)
        if x2 - x1 < 1.2 * height or drift > .16 * height:
            continue
        rows, cols = np.nonzero(band[y1:y2, x1:x2])
        original = baseline[x1 + cols] + rows + y1 - BASELINE_ROW
        start, end = int(original.min()), int(original.max()) + 1
        crop = gray[start:end, left + x1:left + x2]
        if len(crop) < 12 and crop.shape[1] >= 2.4 * height:
            # A blurred leading diameter can be read as a digit (e.g. Ø132 as 9132).
            from cad_source_photo_labels import PhotoLabels, callout_tile

            tile = PhotoLabels.scan_tile(crop, 24) or callout_tile(crop, 24)
            if not tile or not tile[1]:
                continue
        yield (left + x1, start, left + x2, end), recovered


def _inclined_regions(gray: np.ndarray, rules: np.ndarray, text: np.ndarray,
                      axes: tuple[AxisLines, AxisLines]) -> Iterator[dict]:
    # Append recovered readings last to keep existing glyphs in the same OCR slots.
    recovered = []
    for turns in range(4):
        ink = np.rot90(rules, turns)
        lines = axes[turns] if turns < 2 else None
        for box, rechecked in _inclined_boxes(np.rot90(gray, turns), ink, np.rot90(text, turns), lines):
            region = _region(box, ink.shape, turns)
            if rechecked:
                recovered.append(region)
            else:
                yield region
    yield from recovered


def _straight_regions(rules: np.ndarray, text: np.ndarray) -> Iterator[dict]:
    for turns in range(4):
        ink = np.rot90(rules, turns)
        letters = np.rot90(text, turns)
        for line in _shafts(ink):
            span = _reading_span(letters, line)
            if span is None:
                continue
            box = _label(letters, span, line[1])
            if box:
                yield _region(box, ink.shape, turns)


def _overlaps(region: dict, regions: list[dict]) -> bool:
    return any(r['left'] < region['right'] and r['right'] > region['left']
               and r['top'] < region['bottom'] and r['bottom'] > region['top'] for r in regions)


def _wide_tile(image: Image.Image, corners: list[tuple[float, float]], turns: int,
               width: int, height: int) -> _Tile | None:
    from cad_source_photo_labels import callout_tile

    # Sample at half-pixel steps, with one row of margin away from the shaft.
    quad = np.roll(np.asarray(corners), turns, axis=0)
    quad[[0, 3]] += (quad[0] - quad[1]) / height
    crop = image.transform((width * 2, (height + 1) * 2), Image.Transform.QUAD,
                           tuple(quad.ravel()), Image.Resampling.BICUBIC, fillcolor=255)
    pixels = np.asarray(crop)
    cols = np.flatnonzero((pixels < TEXT_THRESHOLD).any(axis=0))
    if not len(cols):
        return None
    return callout_tile(pixels[:, cols[0]:cols[-1] + 1], 24)


def _deskewed(image: Image.Image, angle: float, regions: list[dict]) -> Iterator[tuple[dict, _Tile]]:
    from cad_source_photo_labels import PhotoLabels

    # Preserve the native pixel scale. A second thumbnail can erase a short overrun.
    level = image.rotate(angle, Image.Resampling.BICUBIC, expand=True, fillcolor=255)
    mapper = PhotoLabels(image, image, level, angle)
    gray = np.asarray(level)
    for item in _straight_regions(gray < 212, gray < TEXT_THRESHOLD):
        turns = item['turns']
        box = tuple(round(item[key] * size) for key, size in zip(
            ('left', 'top', 'right', 'bottom'), level.size * 2, strict=True))
        x1, y1, x2, y2 = box
        width, height = x2 - x1, y2 - y1
        if turns % 2:
            width, height = height, width
        if height >= 12:
            continue
        corners = [mapper._point(x, y) for x, y in ((x1, y1), (x1, y2), (x2, y2), (x2, y1))]
        xs, ys = zip(*corners)
        if min(xs) < 0 or min(ys) < 0 or max(xs) > image.width or max(ys) > image.height:
            continue
        region = {'left': min(xs) / image.width, 'right': max(xs) / image.width,
                  'top': min(ys) / image.height, 'bottom': max(ys) / image.height, 'turns': turns}
        if _overlaps(region, regions):
            continue
        tile = mapper.tile(box, turns, 24)
        if width >= 2.4 * height and not tile[1]:
            # Keep the same diameter safeguard as the direct inclined crop.
            tile = _wide_tile(image, corners, turns, width, height)
            if not tile or not tile[1]:
                continue
        yield region, tile


def scan_label_regions(image: Image.Image, *, deskew: bool) -> Iterator[tuple[dict, _Tile | None]]:
    """Pair original-page bounds with a projected tile only for newly resolved small labels."""
    if image.mode != 'L' or max(image.size) > 2048 or min(image.size) < 20:
        return
    gray = np.asarray(image)
    rules, text = gray < 212, gray < TEXT_THRESHOLD
    regions = []
    for region in _straight_regions(rules, text):
        regions.append(region)
        yield region, None
        if len(regions) == _MAX_REGIONS:
            return
    # Keep the original axis-aligned readings first, even on a mixed page.
    axes: tuple[AxisLines, AxisLines] = ([], [])
    for region in _inclined_regions(gray, rules, text, axes):
        if _overlaps(region, regions):
            continue
        regions.append(region)
        yield region, None
        if len(regions) == _MAX_REGIONS:
            return
    # Symbol-only sheets can have strongly tilted shafts but no measured readings.
    if not deskew or len({r['turns'] % 2 for r in regions}) < 2:
        return
    if angle := page_angle(axes):
        for region, tile in _deskewed(image, angle, regions):
            regions.append(region)
            yield region, tile
            if len(regions) == _MAX_REGIONS:
                return


def scan_linear_regions(image: Image.Image) -> list[dict]:
    """Return normalized text bounds and quarter turns on the original L-mode page."""
    return [region for region, _ in scan_label_regions(image, deskew=True)]
