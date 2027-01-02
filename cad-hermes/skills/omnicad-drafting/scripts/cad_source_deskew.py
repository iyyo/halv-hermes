"""Estimate small in-plane rotations from the strokes of a photographed drawing."""

from math import radians, tan

import numpy as np
from PIL import Image, ImageFilter


_MAX_SIDE = 2048
_MAX_POINTS = 24_000
_MAX_ANGLE = 10
# Probe past the allowed range so a steeper line cannot win at the endpoint.
_COARSE = np.arange(-110, 111, 2) / 10
_FINE = np.arange(-20, 21) / 100


def _paper_ink(gray: Image.Image) -> np.ndarray | None:
    """Keep dark strokes under uneven lighting, excluding dark or textured scenes."""
    size = gray.width * gray.height
    if sum(gray.histogram()[155:]) < size * .7:
        return None
    contrast = np.asarray(gray.filter(ImageFilter.BoxBlur(12)), dtype=np.int16)
    contrast -= np.asarray(gray)
    ink = contrast >= 36
    if not .001 <= np.count_nonzero(ink) / size <= .2:
        return None
    return ink


def _profile(along: np.ndarray, across: np.ndarray, angle: float) -> np.ndarray:
    """Project stroke centres into half-pixel bins and smooth quantization noise."""
    offsets = across - along * tan(radians(angle))
    counts = np.bincount(np.rint(offsets * 2).astype(np.int32))
    return np.convolve(counts, (1, 2, 3, 4, 3, 2, 1), mode='same')


def _best_angle(along: np.ndarray, across: np.ndarray) -> float | None:
    """A credible peak beats both the level page and other plausible slopes."""
    def score(angle: float) -> int:
        profile = _profile(along, across, angle)
        return int(profile @ profile)

    scores = np.array([score(angle) for angle in _COARSE])
    best = int(scores.argmax())
    angle = float(_COARSE[best])
    level = scores[len(scores) // 2]
    rival = scores[np.abs(_COARSE - angle) >= 1.5].max()
    if abs(angle) > _MAX_ANGLE or scores[best] < max(1.05 * level, 1.2 * rival):
        return None
    candidates = angle + _FINE
    return float(max(candidates[np.abs(candidates) <= _MAX_ANGLE], key=score))


def _line_count(along: np.ndarray, across: np.ndarray, angle: float, length: int) -> int:
    """Require sustained support along each peak, even if lettering lines up."""
    profile = _profile(along, across, angle)
    offsets = across - along * tan(radians(angle))
    span = max(40, length // 10)
    lines = 0
    for _ in range(8):
        peak = int(profile.argmax())
        if profile[peak] < 2 * span:
            break
        profile[max(0, peak - 16):peak + 17] = 0
        rows = along[np.abs(offsets - peak / 2) <= 1.25]
        hits = np.bincount(rows, minlength=length) > 0
        total = np.cumsum(np.r_[0, hits])
        if (total[span:] - total[:-span]).max() >= .8 * span:
            lines += 1
            if lines == 3:
                break
    return lines


def _axis(ink: np.ndarray) -> tuple[float, int] | None:
    """Use one centre per thin ink run across the prospective line direction."""
    length, width = ink.shape
    changes = np.diff(np.pad(ink, ((0, 0), (1, 1))), axis=1)
    if np.count_nonzero(changes) > 320_000:
        return None
    edges = np.flatnonzero(changes).reshape(-1, 2)
    runs = edges[:, 1] - edges[:, 0]
    thin = runs <= 10
    along, start = np.divmod(edges[thin, 0], width + 1)
    if len(along) < length // 3:
        return None
    # The margin keeps all projected bins nonnegative throughout the search.
    across = start + (runs[thin] - 1) * .5 + length // 4
    sample = np.linspace(0, len(along) - 1, min(_MAX_POINTS, len(along)), dtype=np.intp)
    angle = _best_angle(along[sample], across[sample])
    if angle is None:
        return None
    lines = _line_count(along, across, angle, length)
    if lines < 2:
        return None
    return angle, lines


def deskew_photo(image: Image.Image) -> tuple[Image.Image, float]:
    """Return the corrected page and applied PIL angle up to 10 degrees (positive CCW).

    Input is an EXIF-oriented RGB or L page up to 2048 px on its longest side.
    A level page or insufficient evidence returns the original object and 0.0.
    """
    if max(image.size) > _MAX_SIDE or image.mode not in ('RGB', 'L'):
        raise ValueError('Expected an RGB or L page up to 2048 pixels per side')
    if min(image.size) < 96:
        return image, 0.0
    ink = _paper_ink(image.convert('L'))
    if ink is None:
        return image, 0.0
    # PIL rotates counterclockwise. In image coordinates the corrected axes
    # have constant y - x*tan(angle) and x + y*tan(angle), respectively.
    horizontal = _axis(ink.T)
    if horizontal is None:
        return image, 0.0
    vertical = _axis(ink[:, ::-1])
    if vertical is None:
        return image, 0.0
    h_angle, h_lines = horizontal
    v_angle, v_lines = vertical
    angle = round((h_angle + v_angle) / 2, 3)
    if h_lines + v_lines < 5 or abs(h_angle - v_angle) > .25 or abs(angle) < .12:
        return image, 0.0
    rotated = image.rotate(angle, Image.Resampling.BICUBIC, expand=True, fillcolor='white')
    rotated.thumbnail((_MAX_SIDE, _MAX_SIDE), Image.Resampling.LANCZOS)
    return rotated, angle
