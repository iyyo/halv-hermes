"""Locate vertical dimension extensions cutting the ink of horizontal CAD labels."""

from collections import defaultdict
from dataclasses import replace
import json
import os
from pathlib import Path
import sys

from pypdf import PdfReader
from pypdf.errors import PyPdfError

from cad_connection_profile_visibility import _Pen, _vector_page
from cad_pdf_dimension_candidates import _nearby
from cad_pdf_evidence import MAX_FILE_BYTES, MAX_OUTLINE_PAGES
from cad_pdf_outline_dimensions import _supported
from cad_pdf_outline_frames import frame_labels, outline_geometry
from cad_pdf_outline_text import _FILL, _alphabets, _fills, _ink_box, _matches
from cad_source_pdf_holes import _STROKES
from cad_stroke_dimensions import _bounds


def _check_paints(operations):
    """Allow the plotter's initial white background, reject possible erasures."""
    stroke, fill = _Pen(), _Pen()
    stack = []
    started = False
    for args, op in operations:
        if op == b'q':
            stack.append((replace(stroke), replace(fill)))
        elif op == b'Q':
            stroke, fill = stack.pop()
        elif op.upper() in (b'CS', b'G', b'RG', b'K', b'SC', b'SCN'):
            pen = stroke if op.isupper() else fill
            pen.color(op.upper(), args)
        elif op in (b'Do', b'INLINE IMAGE', b'sh'):
            raise ValueError('Unsupported raster or shading')
        elif op in _STROKES or op in _FILL:
            if op in _STROKES and stroke.masking or started and op in _FILL and fill.masking:
                raise ValueError('Possible masking paint')
            started = started or op in _STROKES or not fill.masking
    if stack:
        raise ValueError('Unbalanced graphics state')


def _labels(page):
    """Keep the source curves alongside the outline decoder's unique matches."""
    chinese = os.environ.get('HALV_CAD_CHINESE_FONT', '')
    labels = []
    for codes, points in _fills(page):
        matches = {match for index, space in _alphabets(chinese)
                   for match in _matches(codes, points, index, space)}
        if len(matches) == 1:
            text, angle = matches.pop()
            labels.append(dict(text=text, angle=angle, box=_ink_box(codes, points),
                               curves=(codes, points)))
    return labels


def _shafts(lines, arrows):
    """Require a unique outward-pointing head at each end of a straight shaft."""
    heads = defaultdict(list)
    for base, tip, size in arrows:
        base, tip = complex(*base), complex(*tip)
        if abs(tip.imag - base.imag) <= .01 * size:
            heads[round(base.real), round(base.imag)].append((base, tip))
    for a, b in lines:
        if abs(a.y - b.y) > .001:
            continue
        start, end = sorted((complex(*a), complex(*b)), key=lambda p: p.real)
        left = list(_nearby(heads, start))
        right = list(_nearby(heads, end))
        if len(left) != 1 or len(right) != 1:
            continue
        first, last = left[0], right[0]
        if first.real < start.real < end.real < last.real:
            if abs(first - start + last - end) <= .2 * abs(first - start):
                yield (start, end), (first, last)


def _extensions(lines, tips, box):
    left, bottom, right, top = box
    for a, b in lines:
        if abs(a.x - b.x) > .001 or not left < a.x < right:
            continue
        low, high = sorted((a.y, b.y))
        if low >= bottom or high <= top:
            continue
        if any(abs(a.x - tip.real) <= .15 and low <= tip.imag <= high for tip in tips):
            yield a.x


def _cuts_ink(label, positions):
    """Rasterize only the compound fill, keeping glyph holes and cubic curves."""
    import numpy as np
    from matplotlib.backends.backend_agg import RendererAgg
    from matplotlib.path import Path as PlotPath
    from matplotlib.transforms import Affine2D

    left, bottom, right, top = label['box']
    scale = 160 / (top - bottom)
    width = int((right - left) * scale) + 5
    if width > 4096:
        raise ValueError('Oversized dimension label')
    codes, points = label['curves']
    table = {'m': PlotPath.MOVETO, 'l': PlotPath.LINETO, 'c': PlotPath.CURVE4}
    path = PlotPath(points, [table[code] for code in codes])
    transform = Affine2D().translate(-left, -bottom).scale(scale).translate(2, 2)
    renderer = RendererAgg(width, 164, 72)
    gc = renderer.new_gc()
    gc.set_linewidth(0)
    renderer.draw_path(gc, path, transform, (0, 0, 0, 1))
    ink = np.asarray(renderer.buffer_rgba())[:, :, 3] >= 192
    for x in positions:
        column = int((x - left) * scale) + 2
        # Require ink on both sides of the centerline. A tangent is not a cut.
        if np.count_nonzero(ink[:, column - 2:column + 3].all(axis=1)) >= 5:
            return True
    return False


def _page_crossings(page, number):
    operations = page.get_contents().operations
    _check_paints(operations)
    labels = _labels(page)
    if not labels or len(labels) > 2048:
        return None
    report = {}
    geometry = outline_geometry(page, operations, report)
    _, claimed = frame_labels(geometry, labels, report)
    lines, arrows = geometry[2], geometry[4]
    if report or len(arrows) > 2048 or len(lines) * len(arrows) > 4_000_000:
        return None
    labels = [label for i, label in enumerate(labels) if i not in claimed and label['angle'] == 0]
    shafts = dict(_shafts(lines, arrows))
    if len(shafts) * (len(labels) ** 2 + len(lines)) > 4_000_000:
        return None
    supported = {}
    for shaft, tips in shafts.items():
        for label in _supported(labels, [shaft], report):
            if label['box'] in supported:
                return None
            supported[label['box']] = label, tips
    if not supported:
        return None
    result = []
    for box, (label, tips) in supported.items():
        positions = set(_extensions(lines, tips, box))
        if not positions:
            continue
        # Joined PCD/fit strings do not correspond to a single compound path.
        if not any(label is source for source in labels):
            return None
        if not _cuts_ink(label, positions):
            continue
        left, bottom, right, top = box
        bounds = _bounds(page, (left, right, bottom, top))
        if not bounds:
            return None
        x, y = bounds['left'], bounds['top']
        result.append({'text': label['text'], 'page': number,
                       'bboxRatio': [x, y, bounds['right'] - x, bounds['bottom'] - y]})
    return result


def dimension_crossings(path: Path) -> list[dict] | None:
    """Return one location per crossed label, or None for unsupported sheets."""
    try:
        with path.open('rb') as source:
            if source.seek(0, 2) > MAX_FILE_BYTES:
                return None
            source.seek(0)
            reader = PdfReader(source)
            if reader.is_encrypted or not 0 < len(reader.pages) <= MAX_OUTLINE_PAGES:
                return None
            result = []
            for number, page in enumerate(reader.pages, 1):
                vector = _vector_page(page, reader)
                if vector is None:
                    return None
                findings = _page_crossings(vector, number)
                if findings is None:
                    return None
                result.extend(findings)
            return result
    except (OSError, PyPdfError, ValueError, TypeError, IndexError, KeyError, ArithmeticError,
            RecursionError, NotImplementedError):
        return None


if __name__ == '__main__':
    print(json.dumps(dimension_crossings(Path(sys.argv[1]))))
