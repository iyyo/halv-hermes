"""Collect equal numeric readings without inferring feature identity."""

from collections import Counter
from decimal import Decimal
from math import isfinite
from pathlib import Path
import re

from pypdf import PageObject, PdfReader

from cad_precision_title import MAX_TITLES, TitleScan, collect_titles


MAX_FILE_BYTES = 32 * 1024 * 1024
MAX_PAGES = 50
MAX_CONTENT_BYTES = 16 * 1024 * 1024
MAX_TEXT_CHARS = 1_000_000
MAX_CANDIDATES = 100
NUMBER = re.compile(r'([RØ⌀Φφ]?)\s*([+-]?(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+))')


def _reading(token):
    match = NUMBER.fullmatch(token) if len(token) <= 64 else None
    return Decimal(match[2]) if match else None


def compatible_reading(candidate, dimension_type):
    from ezdxf.lldxf.const import DIM_DIAMETER, DIM_RADIUS

    prefix = candidate['text'].strip()[0]
    if prefix == 'R':
        return dimension_type == DIM_RADIUS
    if prefix in 'Ø⌀Φφ':
        return dimension_type == DIM_DIAMETER
    return True


def _origin(page: PageObject, cm: list[float], tm: list[float]) -> list[float] | None:
    """Map a single text origin to the top-left of the rotated visible page."""
    box = page.cropbox
    if box.width <= 0 or box.height <= 0:
        return None
    x = (tm[4] * cm[0] + tm[5] * cm[2] + cm[4] - float(box.left)) / float(box.width)
    y = 1 - (tm[4] * cm[1] + tm[5] * cm[3] + cm[5] - float(box.bottom)) / float(box.height)
    if not (isfinite(x) and isfinite(y) and 0 <= x <= 1 and 0 <= y <= 1):
        return None
    return {0: [x, y], 90: [1 - y, x], 180: [1 - x, 1 - y], 270: [y, 1 - x]}.get(page.rotation % 360)


def _page_text(page: PageObject, targets: set[Decimal]) -> tuple[str, dict]:
    origins = {}

    def locate(text, cm, tm, _font, _size):
        token = text.strip()
        if _reading(token) not in targets:
            return
        # Duplicate strings or split glyphs cannot be tied to one position by value.
        origins[token] = None if token in origins else _origin(page, cm, tm)

    return page.extract_text(visitor_text=locate), origins


def pdf_candidates(path: Path, values: list[float]) -> list[dict]:
    """Return standalone numeric lines in page order, preserving repeated labels."""
    if not values:
        return []
    return _read_pdf(path, values, None)


def pdf_evidence(path: Path, values: list[float]) -> tuple[list[dict], TitleScan]:
    """Collect both kinds of evidence in one pass, even for drawings without dimensions."""
    titles = TitleScan()
    candidates = _read_pdf(path, values, titles)
    return candidates, titles


def _read_pdf(path: Path, values: list[float], titles: TitleScan | None) -> list[dict]:
    targets = {Decimal(str(value)) for value in values}
    candidates = []
    content_bytes = 0
    text_chars = 0
    with path.open('rb') as source:
        if source.seek(0, 2) > MAX_FILE_BYTES:
            raise ValueError(f'PDF file exceeds {MAX_FILE_BYTES} bytes')
        source.seek(0)
        reader = PdfReader(source)
        page_count = len(reader.pages)
        if page_count == 0:
            raise ValueError('PDF has no pages')
        if page_count > MAX_PAGES:
            raise ValueError(f'PDF exceeds {MAX_PAGES} pages')

        for number, page in enumerate(reader.pages, start=1):
            if titles is not None:
                titles.page_text.append(False)
            contents = page.get_contents()
            if contents is None:
                continue
            content_bytes += len(contents.get_data())
            if content_bytes > MAX_CONTENT_BYTES:
                raise ValueError(f'PDF decoded content exceeds {MAX_CONTENT_BYTES} bytes')

            text, origins = _page_text(page, targets)
            if titles is not None:
                titles.page_text[-1] = bool(text.strip())
            text_chars += len(text)
            if text_chars > MAX_TEXT_CHARS:
                raise ValueError(f'PDF text exceeds {MAX_TEXT_CHARS} characters')
            if titles is not None and len(titles.rows) < MAX_TITLES:
                collect_titles(titles, text, {'page': number})
            if not targets or len(candidates) >= MAX_CANDIDATES:
                continue
            lines = text.splitlines()
            occurrences = Counter(line.strip() for line in lines if line.strip() in origins)
            for line in lines:
                token = line.strip()
                reading = _reading(token)
                if reading in targets:
                    candidate = {'page': number, 'text': line if len(line) <= 160 else token, 'value': float(reading)}
                    if occurrences[token] == 1 and origins.get(token) is not None:
                        candidate['originRatio'] = origins[token]
                    candidates.append(candidate)
                    if len(candidates) == MAX_CANDIDATES:
                        if titles is None:
                            return candidates
                        break
    return candidates
