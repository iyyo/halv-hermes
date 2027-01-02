"""Attach measured PDF glyph bounds to the values of a parsed valve table."""

import re

from pypdf import PageObject
from pypdf.errors import PyPdfError

from cad_pdf_dimension_text import DIAMETER
from cad_valve_table import point_origin_ratio


def _hole_bounds(geometry, item, symbols):
    # Some exports draw the diameter sign after the digits in a separate Tj.
    # TextBounds accepts it only between the matching glyphs on this baseline.
    count, separator, diameter = item['text'].partition('-')
    if not separator or re.search(DIAMETER, diameter):
        return None
    for symbol in symbols:
        text = f'{count}-{symbol}{diameter}'
        box = geometry.bounds({**item, 'text': text})
        if box:
            return box
    return None


def table_bounds(page: PageObject, number: int, tokens: list[dict], table: dict | None) -> None:
    """Add optional [left, top, width, height] ratios in rotated crop space in place."""
    if not table or number < 1 or table.get('page') != number:
        return

    # The balloon reader's PDF helpers also depend on the evidence reader.
    from cad_source_pdf_bounds import TextBounds

    hole = table['holePattern']
    rows = [*table['fields'], hole]
    origins = {tuple(row['originRatio']) for row in rows if row.get('originRatio')}
    if not origins:
        return

    sources = {}
    symbols = set()
    for token in tokens:
        if token.get('page') != number or not token.get('originRatio'):
            continue
        text = token['text']
        if re.fullmatch(DIAMETER, text):
            symbols.add(text)
        origin = tuple(token['originRatio'])
        if origin not in origins or 'x' not in token or 'y' not in token:
            continue
        if origin != tuple(point_origin_ratio(page, token['x'], token['y']) or ()):
            continue
        # Do not let a later overprint at the same origin select the box.
        sources[origin] = text if origin not in sources else None

    targets = []
    for row in rows:
        origin = row.get('originRatio')
        if origin and sources.get(tuple(origin)) == row['text']:
            targets.append((row, {'text': row['text'], 'x': origin[0], 'y': origin[1]}))
    if not targets:
        return

    geometry = TextBounds(page)

    def visit(text, _cm, _tm, font, size):
        geometry.visit(text, font, size)

    try:
        page.extract_text(visitor_operand_before=geometry.before, visitor_text=visit)
    except (PyPdfError, OSError, LookupError, TypeError, ValueError, ArithmeticError,
            RecursionError, NotImplementedError, AttributeError):
        return

    for row, item in targets:
        box = geometry.bounds(item)
        if not box and row is hole:
            box = _hole_bounds(geometry, item, symbols)
        if box:
            left, top = box['left'], box['top']
            row['bboxRatio'] = [left, top, box['right'] - left, box['bottom'] - top]
