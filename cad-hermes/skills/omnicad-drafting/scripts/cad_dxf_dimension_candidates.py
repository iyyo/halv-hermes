"""Locate printed dimension evidence on the model-space page rendered by cad_pdf."""

from itertools import islice
from math import isfinite
from pathlib import Path
import re
from tempfile import TemporaryDirectory

from ezdxf import bbox
from ezdxf.document import Drawing
from ezdxf.fonts import fonts
from ezdxf.math import BoundingBox2d, Matrix44, Vec3
from ezdxf.tools.text_size import get_font_name

from cad_dwg_precision import precision_review, read_source
from cad_dxf_dimension_bounds import DimensionInk, dimension_text
from cad_dxf_dimension_limits import MAGNITUDE, ScaledView, override_conflict, scaled_views, toleranced_nominal
from cad_dxf_table_overlays import table_cell, table_order
from cad_external_views import _unclipped, _visible
from cad_pdf_part_evidence import _candidate, _headings
from cad_precision_callouts import MAX_TEXTS
from cad_source_dxf_position import FrameScan
from cad_valve_table import FIELDS
from deliver_drawing import read_dwg


Bounds = tuple[float, float, float, float]
_NUMBER = rf'[+-]?{MAGNITUDE}'
_PCD = re.compile(
    rf'(?:(D1)\s*/\s*)?PCD\s*[:：=]?\s*[Ø⌀∅Φφ]?\s*({MAGNITUDE})\s*(?:mm)?', re.I)
_LABEL = re.compile(
    r'(?:(?P<field>DN|D[12]?|L2?|b|f)(?:\s*[:：=]\s*|\s+)'
    r'|(?P<symbol>[Ø⌀∅ΦφR])\s*)?'
    rf'(?P<number>{_NUMBER})\s*(?P<unit>mm|°)?')
_HOLES = re.compile(r'([1-9][0-9]*)\s*[-×xX]\s*[Ø⌀∅Φφ]\s*([0-9]+(?:\.[0-9]+)?)')
_BOM_LAYER = re.compile(r'BOM|PARTS?[_ -]?LIST|明细|零件表|序号|材料', re.I)


def _page_bounds(doc: Drawing, sheet: Bounds | None) -> Bounds | None:
    if sheet is not None:
        left, bottom, right, top = sheet
        if not all(map(isfinite, sheet)) or left >= right or bottom >= top:
            raise ValueError('图纸预览范围无效')
        return sheet
    box = bbox.extents(doc.modelspace())
    if not box.has_data:
        return None
    # cad_pdf.render_pdf fits A4 first, then Matplotlib centers equal axes on 11.69 × 8.27 in.
    dx, dy = box.size.x, box.size.y
    padding = 2 * max(dx, dy) * 0.035
    width = max(dx + padding, (dy + padding) * 297 / 210)
    height = width * 8.27 / 11.69
    if not isfinite(width) or width <= 0:
        return None
    x, y, _ = box.center
    return x - width / 2, y - height / 2, x + width / 2, y + height / 2


def _reading(text: str, *, native: bool = False, include_tolerances: bool = False) -> dict | None:
    if len(text) > 160:
        return None
    result = {}
    unit = None
    if include_tolerances and (parts := toleranced_nominal(text)):
        text, unit = parts
        result['hasTolerance'] = True
    # Require the entire label so a hole-group note cannot repeat its dimensions.
    if pitch := _PCD.fullmatch(text):
        value = float(pitch[2].replace(',', '.'))
        if unit == '°' or value <= 0 or len(text.splitlines()) != 1:
            return None
        return {**result, 'field': 'D1' if pitch[1] else 'PCD', 'value': value}
    holes = _HOLES.fullmatch(text)
    if holes:
        if unit == '°':
            return None
        return {**result, 'count': int(holes[1]), 'value': float(holes[2])}
    match = _LABEL.fullmatch(text)
    if not match or not (native or match['symbol'] or match['field'] or match['unit'] or unit):
        return None
    if unit == '°' and (match['symbol'] or match['field']):
        return None
    result['value'] = float(match['number'].replace(',', '.'))
    if match['field']:
        result['field'] = match['field']
    return result


def _tokens(doc, layout):
    for entity in layout.query('TEXT MTEXT'):
        if not _visible(doc, entity) or not entity.dxf.hasattr('insert'):
            continue
        text = entity.plain_text().strip()
        if not text or len(text) > 160:
            continue
        box = bbox.extents([entity])
        if not box.has_data:
            continue
        height = entity.dxf.char_height if entity.dxftype() == 'MTEXT' else entity.dxf.height
        point = box.center
        if height > 0 and all(map(isfinite, point)):
            yield {'entity': entity, 'text': text, 'height': height, 'point': point,
                   'x': point.x, 'y': point.y, 'box': box}


def _bom_handles(tokens: list[dict]) -> set[str]:
    headings = _headings(tokens)
    if not headings:
        return set()
    headers, column, row, _ = headings
    span = abs(headers['name'][column] - headers['material'][column])
    columns = [header[column] for header in headers.values()]
    serials = [t[row] for t in tokens if t['text'].isdigit()
               and abs(t[column] - headers['serial'][column]) < span / 4]
    # A separate dimension table can share the serial column's x coordinate.
    baseline = headers['name'][row]
    gap = 4 * headers['serial']['height']
    low = high = baseline
    for position in sorted(serials, key=lambda value: abs(value - baseline)):
        if low - gap <= position <= high + gap:
            low, high = min(low, position), max(high, position)
    return {t['entity'].dxf.handle for t in tokens
            if min(columns) - span / 2 <= t[column] <= max(columns) + span / 2
            and low - t['height'] <= t[row] <= high + t['height']}


def _table_cells(tokens: list[dict], include_tolerances: bool) -> tuple[dict[str, dict | None], bool]:
    """Return claimed handles and whether a validated table lost an ambiguous column."""
    titles = [t for t in tokens if '主要外形尺寸' in t['text']]
    if len(titles) != 1:
        return {}, False
    title, = titles
    height = title['height']
    headers = {}
    for token in tokens:
        if not height < title['y'] - token['y'] < 4 * height:
            continue
        name = re.sub(r'Z-[Ø⌀∅Φφ]d', 'Z-d', token['text'])
        if name in FIELDS or name == 'Z-d':
            if name in headers:
                return {}, False
            headers[name] = token
    if not all(name in headers for name in FIELDS):
        return {}, False
    columns = sorted(t['x'] for t in headers.values())
    if not columns[0] - height <= title['x'] <= columns[-1] + height:
        return {}, False
    if any(right - left < 2 * height for left, right in zip(columns, columns[1:])):
        return {}, False
    baseline = headers['DN']['y']
    cells = {}
    row = []
    for name, header in headers.items():
        if abs(header['y'] - baseline) > height / 2:
            return {}, False
        nearby = [t for t in tokens if abs(t['x'] - header['x']) < height
                  and height < baseline - t['y'] < 4 * height]
        if len(nearby) > 1:
            # Claimed handles must not resurface as standalone diameter or hole notes.
            cells.update((t['entity'].dxf.handle, None) for t in nearby)
        match = table_cell(name, nearby, include_tolerances, _reading)
        if match:
            cell, reading = match
            cells[cell['entity'].dxf.handle] = reading
            row.append(cell['y'])
        elif len(nearby) <= 1:
            return {}, False
    if row and max(row) - min(row) > height / 2:
        return {}, False
    # Matching overlays contribute one position, conflicting overlays contribute none.
    return cells, len(row) < len(headers)


def _text_readings(token: dict, include_tolerances: bool):
    entity, text, center = token['entity'], token['text'], token['point']
    if reading := _reading(text, include_tolerances=include_tolerances):
        needs_bounds = reading.get('hasTolerance') or 'PCD' in text.upper()
        yield text, center, reading, token['box'] if needs_bounds else None
        return
    # A connection note may contain several labels in one TEXT. Only split a full
    # run of marked dimensions, and measure each run with the entity's own font.
    if entity.dxftype() != 'TEXT' or '  ' not in text or entity.dxf.halign > 2:
        return
    parts = list(re.finditer(r'\S+(?: \S+)*', text))
    readings = [_reading(part[0], include_tolerances=include_tolerances) for part in parts]
    if not all(readings) or entity.is_backward or not entity.dxf.extrusion.isclose((0, 0, 1)):
        return
    font = fonts.make_font(get_font_name(entity), entity.dxf.height, entity.dxf.width)
    length = font.text_width(text)
    for part, reading in zip(parts, readings):
        offset = (font.text_width(text[:part.start()]) + font.text_width(text[:part.end()]) - length) / 2
        yield part[0], center + Vec3.from_deg_angle(entity.dxf.rotation, offset), reading


def _native_label(doc, dimension, row, include_tolerances: bool, views: list[ScaledView]):
    if dimension.dxf.text == ' ' or dimension.dxf.text_midpoint is None or len(row['labels']) != 1:
        return None
    label, = row['labels']
    printed = doc.entitydb.get(label['handle'])
    if not _visible(doc, printed):
        return None
    if include_tolerances:
        if _BOM_LAYER.search(dimension.dxf.layer) or _BOM_LAYER.search(printed.dxf.layer):
            return None
        # precision_review caps its label preview at 160 characters. A note may follow it.
        if len(label['text']) == 160 and len(printed.plain_text().strip()) > 160:
            return None
    reading = _reading(label['text'], native=True, include_tolerances=include_tolerances)
    if not reading and include_tolerances:
        from cad_dxf_native_labels import qualified_reading
        reading = qualified_reading(label['text'])
    if not reading:
        return None
    if include_tolerances and not reading.get('reference'):
        if conflict := override_conflict(dimension, row, reading['value'], views):
            reading['overrideConflict'] = conflict
    if (item := dimension_text(dimension)) is None:
        return None
    box = bbox.extents([item])
    if not box.has_data:
        return None
    reading.update(labelHandle=label['handle'], definitionMeasurement=row['definitionMeasurement'])
    return label['text'], box.center, reading, box, item


def _label_bounds(model: BoundingBox2d, sheet: Bounds) -> dict[str, float] | None:
    left, bottom, right, top = sheet
    width, height = right - left, top - bottom
    x0, x1 = (model.extmin.x - left) / width, (model.extmax.x - left) / width
    y0, y1 = (top - model.extmax.y) / height, (top - model.extmin.y) / height
    if not all(map(isfinite, (x0, y0, x1, y1))):
        return None
    x0, y0 = max(0.0, x0), max(0.0, y0)
    x1, y1 = min(1.0, x1), min(1.0, y1)
    if x0 >= x1 or y0 >= y1:
        return None
    return {'left': x0, 'top': y0, 'right': x1, 'bottom': y1}


def dimension_candidates(doc: Drawing, *, sheet: Bounds | None = None, include_bounds: bool = False,
                         include_tolerances: bool = False, review: dict | None = None,
                         frame_scan: FrameScan | None = None) -> dict:
    """Locate readings on render_pdf bounds with top-left originRatio and optional glyph bounds.
    include_tolerances admits explicit deviations and reports linear override conflicts.
    A supplied review must belong to this drawing. frame_scan reuses this pass for leaders.
    The native count includes suppressed dimensions and is a lower bound on traversal limits.
    """
    review = precision_review(doc) if review is None else review
    candidates = []
    result = {'nativeDimensionCount': len(review['dimensions']), 'candidates': candidates,
              'incomplete': review['incomplete']}
    if review['incomplete']:
        return result
    # ezdxf cannot compute the same automatic extents if a suppressed DIMENSION
    # carries a null text midpoint. Keep the count without guessing a page frame.
    if sheet is None and any(doc.entitydb[row['handle']].dxf.text_midpoint is None
                             for row in review['dimensions']):
        result['incomplete'] = True
        return result
    bounds = _page_bounds(doc, sheet)
    if bounds is None:
        return result
    left, bottom, right, top = bounds
    spaces = {(): (doc.modelspace(), Matrix44())}
    for ref in review['inserts']:
        path = tuple(ref['path'])
        if _unclipped(doc, path):
            spaces[path] = (doc.blocks.get(ref['name']), Matrix44(ref['localToModel']))

    ink = DimensionInk(doc) if include_bounds else None

    def add(source, path, entity, text, center, reading, box=None, label_entity=None):
        transform = spaces[path][1]
        x, y, _ = transform.transform(center)
        if left <= x <= right and bottom <= y <= top:
            ratio = [(x - left) / (right - left), (top - y) / (top - bottom)]
            item = _candidate(1, source=source, handle=entity.dxf.handle, insertPath=list(path),
                              text=text, originRatio=ratio, **reading)
            if ink is not None and box is not None:
                model = BoundingBox2d(transform.transform_vertices(box.cube_vertices()))
                target = entity if path or label_entity is None else label_entity
                measured = ink.measure(target, transform if path else None)
                # A reflected dimension can project a disjoint label. Never span the
                # sheet to join it to the original anchor used by saved drafts.
                if measured is not None and model.has_overlap(measured):
                    measured.extend([(x, y)])
                    model = measured
                if projected := _label_bounds(model, bounds):
                    item['bounds'] = projected
            candidates.append(item)

    views = scaled_views(spaces) if include_tolerances and review['dimensions'] else []
    for row in review['dimensions']:
        path = tuple(row['insertPath'])
        dimension = doc.entitydb[row['handle']]
        if path in spaces and _visible(doc, dimension):
            if label := _native_label(doc, dimension, row, include_tolerances, views):
                add('dimension', path, dimension, *label)

    from cad_dxf_dimension_frames import dimension_frames

    remaining = MAX_TEXTS
    for path, (layout, transform) in spaces.items():
        tokens = list(islice(_tokens(doc, layout), remaining + 1))
        remaining -= len(tokens)
        if remaining < 0:
            result['incomplete'] = True
            break
        excluded = _bom_handles(tokens)
        frames = dimension_frames(layout, tokens)
        if frame_scan is not None:
            frame_scan.record(path, transform, tokens, frames)
        cells, table_incomplete = _table_cells(tokens, include_tolerances)
        result['incomplete'] = result['incomplete'] or table_incomplete
        for token in table_order(tokens, cells):
            entity = token['entity']
            handle = entity.dxf.handle
            if handle in excluded or _BOM_LAYER.search(entity.dxf.layer):
                continue
            if handle in frames:
                frame = frames[handle]
                if frame and (item := frame.candidate(handle, path, transform, bounds)):
                    if include_bounds and (projected := _label_bounds(frame.model_box(transform), bounds)):
                        item['bounds'] = projected
                    candidates.append(item)
            elif handle in cells:
                if cells[handle] is not None:
                    add('table', path, entity, token['text'], token['point'], cells[handle], token['box'])
            else:
                for label in _text_readings(token, include_tolerances):
                    add('text', path, entity, *label)
    if frame_scan is not None and remaining >= 0:
        frame_scan.bounds = bounds
    return result


def inspect_drawing(path: Path, *, sheet: Bounds | None = None) -> dict:
    """Read one DWG or DXF through the precision pipeline and bind results to its bytes."""
    with TemporaryDirectory(prefix='halv-dimensions-') as folder:
        doc, digest = read_source(path, Path(folder), read_dwg)
        return {'sourceSha256': digest, **dimension_candidates(doc, sheet=sheet)}
