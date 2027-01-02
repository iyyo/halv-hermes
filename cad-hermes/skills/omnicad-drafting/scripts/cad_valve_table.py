"""Extract a valve dimension table from a text-bearing PDF without inferring geometry."""

from itertools import pairwise
from pathlib import Path
import re
from unicodedata import normalize

from pypdf import PageObject, PdfReader

from cad_pdf_dimension_text import DIAMETER, reading


MAX_FILE_BYTES = 32 * 1024 * 1024
MAX_PAGES = 50
FIELDS = ('DN', 'L', 'L2', 'D', 'D1', 'D2', 'b', 'f')
_COLUMNS = (*FIELDS, 'Z-d')
_TABLE_TITLE = '主要外形尺寸'
_MM_UNIT = r'(?:单位:?)?(?:mm|毫米)'
_MM_TITLE = re.compile(rf'{_TABLE_TITLE}(?:[、,和及]?连接尺寸)?(?:\({_MM_UNIT}\)|{_MM_UNIT})?')
_HOLE_HEADER = re.compile(rf'Z-{DIAMETER}?d')
NUMBER = re.compile(r'^[-+]?\d+(?:\.\d+)?$')
HOLE_PATTERN = re.compile(r'^(\d+)\s*-\s*(?:[Ø⌀Φφ])?\s*(\d+(?:\.\d+)?)$')


def _normal(text: str) -> str:
    return text.strip().replace('∅', 'Ø').replace('⌀', 'Ø')


def point_origin_ratio(page: PageObject, x: float, y: float) -> list[float] | None:
    """Map a point in PDF user space to the top-left of the rotated crop box."""
    box = page.cropbox
    if box.width <= 0 or box.height <= 0:
        return None
    x = (x - float(box.left)) / float(box.width)
    y = 1 - (y - float(box.bottom)) / float(box.height)
    if not (0 <= x <= 1 and 0 <= y <= 1):
        return None
    return {0: [x, y], 90: [1 - y, x], 180: [1 - x, 1 - y], 270: [y, 1 - x]}.get(page.rotation % 360)


def _origin(page: PageObject, cm: list[float], tm: list[float]) -> list[float] | None:
    return point_origin_ratio(page, tm[4] * cm[0] + tm[5] * cm[2] + cm[4],
                              tm[4] * cm[1] + tm[5] * cm[3] + cm[5])


def _visible_origins(tokens: tuple[dict, ...]) -> bool:
    """Legacy coordinates have no metadata. PDF runs lose their origin outside the crop."""
    if not any('page' in token or 'originRatio' in token for token in tokens):
        return True
    for token in tokens:
        origin = token.get('originRatio')
        if not isinstance(origin, (list, tuple)) or len(origin) != 2:
            return False
        if not all(isinstance(value, (int, float)) and 0 <= value <= 1 for value in origin):
            return False
    return True


def _table_cells(tokens: list[dict], title: dict, column: str, row: str) -> dict | None:
    """Require one header band and one aligned value band in PDF user space."""
    anchors = [t for t in tokens if _normal(t['text']) == 'DN' and abs(t[row] - title[row]) <= 35]
    if len(anchors) != 1:
        return None
    baseline = anchors[0][row]
    headers = {}
    for token in tokens:
        if abs(token[row] - baseline) > 6:
            continue
        name = _normal(token['text'])
        if name == 'Z-' or _HOLE_HEADER.fullmatch(name):
            name = 'Z-d'
        if name not in _COLUMNS:
            continue
        if name in headers:
            return None
        headers[name] = token
    if len(headers) != len(_COLUMNS):
        return None
    baselines = [header[row] for header in headers.values()]
    positions = sorted(header[column] for header in headers.values())
    if max(baselines) - min(baselines) > 6 or not positions[0] - 35 <= title[column] <= positions[-1] + 35:
        return None
    # A second run in the title band can supply a separate, conflicting unit.
    # Require a self-contained title before applying the legacy mm default.
    if abs(title[row] - baseline) > 6 and any(
        token is not title and abs(token[row] - title[row]) <= 3
        and positions[0] - 35 <= token[column] <= positions[-1] + 35
        for token in tokens
    ):
        return None
    radius = min(right - left for left, right in pairwise(positions)) / 2
    if radius <= 0:
        return None
    cells = {}
    for name, header in headers.items():
        # Check competing runs across the column, including those too far off
        # the header to be selected. A separately drawn diameter sign is not a value.
        nearby = [token for token in tokens
                  if token is not title and token is not header
                  and abs(token[column] - header[column]) < radius
                  and abs(header[row] - token[row]) <= 40
                  and not (name == 'Z-d' and _normal(token['text']) == 'Ø')]
        if len(nearby) != 1:
            return None
        cell, = nearby
        if abs(cell[column] - header[column]) > 6 or not reading(cell['text'], name):
            return None
        cells[name] = cell
    values = [cell[row] for cell in cells.values()]
    if max(values) - min(values) > 6:
        return None
    if not (max(values) < min(baselines) or min(values) > max(baselines)):
        return None
    if not _visible_origins((title, *headers.values(), *cells.values())):
        return None
    return cells


def has_multiple_table_titles(tokens: list[dict]) -> bool:
    """A multi-table sheet must not disappear as an empty page during PDF-wide selection."""
    return sum(token['text'].count(_TABLE_TITLE) for token in tokens) > 1


def parse_valve_dimension_table(tokens: list[dict], page: int) -> dict | None:
    """Accept one titled table, printed horizontally or sideways before page rotation."""
    titles = [token for token in tokens if _TABLE_TITLE in token['text']]
    if len(titles) != 1 or has_multiple_table_titles(titles):
        return None
    title, = titles
    # Preserve the printed title. Only normalize full-width punctuation and spacing for validation.
    if not _MM_TITLE.fullmatch(''.join(normalize('NFKC', title['text']).split())):
        return None
    tables = [cells for column, row in (('x', 'y'), ('y', 'x'))
              if (cells := _table_cells(tokens, title, column, row))]
    if len(tables) != 1:
        return None
    cells, = tables

    fields = []
    for name in FIELDS:
        value = cells[name]
        if not NUMBER.fullmatch(value['text']):
            return None
        number = float(value['text'])
        if number <= 0:
            return None
        fields.append({'name': name, 'value': number, 'text': value['text'],
                       **({'originRatio': value['originRatio']} if value.get('originRatio') else {})})

    hole = cells['Z-d']
    match = HOLE_PATTERN.fullmatch(_normal(hole['text']))
    if match is None:
        return None
    count, diameter = int(match[1]), float(match[2])
    if count <= 0 or diameter <= 0:
        return None
    return {
        'page': page,
        'title': _normal(title['text']),
        'units': 'mm',
        'fields': fields,
        'holePattern': {
            'count': count, 'diameter': diameter, 'text': hole['text'],
            **({'originRatio': hole['originRatio']} if hole.get('originRatio') else {}),
        },
    }


def page_text_tokens(page: PageObject, number: int) -> tuple[str, dict[int, dict]]:
    """Index printed runs by their first non-space character in the PDF text stream."""
    tokens = {}
    offset = 0
    chunks = []
    first_show = None

    def before(op, _args, cm, tm):
        nonlocal first_show
        if op == b'BT':
            first_show = None
        elif op in (b'Tj', b'TJ') and first_show is None:
            first_show = (cm[:], tm[:])

    def visit(text, cm, tm, _font, _size):
        nonlocal offset
        if not text:
            return
        chunks.append(text)
        # Some pypdf versions flush the run after ET resets the text matrix.
        if first_show and tm == [1, 0, 0, 1, 0, 0] and text.startswith(' '):
            cm, tm = first_show
        x = tm[4] * cm[0] + tm[5] * cm[2] + cm[4]
        y = tm[4] * cm[1] + tm[5] * cm[3] + cm[5]
        origin = point_origin_ratio(page, x, y)
        for line in text.splitlines(keepends=True):
            if line.strip():
                start = offset + len(line) - len(line.lstrip())
                tokens[start] = {'page': number, 'text': line.strip(), 'x': x, 'y': y,
                                 **({'originRatio': origin} if origin else {})}
            offset += len(line)

    text = page.extract_text(visitor_text=visit, visitor_operand_before=before)
    # Form XObjects may be visited twice. Never use their offsets to identify equal readings.
    if ''.join(chunks) != text:
        tokens = {-index - 1: token for index, token in tokens.items()}
    return text, tokens


def _page_tokens(page: PageObject, number: int = 1) -> list[dict]:
    return list(page_text_tokens(page, number)[1].values())


class ValveTableScan:
    """Collect one unambiguous table, even if another page repeats the same values."""

    def __init__(self):
        self.table = None
        self.ambiguous = False

    def visit(self, page: PageObject, number: int, tokens: list[dict]) -> None:
        if self.ambiguous:
            return
        found = parse_valve_dimension_table(tokens, number)
        if has_multiple_table_titles(tokens) or (found and self.table):
            self.ambiguous = True
            self.table = None
        elif found:
            from cad_valve_table_bounds import table_bounds

            table_bounds(page, number, tokens, found)
            self.table = found


def valve_dimension_table(path: Path) -> dict | None:
    """Return a complete valve dimension table only when unique across the PDF."""
    if not path.is_file() or path.stat().st_size > MAX_FILE_BYTES:
        raise ValueError('PDF file is unavailable or exceeds the size limit')
    with path.open('rb') as source:
        reader = PdfReader(source)
        if not reader.pages or len(reader.pages) > MAX_PAGES:
            raise ValueError('PDF page count is outside the supported range')
        scan = ValveTableScan()
        for page_number, page in enumerate(reader.pages, start=1):
            scan.visit(page, page_number, _page_tokens(page, page_number))
            if scan.ambiguous:
                return None
    return scan.table
