"""Resolve overprinted DWG/DXF cells against their dimension table column."""

from collections.abc import Callable, Iterator

from cad_dxf_dimension_limits import toleranced_nominal
from cad_valve_table import FIELDS, HOLE_PATTERN, NUMBER


def table_order(tokens: list[dict], cells: dict) -> Iterator[dict]:
    """Number cells in local column order even if one was redrawn after the rest."""
    if not cells:
        yield from tokens
        return
    selected = [token for token in tokens if token['entity'].dxf.handle in cells]
    ordered = iter(sorted(selected, key=lambda token: token['x']))
    for token in tokens:
        yield next(ordered) if token['entity'].dxf.handle in cells else token


def nominal_key(row: dict) -> tuple:
    # A table can summarize its own insert, but sibling views need independent review.
    field = row.get('field')
    if not field and 'count' in row:
        field = 'Z-d'
    return tuple(row['insertPath']), field, row['value'], row.get('count')


def balloon_order(evidence: dict, selected: list[dict]) -> list[dict]:
    """Use one complete table's local column order, keeping the selected evidence."""
    if evidence['incomplete'] or {row['source'] for row in selected} != {'dimension', 'table'}:
        return selected
    rows = evidence['candidates']
    cells = [row for row in rows if row['source'] == 'table']
    fields = {*FIELDS, 'Z-d'}
    if len(cells) != len(fields) or {cell['field'] for cell in cells} != fields:
        return selected
    if len({tuple(cell['insertPath']) for cell in cells}) != 1:
        return selected
    # Coincident native labels may have collapsed to one printed position.
    native = [row for row in rows if row['source'] == 'dimension']
    if len(native) != sum(row['source'] == 'dimension' for row in selected):
        return selected
    if any(row.get('definitionMeasurement') is None for row in native):
        return selected
    if any(row.get('overrideConflict') or row.get('reference') or row.get('hasTolerance')
           for row in cells + native):
        return selected

    columns = [nominal_key(cell) for cell in cells if cell['field'] != 'DN']
    by_key = {nominal_key(row): row for row in selected}
    if len(selected) != len(columns) or by_key.keys() != set(columns):
        return selected
    return [by_key[key] for key in columns]


def _cell_reading(name: str, text: str, include_tolerances: bool) -> dict | None:
    parts = toleranced_nominal(text) if include_tolerances else None
    if parts:
        text, unit = parts
        if unit == '°':
            return None
    if name == 'Z-d':
        holes = HOLE_PATTERN.fullmatch(text.replace('∅', 'Ø'))
        if not holes or int(holes[1]) <= 0:
            return None
        reading = {'field': name, 'count': int(holes[1]), 'value': float(holes[2])}
    elif NUMBER.fullmatch(text):
        reading = {'field': name, 'value': float(text)}
    else:
        return None
    if parts:
        reading['hasTolerance'] = True
    return reading


def table_cell(name: str, tokens: list[dict], include_tolerances: bool,
               read_label: Callable[[str], dict | None]) -> tuple[dict, dict] | None:
    """Keep the original cell if every overlay agrees at the same local anchor."""
    for cell in tokens:
        reading = _cell_reading(name, cell['text'], include_tolerances)
        if reading:
            break
    else:
        return None

    for token in tokens:
        if not cell['point'].isclose(token['point'], rel_tol=0, abs_tol=1e-7):
            return None
        text = token['text']
        if text == cell['text']:
            continue
        # A nominal match cannot establish identical units or deviations.
        if reading.get('hasTolerance') or text.endswith(('mm', '°')):
            return None
        other = _cell_reading(name, text, include_tolerances) or read_label(text)
        if other and 'count' in other:
            other['field'] = 'Z-d'
        if other != reading:
            return None
    return cell, reading
