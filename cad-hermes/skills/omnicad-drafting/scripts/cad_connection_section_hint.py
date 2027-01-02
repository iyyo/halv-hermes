"""Locate a single visible hatch cluster for PDF preview only."""

from collections import defaultdict
from itertools import pairwise
from math import atan2, degrees, hypot, isfinite
from pathlib import Path

from pypdf import PageObject, PdfReader
from pypdf.errors import PyPdfError
from pypdf.generic import ArrayObject

from cad_pdf_evidence import MAX_FILE_BYTES, MAX_PAGES
from cad_pdf_outline_forms import _local_stream, flattened_page
from cad_source_pdf_holes import (_MAX_BYTES, _MAX_OPERATIONS, _MAX_PATHS,
                                  _layer_operations, _painted_paths)
from cad_stroke_dimensions import _bounds as preview_bounds
from cad_valve_connection_pdf import _page_paths


_MAX_DIAGONALS = 8192
_CELL_SIZE = 10
_READ_ERRORS = (PyPdfError, OSError, KeyError, IndexError, TypeError, ValueError,
                ArithmeticError, RecursionError, NotImplementedError, AttributeError)


def _pages(reader: PdfReader):
    # Share a single vector-page budget across the document. An unread page
    # could contain a second cluster, so exhaustion invalidates earlier hits.
    remaining_bytes = _MAX_BYTES
    remaining_ops = _MAX_OPERATIONS
    remaining_paths = _MAX_PATHS
    for number, source in enumerate(reader.pages, 1):
        if '/Contents' not in source:
            continue
        contents = source['/Contents']
        streams = contents if isinstance(contents, ArrayObject) else [contents]
        if len(streams) > remaining_ops:
            raise ValueError('Too many PDF streams')
        # Check repeated stream references before pypdf concatenates the array.
        size = 0
        for ref in streams:
            stream = ref.get_object()
            _local_stream(stream)
            size += len(stream.get_data()) + 1
            if size > remaining_bytes:
                raise ValueError('Section preview exceeds byte budget')
        page = flattened_page(source)
        if page is None or page.rotation % 90 or not all(map(isfinite, page.cropbox)):
            raise ValueError('Unsupported section preview page')
        if page.cropbox.width <= 0 or page.cropbox.height <= 0:
            raise ValueError('Empty crop box')
        content = page.get_contents()
        remaining_bytes -= max(size, len(content.get_data()))
        if remaining_bytes < 0:
            raise ValueError('Expanded section preview exceeds byte budget')
        operations = content.operations
        remaining_ops -= len(operations)
        count = sum(op in (b'm', b're') for _, op in operations)
        remaining_paths -= count
        if remaining_ops < 0 or remaining_paths < 0:
            raise ValueError('Section preview exceeds geometry budget')
        if count:
            yield number, page, operations, count


def _diagonals(page: PageObject, operations: list, count: int):
    paths = _page_paths(page, page.pdf)
    if len(paths) != count:
        raise ValueError('Cannot associate strokes with paths')
    resources = page['/Resources'] if '/Resources' in page else {}
    styles = resources['/ExtGState'] if '/ExtGState' in resources else {}
    operations = _layer_operations(page, operations, resources)
    seen = set()
    for path, cubics, clip in _painted_paths(page, operations, paths, styles):
        if cubics:
            continue
        left, bottom, right, top = clip
        for (x1, y1), (x2, y2) in pairwise(path):
            if not (left <= x1 <= right and bottom <= y1 <= top and
                    left <= x2 <= right and bottom <= y2 <= top):
                continue
            dx, dy = x2 - x1, y2 - y1
            length = hypot(dx, dy)
            if length < 2 or abs(degrees(atan2(abs(dy), abs(dx))) - 45) > 3:
                continue
            # Reversed and overprinted strokes each count once.
            ends = sorted(((x1, y1), (x2, y2)))
            key = tuple(round(value, 6) for point in ends for value in point)
            if key in seen:
                continue
            seen.add(key)
            if len(seen) > _MAX_DIAGONALS:
                raise ValueError('Too many section preview strokes')
            yield (x1, y1, x2, y2, length)


def _clusters(strokes):
    # Use the section partitioner's midpoint grid for both diagonal directions.
    # Enumerate every component so a larger one cannot hide an alternative.
    cells = defaultdict(list)
    for stroke in strokes:
        x1, y1, x2, y2, _ = stroke
        sign = 1 if (x2 - x1) * (y2 - y1) > 0 else -1
        x = int((x1 + x2) // (2 * _CELL_SIZE))
        y = int((y1 + y2) // (2 * _CELL_SIZE))
        cells[sign, x, y].append(stroke)
    while cells:
        (sign, x, y), group = cells.popitem()
        pending = [(x, y)]
        while pending:
            x, y = pending.pop()
            for i in range(x - 1, x + 2):
                for j in range(y - 1, y + 2):
                    nearby = cells.pop((sign, i, j), None)
                    if nearby:
                        pending.append((i, j))
                        group.extend(nearby)
        # Require six distinct substantial parallels. Short edge strokes
        # contribute to the preview extent but cannot establish a hatch.
        offsets = {round((y1 + y2 - sign * (x1 + x2)) / 2, 1)
                   for x1, y1, x2, y2, length in group if length >= 5}
        if len(offsets) >= 6:
            yield group


def section_hint(pdf: Path) -> dict | None:
    """Return a one-based page and rotated crop-relative box for read-only navigation."""
    hint = None
    try:
        if not pdf.is_file() or pdf.stat().st_size > MAX_FILE_BYTES:
            return None
        with pdf.open('rb') as source:
            reader = PdfReader(source)
            if len(reader.pages) > MAX_PAGES:
                return None
            for number, page, operations, count in _pages(reader):
                for group in _clusters(_diagonals(page, operations, count)):
                    if hint is not None:
                        return None
                    xs = [x for stroke in group for x in (stroke[0], stroke[2])]
                    ys = [y for stroke in group for y in (stroke[1], stroke[3])]
                    box = preview_bounds(page, (min(xs), max(xs), min(ys), max(ys)))
                    if not box:
                        return None
                    hint = {
                        'page': number,
                        'boundsRatio': [box[key] for key in ('left', 'top', 'right', 'bottom')],
                        'strokeCount': len(group),
                    }
    except _READ_ERRORS:
        return None
    return hint
