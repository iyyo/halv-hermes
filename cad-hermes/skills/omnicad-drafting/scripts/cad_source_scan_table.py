"""Prepare a single two-row valve table for offline recognition without ruling lines."""

from base64 import b64encode
from io import BytesIO

import numpy as np
from PIL import Image


_DARKEN = [round(255 * (level / 255) ** 2) for level in range(256)]


def _rules(ink: np.ndarray) -> list[tuple[int, int, int]]:
    """Find the continuous horizontal strokes of a closed grid."""
    width = ink.shape[1]
    changes = np.diff(np.pad(ink, ((0, 0), (1, 1))), axis=1)
    if np.count_nonzero(changes) > 300_000:
        return []
    edges = np.flatnonzero(changes).reshape(-1, 2)
    segments = edges[edges[:, 1] - edges[:, 0] >= max(160, width // 8)]
    if len(segments) > 1000:
        return []
    rules = []
    for start, end in segments.tolist():
        y, left = divmod(start, width + 1)
        right = end % (width + 1)
        if rules:
            row, first, last = rules[-1]
            if y - row <= 3 and abs(left - first) < 4 and abs(right - last) < 4:
                rules[-1] = ((row + y + 1) // 2, min(left, first), max(right, last))
                continue
        rules.append((y, left, right))
    return rules


def _grids(gray: np.ndarray):
    ink = gray < 165
    rules = _rules(ink)
    for i, (top, left, right) in enumerate(rules):
        following = [y for y, x1, x2 in rules[i + 1:]
                     if 0 < y - top < 240 and abs(x1 - left) < 5 and abs(x2 - right) < 5]
        if len(following) < 2:
            continue
        middle, bottom = following[:2]
        height = middle - top
        if height < 18 or abs(bottom - middle - height) > height * .35:
            continue
        start = max(0, left - 3)
        strip = ink[top:bottom + 1, start:right + 3]
        indices = np.flatnonzero(strip.mean(axis=0) >= .92) + start
        if not len(indices):
            continue
        bars = np.split(indices, np.flatnonzero(np.diff(indices) > 1) + 1)
        if len(bars) not in (9, 10) or max(map(len, bars)) > 5:
            continue
        if abs(bars[0][0] - left) > 4 or abs(bars[-1][-1] - right) > 4:
            continue
        if any(b[0] - a[-1] < height * .6 for a, b in zip(bars, bars[1:])):
            continue
        yield [(int(a[-1]) + 2, top + 3, int(b[0]) - 1, middle, bottom - 2)
               for a, b in zip(bars, bars[1:])]


def _label(gray: np.ndarray, left: int, top: int, right: int, bottom: int):
    rows, columns = np.nonzero(gray[top:bottom, left:right] < 180)
    if not len(rows):
        return None
    x1, y1 = left + int(min(columns)), top + int(min(rows))
    x2, y2 = left + int(max(columns)) + 1, top + int(max(rows)) + 1
    if y2 - y1 < 7 or x2 - x1 < 2 or x2 - x1 > 6 * (y2 - y1):
        return None
    return x1, y1, x2, y2


def scan_table(image: Image.Image) -> dict | None:
    """Separate the header from its value while retaining the original value bounds."""
    if image.mode != 'L' or max(image.size) > 2048:
        return None
    data = np.asarray(image)
    tables = [(gray, grid, sideways) for gray, sideways in ((data, False), (np.rot90(data), True))
              for grid in _grids(gray)]
    if len(tables) != 1:
        return None
    gray, grid, sideways = tables[0]
    height, width = gray.shape
    cells = []
    canvas = Image.new('L', (2048, 150), 255)
    offsets = [30, 30]
    for left, top, right, middle, bottom in grid:
        header = _label(gray, left, top, right, middle - 2)
        value = _label(gray, left, middle + 3, right, bottom)
        if not header or not value:
            return None
        # Keep the two lines intact: the local OCR engine drops isolated single letters.
        spans = []
        for row, box in enumerate((header, value)):
            x1, y1, x2, y2 = box
            tile = Image.fromarray(gray[y1:y2, x1:x2])
            size = (round(28 * 1.04 * tile.width / tile.height), 28)
            start = offsets[row]
            end = start + size[0]
            if end > canvas.width - 10:
                return None
            # Preserve the thin diagonal in Ø and the lower stroke of 2 after upscaling.
            canvas.paste(tile.resize(size, Image.Resampling.LANCZOS).point(_DARKEN), (start, 25 + row * 73))
            spans.append([start / canvas.width, end / canvas.width])
            offsets[row] = end + (36 if row else 18)
        x1, y1, x2, y2 = value
        bounds = {'left': x1 / width, 'top': y1 / height, 'right': x2 / width, 'bottom': y2 / height}
        cells.append({'header': spans[0], 'value': spans[1], 'bounds': bounds})
    output = BytesIO()
    canvas.save(output, format='PNG')
    return {'data': b64encode(output.getvalue()).decode('ascii'), 'sideways': sideways, 'cells': cells}
