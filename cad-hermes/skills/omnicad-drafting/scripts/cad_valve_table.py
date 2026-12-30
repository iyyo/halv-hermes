"""Extract a valve dimension table from a text-bearing PDF without inferring geometry."""

from pathlib import Path
import re

from pypdf import PageObject, PdfReader


MAX_FILE_BYTES = 32 * 1024 * 1024
MAX_PAGES = 50
FIELDS = ('DN', 'L', 'L2', 'D', 'D1', 'D2', 'b', 'f')
NUMBER = re.compile(r'^[-+]?\d+(?:\.\d+)?$')
HOLE_PATTERN = re.compile(r'^(\d+)\s*-\s*(?:[Ø⌀Φφ])?\s*(\d+(?:\.\d+)?)$')


def _normal(text: str) -> str:
    return text.strip().replace('∅', 'Ø').replace('⌀', 'Ø')


def _value(text: str) -> float | None:
    token = _normal(text)
    if not NUMBER.fullmatch(token):
        return None
    return float(token)


def _origin(page: PageObject, cm: list[float], tm: list[float]) -> list[float] | None:
    box = page.cropbox
    if box.width <= 0 or box.height <= 0:
        return None
    x = (tm[4] * cm[0] + tm[5] * cm[2] + cm[4] - float(box.left)) / float(box.width)
    y = 1 - (tm[4] * cm[1] + tm[5] * cm[3] + cm[5] - float(box.bottom)) / float(box.height)
    if not (0 <= x <= 1 and 0 <= y <= 1):
        return None
    return [x, y]


def parse_valve_dimension_table(tokens: list[dict], page: int) -> dict | None:
    """Parse one table from positioned PDF text tokens.

    The parser requires the printed table title and all eight scalar headers. It
    only pairs a value with a header on the same printed row, so unrelated
    drawing numbers cannot become design dimensions.
    """
    title = next((token for token in tokens if '主要外形尺寸' in _normal(token['text'])), None)
    if title is None:
        return None
    label_tokens = [token for token in tokens
                    if abs(float(token['x']) - float(title['x'])) <= 35]

    def label(name: str) -> dict | None:
        candidates = [token for token in label_tokens if _normal(token['text']) == name]
        return min(candidates, key=lambda token: abs(float(token['y']) - float(title['y'])), default=None)

    def paired_value(header: dict) -> dict | None:
        candidates = [token for token in tokens
                      if abs(float(token['y']) - float(header['y'])) <= 6
                      and abs(float(token['x']) - float(header['x'])) <= 40
                      and _value(token['text']) is not None]
        return min(candidates, key=lambda token: abs(float(token['x']) - float(header['x'])), default=None)

    fields = []
    for name in FIELDS:
        header = label(name)
        value = paired_value(header) if header else None
        number = _value(value['text']) if value else None
        if header is None or value is None or number is None:
            return None
        fields.append({'name': name, 'value': number, 'text': value['text'],
                       **({'originRatio': value['originRatio']} if value.get('originRatio') else {})})

    hole_header = label('Z-d') or label('Z-')
    hole_values = [token for token in tokens
                   if hole_header and abs(float(token['y']) - float(hole_header['y'])) <= 6
                   and abs(float(token['x']) - float(hole_header['x'])) <= 40
                   and HOLE_PATTERN.fullmatch(_normal(token['text']))]
    hole = min(hole_values, key=lambda token: abs(float(token['x']) - float(hole_header['x'])), default=None)
    match = HOLE_PATTERN.fullmatch(_normal(hole['text'])) if hole else None
    if hole is None or match is None:
        return None
    return {
        'page': page,
        'title': _normal(title['text']),
        'units': 'mm',
        'fields': fields,
        'holePattern': {
            'count': int(match[1]), 'diameter': float(match[2]), 'text': hole['text'],
            **({'originRatio': hole['originRatio']} if hole.get('originRatio') else {}),
        },
    }


def _page_tokens(page: PageObject) -> list[dict]:
    tokens: list[dict] = []

    def visit(text, cm, tm, _font, _size):
        origin = _origin(page, cm, tm)
        for value in str(text).splitlines():
            if value.strip():
                tokens.append({'text': value.strip(), 'x': tm[4], 'y': tm[5],
                               **({'originRatio': origin} if origin else {})})

    page.extract_text(visitor_text=visit)
    return tokens


def valve_dimension_table(path: Path) -> dict | None:
    """Return the first complete valve dimension table found in a PDF."""
    if not path.is_file() or path.stat().st_size > MAX_FILE_BYTES:
        raise ValueError('PDF file is unavailable or exceeds the size limit')
    with path.open('rb') as source:
        reader = PdfReader(source)
        if not reader.pages or len(reader.pages) > MAX_PAGES:
            raise ValueError('PDF page count is outside the supported range')
        for page_number, page in enumerate(reader.pages, start=1):
            result = parse_valve_dimension_table(_page_tokens(page), page_number)
            if result:
                return result
    return None
