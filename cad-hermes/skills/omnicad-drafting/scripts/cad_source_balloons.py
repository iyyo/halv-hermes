"""Read one verified attachment. All positions are ratios of the displayed page."""

from base64 import b64decode, b64encode
from collections import Counter
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import re
import sys
from tempfile import TemporaryDirectory


_VALUE = r'(?:[0-9]{1,12}(?:\.[0-9]{1,12})?|\.[0-9]{1,12})'
_SIZE = rf'{_VALUE}\s*(?:mm|°|[μµ]m)?'
_DEVIATIONS = rf'(?:±\s*{_SIZE}|[+−-]\s*{_SIZE}\s*/\s*[+−-]\s*{_SIZE})'
_SHX_DIMENSION = re.compile(
    rf'(?:(?:(?:D1\s*/\s*PCD|D[12]?|L2?|b|f)\s+|[1-9][0-9]*\s*[xX×-]\s*[Ø∅⌀]|[RØ∅⌀])'
    rf'\s*{_SIZE}(?:\s*{_DEVIATIONS})?|{_VALUE}\s*(?:°|mm)(?:\s*{_DEVIATIONS})?|{_VALUE}\s*{_DEVIATIONS})')
_SHX_SYMBOLS = {'c': 'Ø', 'p': '±', 'd': '°'}


def _shx_dimensions(page) -> list[dict]:
    """Use AutoCAD's text rectangles on path-only sheets, ignoring arbitrary PDF comments."""
    from cad_stroke_dimensions import shx_bounds, shx_strokes
    from cad_valve_table import point_origin_ratio

    items = []
    strokes = None
    for ref in page.annotations or []:
        annotation = ref.get_object()
        if annotation.get('/T') != 'AutoCAD SHX Text' or annotation.get('/Subtype') != '/Square':
            continue
        text = re.sub(r'%%([cpd])', lambda match: _SHX_SYMBOLS[match[1].lower()],
                      str(annotation.get('/Contents', '')), flags=re.I).strip()
        rect = annotation.get('/Rect')
        if not text or len(text) > 512 or not isinstance(rect, list) or len(rect) != 4:
            continue
        spans = list(re.finditer(r'\S+(?: \S+)*', text))
        if not spans or not all(len(span[0]) <= 160 and _SHX_DIMENSION.fullmatch(span[0]) for span in spans):
            continue
        x1, y1, x2, y2 = map(float, rect)
        if x1 == x2 or y1 == y2:
            continue
        if strokes is None:
            strokes = shx_strokes(page)
        boxes = shx_bounds(page, (x1, y1, x2, y2), [span[0] for span in spans], strokes)
        for span, box in zip(spans, boxes, strict=True):
            # Preserve the saved draft's proportional origin even when it differs from the ink center.
            fraction = (span.start() + span.end()) / (2 * len(text))
            x, y = (x1 + x2) / 2, (y1 + y2) / 2
            if abs(x2 - x1) >= abs(y2 - y1):
                x = min(x1, x2) + abs(x2 - x1) * fraction
            else:
                y = min(y1, y2) + abs(y2 - y1) * fraction
            origin = point_origin_ratio(page, x, y)
            if origin:
                item = {'text': span[0], 'x': origin[0], 'y': origin[1]}
                if box:
                    item['bounds'] = box
                items.append(item)
    return items


def _paints_image(page, contents) -> bool:
    """Check drawn images, including nested forms, without decoding PDF image streams."""
    from pypdf.generic import ContentStream
    from cad_pdf_evidence import MAX_CONTENT_BYTES

    seen = set()
    remaining = MAX_CONTENT_BYTES

    def inspect(stream, resources, depth):
        nonlocal remaining
        objects = resources['/XObject'] if '/XObject' in resources else {}
        for operands, operator in stream.operations:
            if operator == b'INLINE IMAGE':
                return True
            if operator != b'Do' or not operands or operands[0] not in objects:
                continue
            obj = objects[operands[0]]
            if obj.get('/Subtype') == '/Image':
                return True
            if obj.get('/Subtype') != '/Form' or depth >= 8 or id(obj) in seen:
                continue
            seen.add(id(obj))
            remaining -= len(obj.get_data())
            if remaining < 0:
                return False
            nested = obj['/Resources'] if '/Resources' in obj else resources
            if inspect(ContentStream(obj, page.pdf), nested, depth + 1):
                return True
        return False

    return inspect(contents, page['/Resources'] if '/Resources' in page else {}, 0)


def _pdf(path: Path, digest: str, number: int) -> dict:
    from pypdf import PdfReader

    from cad_pdf_evidence import MAX_CONTENT_BYTES, MAX_FILE_BYTES, MAX_PAGES, MAX_TEXT_CHARS
    from cad_pdf_part_evidence import page_part_evidence
    from cad_source_pdf_bounds import TextBounds, text_extraction_page
    from cad_source_pdf_holes import pdf_hole_rings
    from cad_pdf_outline_dimensions import outline_source
    from cad_stroke_dimensions import stroke_dimensions
    from cad_valve_connection_pdf import _multiply
    from cad_valve_table import page_text_tokens, point_origin_ratio

    with path.open('rb') as stream:
        data = stream.read(MAX_FILE_BYTES + 1)
    if len(data) > MAX_FILE_BYTES or sha256(data).hexdigest() != digest:
        raise ValueError('Invalid PDF attachment')
    reader = PdfReader(BytesIO(data))
    if not 1 <= number <= len(reader.pages):
        raise ValueError('Invalid page')
    page = reader.pages[number - 1]
    contents = page.get_contents()
    content_data = contents.get_data() if contents is not None else b''
    if len(content_data) > MAX_CONTENT_BYTES:
        raise ValueError('Oversized PDF page')
    text_page = text_extraction_page(page, contents)
    items = _shx_dimensions(page)
    directions = Counter()
    geometry = TextBounds(page)
    printed, overprints = {}, {}

    def orient(text, cm, tm, font, size):
        a, b, _, _, x, y = _multiply(cm, tm)
        value = text.strip()
        directions[b < -abs(a)] += len(value)
        # TextBounds keeps the last fragment at an origin. Measure the earlier ink before replacement.
        if value and font and font.get('/Encoding') == '/Identity-H':
            prior = printed.get((x, y))
            if prior and prior != value and (origin := point_origin_ratio(page, x, y)):
                box = geometry.bounds({'text': prior, 'x': origin[0], 'y': origin[1]})
                if box:
                    overprints[prior, *origin] = box
            printed[x, y] = value
        geometry.visit(text, font, size)

    text = text_page.extract_text(visitor_text=orient, visitor_operand_before=geometry.before)
    has_text = bool(text.strip())
    sideways = has_text and directions[True] > max(10, directions[False] * 2)
    dimension_report = {}
    if has_text:
        from cad_pdf_dimension_candidates import dimension_candidates
        for row in dimension_candidates(text_page, report=dimension_report, content_data=content_data):
            field = row.get('field')
            if field != 'DN':
                label = f"{field} {row['text']}" if field else row['text']
                item = {**row, 'text': label}
                bounds = geometry.bounds(row)
                if not bounds and field:
                    bounds = overprints.get((row['text'], row['x'], row['y']))
                if bounds:
                    item['bounds'] = bounds
                items.append(item)
    method = 'text' if has_text or items else 'stroke'
    if not items and contents is not None:
        items = stroke_dimensions(page, include_bounds=True)
        if items:
            sideways = len(items) >= 3 and abs(items[-1]['x'] - items[0]['x']) < .01 and items[-1]['y'] > items[0]['y']
            method = 'stroke'
        elif _paints_image(page, contents):
            method, sideways = 'scan', False
        elif not has_text:
            page, items = outline_source(page, contents, dimension_report)
    result = {'method': method, 'pages': len(reader.pages), 'items': items, **dimension_report,
              'sideways': sideways and not page.rotation and page.cropbox.height > page.cropbox.width}
    # CAD exports can paint 序 and 号 separately. Only tokenize plausible assembly pages.
    if (result['pages'] <= MAX_PAGES and len(text) <= MAX_TEXT_CHARS
            and '序' in text and '号' in text and re.search(r'名\s*称', text) and re.search(r'材\s*料', text)):
        _, tokens = page_text_tokens(text_page, number)
        parts, _ = page_part_evidence(page, reader, number, tokens)
        if parts:
            result['partEvidence'] = parts
    if method == 'scan':
        from cad_source_scan_labels import native_raster
        if (image := native_raster(page, contents)) is not None:
            _scan_text(image, result)
    if contents is not None and (rings := pdf_hole_rings(page)):
        result['holeRings'] = rings
    return result


def _cad(path: Path, digest: str) -> dict:
    from PIL import Image
    from cad_dwg_precision import read_source
    from cad_dxf_dimension_candidates import dimension_candidates
    from cad_dxf_part_evidence import dxf_part_evidence
    from cad_dxf_table_overlays import balloon_order, nominal_key
    from cad_source_dxf_holes import dxf_hole_rings
    from cad_source_dxf_position import position_groups
    from cad_pdf import render_pdf
    from deliver_drawing import read_dwg, chinese_font_path, cad_symbol_font_path

    with TemporaryDirectory(prefix='halv-balloon-') as temp:
        doc, _ = read_source(path, Path(temp), read_dwg, digest)
        raster = Path(temp) / 'model.png'
        render_pdf(doc, raster, (chinese_font_path(), cad_symbol_font_path()), None)
        evidence = dimension_candidates(doc, include_bounds=True, include_tolerances=True)
        parts = dxf_part_evidence(doc)
        rings = dxf_hole_rings(doc)
        with Image.open(raster) as image:
            image.thumbnail((2400, 2400))
            output = BytesIO()
            image.convert('RGB').save(output, format='PNG')
            background = {'data': b64encode(output.getvalue()).decode('ascii'),
                          'width': image.width, 'height': image.height}

    table = {nominal_key(row) for row in evidence['candidates'] if row['source'] == 'table'}
    native = {nominal_key(row) for row in evidence['candidates']
              if row['source'] == 'dimension' and row.get('field') and not row.get('overrideConflict')}
    # Only a single note repeating multiple table fields is a summary.
    note_fields = {}
    for row in evidence['candidates']:
        if row['source'] == 'text' and (key := nominal_key(row)) in table:
            note = tuple(row['insertPath']), row['handle']
            note_fields.setdefault(note, set()).add(key)

    printed = set()
    selected = []
    conflicts = []
    for row in evidence['candidates']:
        field = row.get('field')
        x, y = row['originRatio']
        if conflict := row.get('overrideConflict'):
            conflicts.append({'x': x, 'y': y, 'handle': row['handle'], **conflict})
        if field == 'DN':
            continue
        # A matching nominal alone cannot suppress explicit limits on another view.
        if not row.get('hasTolerance'):
            key = nominal_key(row)
            if row['source'] == 'table' and key in native:
                continue
            if row['source'] == 'text' and key in table:
                note = tuple(row['insertPath']), row['handle']
                if len(note_fields[note]) > 1:
                    continue
            # Native labels arrive first. Collapse overprinted aliases at the same page anchor.
            if field or 'count' in row:
                unit = re.search(r'(mm|°)$', row['text'])
                position = key, round(x, 5), round(y, 5), unit[0] if unit else None
                if position in printed:
                    continue
                printed.add(position)
        selected.append(row)

    items = []
    for row in balloon_order(evidence, selected):
        x, y = row['originRatio']
        label = f"{row['field']} {row['text']}" if row['source'] == 'table' else row['text']
        item = {'x': x, 'y': y, 'text': label}
        if 'bounds' in row:
            item['bounds'] = row['bounds']
        items.append(item)
    result = {'method': 'cad', 'pages': 1, 'items': items, 'image': background,
              'incomplete': evidence['incomplete'] or len(conflicts) > 200}
    if conflicts:
        result['overrides'] = conflicts[:200]
    if parts:
        result['partEvidence'] = parts
    if rings:
        result['holeRings'] = rings
    if groups := position_groups(doc, items):
        result['positionGroups'] = groups
    return result


def read_page(path: Path, digest: str, number: int) -> dict:
    """Return draft labels and source evidence, without turning text into tolerances."""
    if path.suffix.lower() == '.pdf':
        result = _pdf(path, digest, number)
    elif path.suffix.lower() in ('.dwg', '.dxf') and number == 1:
        result = _cad(path, digest)
    elif path.suffix.lower() in ('.jpg', '.jpeg', '.png') and number == 1:
        from cad_source_photo import read_photo
        from PIL import Image
        result = {'method': 'scan', 'pages': 1, 'items': []}
        png, photo = read_photo(path, digest, result)
        with Image.open(BytesIO(png)) as image:
            background = {'data': b64encode(png).decode('ascii'), 'width': image.width, 'height': image.height}
        result.update(image=background, photo=photo)
    else:
        raise ValueError('Invalid source')
    seen = set()
    items = []
    for item in result['items']:
        key = item['text'].strip(), round(item['x'], 5), round(item['y'], 5)
        if key in seen or not key[0] or re.fullmatch(r'DN\s*[0-9]+', key[0], re.I):
            continue
        seen.add(key)
        entry = {'text': key[0], 'x': item['x'], 'y': item['y']}
        if 'bounds' in item:
            entry['bounds'] = item['bounds']
        items.append(entry)
    result['items'] = items[:200]
    result['incomplete'] = result.get('incomplete', False) or len(items) > 200
    return result


def _scan_text(gray, report: dict) -> None:
    from cad_source_scan_labels import scan_labels
    from cad_source_scan_table import scan_table
    if not report.get('table') and (table := scan_table(gray)):
        report['table'] = table
    if not report.get('labels') and (labels := scan_labels(gray)):
        report['labels'] = labels


def preview_evidence(png: str, report: dict) -> None:
    """Use the same rendered pixels for the ink mask and scanned hole candidates."""
    from PIL import Image

    with Image.open(BytesIO(b64decode(png, validate=True))) as image:
        if image.format != 'PNG' or max(image.size) > 2400:
            raise ValueError('Invalid preview')
        gray = image.convert('L')
        if report['method'] == 'scan':
            from cad_source_scan_holes import scan_hole_rings
            if not report.get('holeRings') and (rings := scan_hole_rings(gray)):
                report['holeRings'] = rings
            _scan_text(gray, report)
        if report.get('sideways'):
            gray = gray.transpose(Image.Transpose.ROTATE_90)
        preview = gray.resize((256, 256), Image.Resampling.BOX)
        report['ink'] = ''.join('1' if value < 251 else '0' for value in preview.tobytes())


if __name__ == '__main__':
    request = json.loads(sys.stdin.buffer.read())
    report = read_page(Path(sys.argv[1]), sys.argv[2], request['page'])
    if 'background' in request:
        background = report['image']['data'] if 'image' in report else request['background']
        preview_evidence(background, report)
    print(json.dumps(report))
