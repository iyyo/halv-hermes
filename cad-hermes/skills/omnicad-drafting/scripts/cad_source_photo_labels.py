"""Prepare tiny lettering from scan crops or original pixels before deskew resampling."""

from math import cos, radians, sin

import numpy as np
from PIL import Image, ImageDraw

from cad_source_scan_linear import TEXT_THRESHOLD


_DARK_STROKE = 150


def _loops(ink: np.ndarray, threshold: float, *, tight: bool = False) -> bool:
    """A diameter has two enclosed spaces split by a rising slash or a central stem."""
    mask = np.where(ink < threshold, 255, 0).astype('uint8')
    image = Image.fromarray(np.pad(mask, 1, constant_values=255)).copy()
    ImageDraw.floodfill(image, (0, 0), 0)
    centers = []
    for _ in range(5):
        pixels = np.asarray(image)
        remaining = np.argwhere(pixels)
        if not remaining.size:
            break
        y, x = remaining[0]
        ImageDraw.floodfill(image, (int(x), int(y)), 0)
        rows, columns = np.nonzero(pixels != np.asarray(image))
        if len(rows) >= 10:
            centers.append((columns.mean(), rows.mean(), len(rows)))
    if image.getbbox() or len(centers) != 2:
        return False
    (left, top, a), (right, bottom, b) = sorted(centers)
    if not 5 <= right - left <= 13 or min(a, b) < max(a, b) * .45:
        return False
    if not tight:
        return 2 <= bottom - top <= 10
    if abs(bottom - top) < 1:
        middle = ink.shape[1] // 2
        return bool((ink[:, middle - 1:middle + 2] >= threshold).all(axis=0).any())
    return 2 <= bottom - top <= 11


def _split_circle(pixels: np.ndarray) -> bool:
    rows = np.flatnonzero((pixels < TEXT_THRESHOLD).any(axis=1))
    body = pixels[rows[0]:rows[-1] + 1]
    width = round(32 * body.shape[1] / len(body))
    if len(body) < 6 or not 16 <= width <= 36:
        return False
    scaled = Image.fromarray(body).resize((width, 32), Image.Resampling.BICUBIC)
    ink = 1 - np.asarray(scaled) / 255
    middle = width // 2
    stem = (ink[:, middle - 1:middle + 2] >= .23).all(axis=0).any()
    # A long central stem makes ϕ narrower than a slashed circle.
    if width < 20 and not stem:
        return False
    # Lowercase φ can be open at the left shoulder. Join only strokes in
    # that corner when the central stem extends below both sides of the bowl.
    if stem and ink[-5:, :middle - 4].max() < .20 and ink[-5:, middle + 5:].max() < .20:
        shoulder = ink[:4, middle - 6:middle + 1]
        left = np.maximum.accumulate(shoulder, axis=1)
        right = np.maximum.accumulate(shoulder[:, ::-1], axis=1)
        shoulder[:] = np.minimum(left, right[:, ::-1])
    return _loops(ink, .20, tight=True) and _loops(ink, .23, tight=True)


def _separator(pixels: np.ndarray) -> bool:
    """A short horizontal dash or two crossing strokes between count and diameter."""
    ink = pixels < TEXT_THRESHOLD
    rows = np.flatnonzero(ink.any(axis=1))
    height, width = rows[-1] - rows[0] + 1, ink.shape[1]
    if height <= len(ink) / 5:
        return width >= len(ink) / 4 and len(ink) / 4 <= rows.mean() <= len(ink) * .75
    if height < 5 or not .6 * height <= width <= 1.4 * height:
        return False
    ends = ink[rows[[0, -1]]]
    center = ink[(rows[0] + rows[-1]) // 2]
    third = width // 3
    return (ends[:, :third].any(axis=1).all() and ends[:, -third:].any(axis=1).all()
            and not ends[:, width // 2].any() and center[width // 2] and not center[[0, -1]].any())


def callout_tile(crop: np.ndarray, height: int) -> tuple[Image.Image, dict | None] | None:
    """Preserve the separator and require OCR to account for every remaining glyph."""
    # Split on dark cores. Antialiased edges can join the slash to the next digit.
    columns = np.flatnonzero((crop < 120).any(axis=0))
    groups = np.split(columns, np.flatnonzero(np.diff(columns) > 1) + 1)
    # The source box is tight. A missing leading run may contain a faint count.
    if not 2 <= len(groups) <= 32 or groups[0][0] > 1:
        return None
    glyphs = [crop[:, group[0]:group[-1] + 1] for group in groups]
    circles = [i for i, glyph in enumerate(glyphs) if _split_circle(glyph)]
    if len(circles) > 1:
        return None
    diameter = None
    if circles == [0]:
        diameter = {'index': 0, 'count': len(groups)}
        pixels = crop[:, groups[1][0]:]
    else:
        separator = next((i for i in range(1, min(4, len(groups) - 1)) if _separator(glyphs[i])), None)
        if separator is None:
            return None
        start = separator + 1
        if circles == [start] and start + 1 < len(groups):
            diameter = {'index': start, 'count': len(groups)}
            start += 1
        # A wide cross or multi-digit count needs a word gap. Keep ambiguous
        # symbols fully visible, separated from both numbers.
        count = crop[:, :groups[separator - 1][-1] + 1]
        count_height = int((count < TEXT_THRESHOLD).any(axis=1).sum())
        compact = diameter is not None and separator == 1 and glyphs[separator].shape[1] < .8 * count_height
        spacing = .35 if compact else .55
        gap = np.full((len(crop), round(count_height * spacing)), 255, dtype=np.uint8)
        pixels = np.hstack((count, gap, glyphs[separator], gap, crop[:, groups[start][0]:]))
    rows = np.flatnonzero((pixels < TEXT_THRESHOLD).any(axis=1))
    if rows[-1] - rows[0] + 1 < len(crop) / 2:
        return None
    label = Image.fromarray(pixels[rows[0]:rows[-1] + 1])
    return label.resize((round(height * label.width / label.height), height), Image.Resampling.BICUBIC), diameter


def _diameter(glyphs: list[np.ndarray]) -> dict | None:
    # Only an initial diameter or a diameter after a count and a separator is meaningful.
    matches = [i for i, glyph in enumerate(glyphs[:-1])
               if i in (0, 2, 3, 4) and 20 <= glyph.shape[1] <= 36
               and _loops(glyph, .30) and _loops(glyph, .375)]
    if len(matches) == 1 and len(glyphs) <= 32:
        return {'index': matches[0], 'count': len(glyphs)}
    return None


def _glyphs(label: Image.Image) -> list[np.ndarray]:
    scaled = label.resize((round(label.width * 32 / label.height), 32), Image.Resampling.BICUBIC)
    ink = 1 - np.asarray(scaled, dtype=float) / 255
    profile = ink.sum(axis=0)
    threshold = profile.max() * .33
    gaps = []
    for i in range(3, len(profile) - 3):
        if profile[i] < threshold and profile[i] == profile[i-3:i+4].min() and (not gaps or i - gaps[-1] > 11):
            gaps.append(i)
    return np.split(ink, gaps, axis=1)


class PhotoLabels:
    """Map corrected page coordinates to the full EXIF-oriented original in one interpolation."""

    def __init__(self, original: Image.Image, preview: Image.Image, corrected: Image.Image, degrees: float):
        self.original = original
        self.scale_x = original.width / preview.width
        self.scale_y = original.height / preview.height
        self.a = cos(radians(degrees))
        self.b = sin(radians(degrees))
        # Match Pillow's integer expansion and rounding for both even and odd page sizes.
        expanded = Image.new('1', preview.size).rotate(degrees, expand=True)
        self.expanded = expanded.size
        self.corrected = corrected.size

    def _point(self, x: float, y: float) -> tuple[float, float]:
        u = (x / self.corrected[0] - .5) * self.expanded[0]
        v = (y / self.corrected[1] - .5) * self.expanded[1]
        return (self.original.width / 2 + (u * self.a - v * self.b) * self.scale_x,
                self.original.height / 2 + (u * self.b + v * self.a) * self.scale_y)

    def tile(self, box: tuple[int, int, int, int], turns: int, height: int) -> tuple[Image.Image, dict | None]:
        left, top, right, bottom = box
        x, y = self._point(left, top)
        ux, uy = self._point(left + .25, top)
        vx, vy = self._point(left, top + .25)
        size = (4 * (right - left), 4 * (bottom - top))
        matrix = (ux - x, vx - x, x, uy - y, vy - y, y)
        crop = self.original.transform(size, Image.Transform.AFFINE, matrix, Image.Resampling.BICUBIC, fillcolor=255)
        glyphs = _glyphs(Image.fromarray(np.rot90(np.asarray(crop), turns)))
        return self._spaced_tile(glyphs, _diameter(glyphs), height)

    @staticmethod
    def scan_tile(crop: np.ndarray, height: int) -> tuple[Image.Image, dict | None] | None:
        """Recover tiny upright glyphs when JPEG speckles stretch the OCR crop."""
        # A few faint pixels above a reading can shrink every digit on enlargement.
        rows = np.flatnonzero((crop < _DARK_STROKE).any(axis=1) | ((crop < TEXT_THRESHOLD).sum(axis=1) >= 3))
        if not len(rows) or rows[-1] - rows[0] + 1 < 6:
            return None
        body = crop[rows[0]:rows[-1] + 1]
        columns = np.flatnonzero((body < _DARK_STROKE).any(axis=0) | ((body < TEXT_THRESHOLD).sum(axis=0) >= 2))
        if not len(columns):
            return None
        start = columns[0] if columns[0] > 1 else 0
        if start and np.count_nonzero(body[:, :start] < TEXT_THRESHOLD) > 1:
            return None
        glyphs = _glyphs(Image.fromarray(body[:, start:]))
        widths = [glyph.shape[1] for glyph in glyphs]
        # Keep uneven runs, including separators and partial glyphs, intact for OCR.
        if not 2 <= len(glyphs) <= 32 or min(widths) < 16 or max(widths) > 32:
            return None

        first = glyphs[0]
        faint = _loops(first, .25)
        middle = _loops(first, .30)
        diameter = None
        # The slash must divide the circle at two adjacent ink levels. Only a
        # confirmed leading symbol permits dropping a detached left speckle.
        if middle and (faint or _loops(first, .35)):
            if min(widths) < 20 or any(_loops(glyph, .30) for glyph in glyphs[1:]):
                return None
            diameter = {'index': 0, 'count': len(glyphs)}
        elif start or faint or middle or body.shape == crop.shape:
            return None
        return PhotoLabels._spaced_tile(glyphs, diameter, height)

    @staticmethod
    def _spaced_tile(glyphs: list[np.ndarray], diameter: dict | None, height: int) -> tuple[Image.Image, dict | None]:
        # Read the symbol geometrically. OCR gets only the remaining characters and must
        # account for every one of them before the symbol can be put back into the reading.
        if diameter:
            glyphs.pop(diameter['index'])
        # Separate narrow strokes without moving the source box or altering the displayed photo.
        parts = []
        for glyph in glyphs:
            if parts:
                parts.append(np.zeros((32, 5)))
            parts.append(glyph)
        strip = Image.fromarray((255 - 255 * np.hstack(parts)).astype('uint8'))
        tile = strip.resize((round(strip.width * height / 32), height), Image.Resampling.BICUBIC)
        pixels = np.asarray(tile) / 255
        return Image.fromarray((255 * pixels ** 3.5).astype('uint8')), diameter
