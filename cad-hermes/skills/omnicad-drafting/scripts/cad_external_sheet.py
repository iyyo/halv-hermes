"""从已核对的 DWG 或 DXF 投影生成独立的检验气泡草稿。"""

from collections import defaultdict
from decimal import Decimal, localcontext
import json
from pathlib import Path
import re
import sys
from tempfile import TemporaryDirectory
from xml.etree import ElementTree as ET

from ezdxf.lldxf.encoding import decode_dxf_unicode

from cad_dwg_precision import precision_review, read_source
from cad_external_annotations import annotations
from cad_external_frame import frames
from cad_external_frame_view import FrameAssignmentError, project_frame, drawing_projection
import cad_external_model
from cad_external_paper import Placement, paper_views, placement, viewport_metadata, viewport_selections
from cad_external_paper_marks import paper_marks
from cad_external_layout import WIDTH, layout as _route, position
from cad_external_section import annotation_obstacles
from cad_external_views import _view
from deliver_drawing import read_dwg


MAX_INPUT = 2 * 1024 * 1024
MAX_OUTPUT = 8 * 1024 * 1024
INK = '#172e42'
BLUE = '#115780'
RED = '#aa371a'
GRID = '#98adbd'
COLUMNS = (92, 258, 164, 178, 198, 302, 296)
HEADERS = ('气泡', '检验特性 / 原图定位', '公称直径', '下偏差 / 上偏差', '下限尺寸 / 上限尺寸', '核对依据', '已核对视图')


def _string(value, limit=512):
    if (not isinstance(value, str) or not value.strip() or len(value) > limit
            or re.search(r'[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]', value)):
        raise ValueError('草稿文字缺失、过长或含非法字符')
    return value.strip()


def _number(value):
    if type(value) not in (float, int) or not -1e12 <= value <= 1e12:
        raise ValueError('检验尺寸无效')
    number = Decimal(str(value))
    if number.as_tuple().exponent < -18:
        raise ValueError('检验尺寸精度超限')
    return number


def _view_name(value):
    return _string(decode_dxf_unicode(_string(value, 2048)), 2048)


def _format(value, signed=False):
    text = format(value, 'f')
    if '.' in text:
        text = text.rstrip('0').rstrip('.')
    return ('+' if signed and value > 0 else '') + (text if value else '0')


def _id(match):
    return '/'.join([*match['insertPath'], match['circleHandle']])


def _groups(report, items):
    if report.get('incomplete') or report.get('viewMatchesIncomplete'):
        raise ValueError('原图投影读取不完整')
    available = {_id(match): match for match in report['viewMatches']}
    if len(available) != len(report['viewMatches']):
        raise ValueError('原图投影重复')
    groups = defaultdict(list)
    positions = defaultdict(dict)
    numbers = set()
    for index, item in enumerate(items, 1):
        if not isinstance(item, dict):
            raise ValueError('检验特性无效')
        number = item.get('number', index)
        if type(number) is not int or not 1 <= number <= 999999:
            raise ValueError('气泡编号须为 1 至 999999 的整数')
        if number in numbers:
            raise ValueError('气泡编号重复')
        numbers.add(number)
        key = _string(item.get('id'))
        match = available.pop(key, None)
        if not match or item.get('match') != match or not match['projections']:
            raise ValueError('投影与源圆不符、重复或已变化，请重新读图')
        nominal, lower, upper = (_number(item.get(k)) for k in ('nominal', 'lower', 'upper'))
        if nominal <= 0 or float(nominal) not in (match['diameter'], float(format(match['diameter'], '.14g'))):
            raise ValueError('公称尺寸与源圆不符')
        with localcontext() as context:
            context.prec = 36
            minimum, maximum = nominal + lower, nominal + upper
        if lower >= upper or minimum <= 0 or lower < -1_000_000 or upper > 1_000_000:
            raise ValueError('极限尺寸无效')
        views = item.get('views')
        if not isinstance(views, list) or not 1 <= len(views) <= 5:
            raise ValueError('核对视图无效')
        cells = (number, key, _string(item.get('name'), 64), nominal, lower, upper, minimum, maximum,
                 '\n'.join(_view_name(v) for v in views), _string(item.get('basis'), 120))
        path, handle = tuple(match['insertPath']), match['circleHandle']
        groups[path].append((handle, cells))
        positions[path][handle] = position(item)
    return groups, positions


def _svg_cells(cells):
    number, key, name, nominal, lower, upper, minimum, maximum, views, basis = cells
    return [str(number), name + '\n' + key, 'Ø' + _format(nominal),
            _format(lower, True) + '\n' + _format(upper, True),
            _format(minimum) + '\n' + _format(maximum), basis, views]


def _rect(parent, x, y, w, h, fill='white'):
    ET.SubElement(parent, 'rect', x=str(x), y=str(y), width=str(w), height=str(h), fill=fill, stroke=GRID)


def _text(parent, x, y, text, size=16, color=INK, anchor='start'):
    node = ET.SubElement(parent, 'text', x=str(x), y=str(y), fill=color,
                         attrib={'font-size': str(size), 'text-anchor': anchor})
    node.text = text
    return node


def _wrap(text, width, size=16):
    lines = []
    for part in text.expandtabs(2).splitlines():
        line, used = '', 0
        for char in part:
            advance = size * (0.65 if char.isascii() and not char.isupper() and char not in 'm@%#' else 1.04)
            if used + advance > width and line:
                lines.append(line)
                line, used = '', 0
            line += char
            used += advance
        lines.append(line)
    return lines


def _table(parent, y, rows):
    for index, cells in enumerate([HEADERS, *(cells for _, cells in rows)]):
        # Keep each signed deviation and limit on a single line, even at high precision.
        lines = [cell.splitlines() if index and col in (2, 3, 4) else _wrap(cell, COLUMNS[col] - 20)
                 for col, cell in enumerate(cells)]
        height = 18 + max(map(len, lines)) * 23
        background = '#f3f7fa' if index % 2 == 0 else 'white'
        x = 36
        for col, (width, content) in enumerate(zip(COLUMNS, lines)):
            _rect(parent, x, y, width, height, INK if not index else background)
            color = 'white' if not index else (RED if col == 0 else INK)
            for line_no, text in enumerate(content):
                node = _text(parent, x + 10, y + 26 + 23 * line_no, text, color=color)
                if index and col in (2, 3, 4) and len(text) * 11 > width - 20:
                    node.set('textLength', str(width - 20))
                    node.set('lengthAdjust', 'spacingAndGlyphs')
            x += width
        y += height
    return y


def _geometry(layer, lines, outlines, selected, viewport):
    if viewport and viewport.clip:
        layer = ET.SubElement(layer, 'g', attrib={'data-model-geometry': viewport.handle})
    for a, b in lines:
        ET.SubElement(layer, 'line', x1=str(a[0]), y1=str(a[1]), x2=str(b[0]), y2=str(b[1]),
                      stroke=INK, attrib={'stroke-width': '1.6'})
    for handle, ((cx, cy), radius) in outlines.items():
        ET.SubElement(layer, 'circle', cx=str(cx), cy=str(cy), r=str(radius), fill='none',
                      stroke=BLUE if handle in selected else INK, attrib={'data-handle': handle, 'stroke-width': '1.6'})


def _drawing(parent, view, rows, y, height, targets, positions, marks, page, detail_leaders):
    circles = {circle.dxf.handle: circle.dxf for circle in view.circles}
    selected = {handle for handle, _ in rows}
    points = [pt for start, end, _, _ in view.lines for pt in (start, end)]
    points.extend(marks.points)
    rotation = (view.rotation + (page.viewport.rotation if page.viewport else 0)) % 360
    pixel, scale = drawing_projection(points, circles.values(), y, height, rotation)

    lines = [(pixel(start), pixel(end)) for start, end, _, _ in view.lines]
    outlines = {handle: (pixel(c.center), c.radius * scale) for handle, c in circles.items()}
    layer = ET.SubElement(parent, 'g') if parent is not None else None
    limits = project_frame(layer, page.frame, view.origin, pixel, y, height, GRID, view, page.viewport)
    if layer is not None:
        _geometry(layer, lines, outlines, selected, page.viewport)
    obstacles = marks.paint(layer, pixel, scale, rotation, clip_bounds=(0, y, WIDTH, y + height))
    # 折线已经作为轮廓绘制，另按原标注检查气泡引线交叉。
    obstacles[0].extend(line for line, edge in zip(lines, view.lines) if edge[2] in detail_leaders)
    bubbles = _route(rows, outlines, lines, y, height, positions, annotations=obstacles, frame=limits)
    if targets is None and any(bubble.issue for bubble in bubbles):
        raise ValueError('气泡位置待调整，请检查图框、标题栏、视口边界、重叠、引线及原图标注')
    if parent is None:
        return
    for (handle, cells), placed in zip(rows, bubbles):
        center, radius = outlines[handle]
        bx, by = placed.point
        tx, ty = placed.start
        bubble = placed.radius
        group = ET.SubElement(parent, 'g', attrib={'data-source': handle})
        ET.SubElement(group, 'line', x1=str(tx), y1=str(ty), x2=str(bx), y2=str(by),
                      stroke=RED, attrib={'stroke-width': '2'})
        ET.SubElement(group, 'circle', cx=str(tx), cy=str(ty), r=str(min(3, radius / 2)), fill=RED)
        if targets is not None:
            target = {'id': '/'.join((*view.path, handle)), 'number': int(cells[0]), 'top': y, 'bottom': y + height,
                      'x': bx, 'y': by, 'r': bubble, 'cx': center[0], 'cy': center[1], 'radius': radius}
            if placed.issue:
                target['issue'] = placed.issue
            targets.append(target)
        ET.SubElement(group, 'circle', cx=str(bx), cy=str(by), r=str(bubble), fill='white', stroke=RED,
                      attrib={'stroke-width': '2.5'})
        size = min(18, int(bubble * 2.7 / len(cells[0])))
        _text(group, bx, by + size / 3, cells[0], size, RED, 'middle')


def render(doc, digest, data):
    number, revision = _string(data.get('number'), 256), _string(data.get('revision'), 256)
    review = data.get('reviewRevision')
    items = data.get('items')
    if type(review) is not int or not 1 <= review < 2**53:
        raise ValueError('审阅修订无效')
    if not isinstance(items, list) or not 1 <= len(items) <= 200:
        raise ValueError('检验特性数量应为 1 至 200')
    report = precision_review(doc, sheet=True)
    groups, positions = _groups(report, items)
    inserts = {tuple(item['path']): item for item in report['inserts']}
    model_path = (doc.modelspace().block_record_handle,)
    pairs = {}
    if model_path in groups:
        pairs[model_path] = cad_external_model.model_views(doc, inserts, report['viewMatches'])
    elif any(path[:1] == model_path for path in groups):
        pairs = cad_external_model.model_groups(doc)
    unit = {1: 'in', 2: 'ft', 4: 'mm', 5: 'cm', 6: 'm'}.get(doc.units, '图纸单位')
    if data.get('format', 'svg') not in ('svg', 'preview', 'xlsx'):
        raise ValueError('不支持的检验草稿格式')
    excel = data.get('format') == 'xlsx'
    targets = [] if data.get('format') == 'preview' else None
    svg = ET.Element('svg', xmlns='http://www.w3.org/2000/svg',
                     attrib={'font-family': 'Microsoft YaHei, Noto Sans CJK SC, sans-serif'})
    ET.SubElement(svg, 'rect', width='100%', height='100%', fill='white')
    _text(svg, 36, 56, '检验气泡草稿', 32)
    _text(svg, WIDTH - 36, 54, f'审阅修订 {review}    ·    待复核', 21, RED, 'end')
    y = 96
    for line in _wrap(f'图号  {number}      版次  {revision}', WIDTH - 80, 19):
        _text(svg, 36, y, line, 19)
        y += 28
    _text(svg, 36, y, '原图 SHA-256  ' + digest, 15)
    _text(svg, WIDTH - 36, y, f'单位  {unit}    ·    示意图不可量取', 16, BLUE, 'end')
    y += 22
    notes = report['callouts'] + report['viewText']
    borders = frames(doc, report['inserts'])
    pages = paper_views(doc, data)
    selected = viewport_selections(data, groups)
    choices = [] if targets is not None else None
    for path, rows in groups.items():
        key = '/'.join(path)
        warning = None
        if path[:1] == model_path:
            pair = pairs.get(path)
            if not pair or pair[0].path != path or pair[1].path != path:
                raise ValueError('模型空间端侧视图已变化，请重新读图')
            view, side = pair
            label = '模型空间端视' + (' · ' + path[1] if len(path) == 2 else '')
        else:
            view = _view(doc, inserts[path]) if path in inserts else None
            if not view:
                raise ValueError('缺少原始端视图')
            side, label = None, '源图块路径'
        marks = annotations(doc, view, report['dimensions'], notes, side=side)
        detail_leaders = annotation_obstacles(report['viewMatches'], path)
        try:
            page = placement(doc, view, inserts.get(path), borders, pages, selected.get(key), choices)
            marks = paper_marks(doc, view, page, marks)
        except FrameAssignmentError as exc:
            if targets is None:
                raise
            page, warning = Placement(None, ''), str(exc)
        section = ET.SubElement(svg, 'g', attrib={'data-insert': key})
        # Only the per-item approved views may supply printable view names.
        label += '  ' + key
        if view.rotation or view.scale != 1:
            label += f'    图块 {view.rotation}°  {view.scale:g}×    尺寸按块内原值'
            if page.caption:
                label += '\n' + page.caption.removeprefix('    ·    ')
        else:
            label += page.caption
        if page.viewport:
            section.set('data-viewport', page.viewport.handle)
        if warning:
            label += '    ·    ' + warning
        label_top = y
        for line in _wrap(label, WIDTH - 100, 18):
            _text(section, 36, y + 24, line, 18, RED if warning else BLUE)
            y += 30
        for start in range(0, len(rows), 20):
            subset = [(handle, _svg_cells(cells)) for handle, cells in rows[start:start + 20]]
            height = 636 if len(groups) == 1 and len(rows) <= 4 else 490
            _drawing(None if excel else section, view, subset, y, height, targets, positions[path],
                     marks, page, detail_leaders)
            if warning:
                for target in targets[-len(subset):]:
                    target['issue'] = 'frame'
                    target['labelTop'] = label_top
            y = _table(section, y + height + 10, subset) + 24
    if excel:
        from cad_external_xlsx import workbook
        rows = [cells for group in groups.values() for _, cells in group]
        return workbook(number, revision, review, digest, unit, rows)
    _text(svg, 36, y + 8, '待复核    检验员 ____________________        复核人 ____________________        日期 ____________________')
    height = y + 42
    svg.set('viewBox', f'0 0 {WIDTH} {height}')
    # Fit normal drafts within A3; retain a legible width on extended multi-block sheets.
    page_w, page_h = (420, 297) if height <= WIDTH else (297, 420)
    mm = max(297 / WIDTH, min(page_w / WIDTH, page_h / height))
    svg.set('width', f'{WIDTH * mm:.2f}mm')
    svg.set('height', f'{height * mm:.2f}mm')
    text = ET.tostring(svg, encoding='unicode')
    if targets is not None:
        preview = {'svg': text, 'width': WIDTH, 'height': height, 'targets': targets}
        preview.update(viewport_metadata(pages, choices))
        text = json.dumps(preview, ensure_ascii=False, allow_nan=False, separators=(',', ':'))
    output = text.encode('utf-8')
    if len(output) > MAX_OUTPUT:
        raise ValueError('气泡草稿超过 8 MiB，请减少检验特性')
    return output


def sheet(dwg: Path, digest: str, data: dict) -> bytes:
    if not isinstance(data, dict):
        raise ValueError('草稿参数无效')
    with TemporaryDirectory(prefix='halv-sheet-') as temp:
        doc, verified = read_source(dwg, Path(temp), read_dwg, digest)
        return render(doc, verified, data)


if __name__ == '__main__':
    raw = sys.stdin.buffer.read(MAX_INPUT + 1)
    if len(raw) > MAX_INPUT:
        raise ValueError('草稿输入超限')
    sys.stdout.buffer.write(sheet(Path(sys.argv[1]), sys.argv[2], json.loads(raw.decode('utf-8'))))
