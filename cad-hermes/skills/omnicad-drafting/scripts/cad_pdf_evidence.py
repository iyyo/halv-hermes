"""Collect equal numeric readings without inferring feature identity."""

from collections import Counter
from decimal import Decimal
from pathlib import Path
import re

from pypdf import PageObject as PageObject, PdfReader
from pypdf.errors import PyPdfError

from cad_dxf_native_labels import qualified_reading
from cad_pdf_part_evidence import page_part_evidence
from cad_precision_title import MAX_TITLES, TitleScan, collect_titles
from cad_valve_table import ValveTableScan, _origin as _origin, page_text_tokens


MAX_FILE_BYTES = 32 * 1024 * 1024
MAX_PAGES = 50
MAX_CONTENT_BYTES = 16 * 1024 * 1024
MAX_TEXT_CHARS = 1_000_000
MAX_CANDIDATES = 100
# Each expanded Form page can consume up to 4 MiB independently of its parent stream.
MAX_OUTLINE_PAGES = 4
NUMBER = re.compile(r'([RØ⌀Φφ]?)\s*([+-]?(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+))')
_OUTLINE = re.compile(r'(?:(?:PCD\s*|[1-9][0-9]*\s*[×xX]\s*)?[Ø⌀∅Φφ]|R)?\s*([0-9]+(?:[.,][0-9]+)?)\s*°?')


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


def _outline_value(text: str) -> Decimal | None:
    if len(text) > 160:
        return None
    match = _OUTLINE.fullmatch(text)
    if match:
        return Decimal(match[1].replace(',', '.'))
    qualified = qualified_reading(text)
    return Decimal(str(qualified['value'])) if qualified else None


def matches_dimension(candidate: dict, row: dict) -> bool:
    """A linear DIMENSION can carry a printed PCD or hole note. Require its entire label."""
    if not candidate.get('outline'):
        return compatible_reading(candidate, row['type'])
    from ezdxf.lldxf.const import DIM_ALIGNED, DIM_ANGULAR, DIM_ANGULAR_3P, DIM_DIAMETER, DIM_LINEAR, DIM_RADIUS

    labels = row['labels']
    if len(labels) != 1:
        return False
    text = candidate['text']
    value = _outline_value(text)
    if value is None or value != _outline_value(labels[0]['text']):
        return False
    if 'value' in candidate and candidate['value'] != float(value):
        return False
    if ''.join(text.split()) != ''.join(labels[0]['text'].split()):
        return False
    if text.startswith('('):
        text = text[1:-1].strip()
    if text.endswith('°'):
        return row['type'] in (DIM_ANGULAR, DIM_ANGULAR_3P)
    if text.startswith('R'):
        return row['type'] == DIM_RADIUS
    if row['type'] == DIM_DIAMETER:
        return text[0] in 'Ø⌀∅Φφ'
    return row['type'] in (DIM_LINEAR, DIM_ALIGNED)


def _outline_lines(page, contents, targets):
    """Only geometry-backed, complete dimensions can supply a preview on a textless page."""
    from cad_pdf_outline_dimensions import outline_source
    from cad_source_pdf_holes import _MAX_BYTES

    try:
        # Form expansion already rejects image XObjects and unsupported visibility.
        if len(contents.get_data()) > _MAX_BYTES or any(op == b'INLINE IMAGE' for _, op in contents.operations):
            return
        _, items = outline_source(page, contents, {})
    except (PyPdfError, KeyError, IndexError, TypeError, ValueError, ArithmeticError, RecursionError, NotImplementedError):
        # A failed optional geometry pass must not discard other pages' titles or text.
        return
    for item in items:
        text = item['text']
        value = _outline_value(text)
        if value in targets:
            yield {'text': text, 'value': float(value), 'originRatio': [item['x'], item['y']], 'outline': True}


def _numeric_lines(text: str, tokens: dict[int, dict], excluded: set[int], targets: set[Decimal]):
    counts = Counter(item['text'] for offset, item in tokens.items() if offset not in excluded)
    offset = 0
    for raw in text.splitlines(keepends=True):
        start = offset + len(raw) - len(raw.lstrip())
        offset += len(raw)
        word = raw.strip()
        reading = _reading(word)
        if reading not in targets or start in excluded:
            continue
        positioned = tokens.get(start)
        # A merged run or unaligned form on an assembly page could be a quantity or item number.
        exact = positioned and positioned['text'] == word
        if excluded and not exact:
            continue
        line = raw.rstrip('\r\n')
        candidate = {'text': line if len(line) <= 160 else word, 'value': float(reading)}
        if exact and counts[word] == 1 and 'originRatio' in positioned:
            candidate['originRatio'] = positioned['originRatio']
        yield candidate


def pdf_candidates(path: Path, values: list[float]) -> list[dict]:
    """Return standalone numeric lines in page order, preserving repeated labels."""
    if not values:
        return []
    return _read_pdf(path, values, None)


def pdf_evidence(path: Path, values: list[float], *, report: dict | None = None) -> tuple[list[dict], TitleScan]:
    """Collect titles, readings and optional sheet evidence from the same staged PDF."""
    titles = TitleScan()
    sheets = {'pdfPageSizes': []} if report is not None else None
    candidates = _read_pdf(path, values, titles, sheets)
    if report is not None and sheets is not None:
        report.update(sheets)
    return candidates, titles


def _read_pdf(path: Path, values: list[float], titles: TitleScan | None, sheets: dict | None = None) -> list[dict]:
    targets = {Decimal(str(value)) for value in values}
    candidates = []
    tables = ValveTableScan()
    outlines = []
    outline_pages = 0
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
            if sheets is not None:
                sheets['pdfPageSizes'].append({'page': number, 'width': float(page.cropbox.width),
                                               'height': float(page.cropbox.height)})
            if titles is not None:
                titles.page_text.append(False)
            contents = page.get_contents()
            if contents is None:
                continue
            content_bytes += len(contents.get_data())
            if content_bytes > MAX_CONTENT_BYTES:
                raise ValueError(f'PDF decoded content exceeds {MAX_CONTENT_BYTES} bytes')

            text, tokens = page_text_tokens(page, number)
            if titles is not None:
                titles.page_text[-1] = bool(text.strip())
            text_chars += len(text)
            if text_chars > MAX_TEXT_CHARS:
                raise ValueError(f'PDF text exceeds {MAX_TEXT_CHARS} characters')
            if titles is not None and len(titles.rows) < MAX_TITLES:
                collect_titles(titles, text, {'page': number})
            parts, excluded = page_part_evidence(page, reader, number, tokens)
            if sheets is not None:
                if parts and 'partEvidence' not in sheets:
                    sheets['partEvidence'] = parts
                tables.visit(page, number, list(tokens.values()))
            if not targets or len(candidates) >= MAX_CANDIDATES:
                continue
            if (sheets is not None and not text.strip() and len(outlines) < MAX_CANDIDATES
                    and outline_pages < MAX_OUTLINE_PAGES):
                outline_pages += 1
                for candidate in _outline_lines(page, contents, targets):
                    outlines.append({'page': number, **candidate})
                    if len(outlines) == MAX_CANDIDATES:
                        break
            for candidate in _numeric_lines(text, tokens, excluded, targets):
                candidates.append({'page': number, **candidate})
                if len(candidates) == MAX_CANDIDATES:
                    if titles is None:
                        return candidates
                    break
    # Different sheets may describe different valves. Never choose one by page order.
    if sheets is not None:
        if tables.ambiguous:
            sheets['tableAmbiguous'] = True
        elif tables.table:
            sheets['tableEvidence'] = tables.table
    # Keep existing text candidate indices stable, including those on later pages.
    return candidates + outlines[:MAX_CANDIDATES - len(candidates)]
