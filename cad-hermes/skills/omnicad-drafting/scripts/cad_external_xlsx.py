"""使用标准库将已复核的检验行写成 XLSX，支持附加工作表。"""

from decimal import Decimal
from io import BytesIO
import re
from unicodedata import east_asian_width
from xml.etree import ElementTree as ET
from zipfile import ZIP_DEFLATED, ZipFile


MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
PACKAGE = 'http://schemas.openxmlformats.org/package/2006'
MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.'
TITLE = '检验气泡草稿'
HEADERS = ('气泡号', 'ID', '名称', '直径', '下偏差', '上偏差', '下限尺寸', '上限尺寸',
           '核对视图', '依据', '实测', '结论', '签核')
WIDTHS = (12, 19, 22, 15, 14, 14, 16, 16, 23, 32, 14, 12, 14)
NORMAL, HEADING, STATUS, LABEL, HEADER, CONTENT, LEFT, NUMBER, DEVIATION, EMPTY = range(10)


def _styles():
    root = ET.Element('styleSheet', xmlns=MAIN)
    formats = ET.SubElement(root, 'numFmts', count='1')
    ET.SubElement(formats, 'numFmt', numFmtId='164', formatCode='+General;-General;0')
    fonts = ET.SubElement(root, 'fonts', count='4')
    for size, color, bold in [(10, '172E42', False), (16, 'FFFFFF', True),
                              (12, 'A12F14', True), (10, 'FFFFFF', True)]:
        font = ET.SubElement(fonts, 'font')
        ET.SubElement(font, 'name', val='Microsoft YaHei')
        if bold:
            ET.SubElement(font, 'b')
        ET.SubElement(font, 'color', rgb='FF' + color)
        ET.SubElement(font, 'sz', val=str(size))
    fills = ET.SubElement(root, 'fills', count='5')
    for pattern, color in [('none', ''), ('gray125', ''), ('solid', '173A53'),
                           ('solid', 'E3EFF6'), ('solid', 'FFF2D9')]:
        fill = ET.SubElement(ET.SubElement(fills, 'fill'), 'patternFill', patternType=pattern)
        if color:
            ET.SubElement(fill, 'fgColor', rgb='FF' + color)
    borders = ET.SubElement(root, 'borders', count='2')
    for lined in (False, True):
        border = ET.SubElement(borders, 'border')
        for side in ('left', 'right', 'top', 'bottom'):
            edge = ET.SubElement(border, side)
            if lined:
                edge.set('style', 'thin')
                ET.SubElement(edge, 'color', rgb='FF91A6B5')
        ET.SubElement(border, 'diagonal')
    base = ET.SubElement(root, 'cellStyleXfs', count='1')
    ET.SubElement(base, 'xf', numFmtId='0', fontId='0', fillId='0', borderId='0')
    specs = [(0, 0), (1, 2), (2, 4), (0, 3), (3, 2), (0, 0), (0, 0), (0, 0), (0, 0), (0, 4)]
    formats = ET.SubElement(root, 'cellXfs', count=str(len(specs)))
    for index, (font, fill) in enumerate(specs):
        xf = ET.SubElement(formats, 'xf', xfId='0', fontId=str(font), fillId=str(fill),
                           borderId='0' if index == NORMAL else '1', applyAlignment='1',
                           numFmtId='164' if index == DEVIATION else '0', applyNumberFormat='1',
                           applyFill='1', applyFont='1', applyBorder='1')
        if index != NORMAL:
            alignment = ET.SubElement(xf, 'alignment', vertical='center',
                                      horizontal='left' if index == LEFT else 'center')
            if index in (NUMBER, DEVIATION):
                alignment.set('shrinkToFit', '1')
            else:
                alignment.set('wrapText', '1')
    styles = ET.SubElement(root, 'cellStyles', count='1')
    ET.SubElement(styles, 'cellStyle', name='Normal', xfId='0', builtinId='0')
    return root


def _cell(row, column, value, style):
    cell = ET.SubElement(row, 'c', r=column + row.get('r'), s=str(style))
    if value is None:
        return
    if isinstance(value, (int, Decimal)):
        text = format(value, 'f') if isinstance(value, Decimal) else str(value)
        # Excel 数值只保留 15 位有效数字，超出时保留完整的十进制原文。
        if len(text.replace('.', '').strip('-0')) <= 15:
            cell.set('t', 'n')
            ET.SubElement(cell, 'v').text = text
            return
        value = text
    # 来源文字一律为内联字符串，含公式前缀的内容也只按文本写入。
    cell.set('t', 'inlineStr')
    literal = ET.SubElement(ET.SubElement(cell, 'is'), 't', {'xml:space': 'preserve'})
    literal.text = re.sub(r'_(?=x[0-9a-f]{4}_)', '_x005F_', value, flags=re.IGNORECASE)


def _lines(text, width):
    count = 0
    for line in text.splitlines():
        length = sum(2 if east_asian_width(c) in 'WF' else 1 for c in line)
        count += max(1, (length + width - 1) // width)
    return count


def _row(data, height):
    return ET.SubElement(data, 'row', r=str(len(data) + 1), ht=str(height), customHeight='1')


def inspection_sheet(count, widths, ranges):
    """创建共用的 A:M 检验表，前四行冻结并在打印时重复。"""
    root = ET.Element('worksheet', xmlns=MAIN)
    props = ET.SubElement(root, 'sheetPr')
    ET.SubElement(props, 'pageSetUpPr', fitToPage='1')
    ET.SubElement(root, 'dimension', ref=f'A1:M{4 + count}')
    view = ET.SubElement(ET.SubElement(root, 'sheetViews'), 'sheetView', workbookViewId='0', showGridLines='0')
    ET.SubElement(view, 'pane', ySplit='4', topLeftCell='A5', activePane='bottomLeft', state='frozen')
    ET.SubElement(view, 'selection', pane='bottomLeft', activeCell='A5', sqref='A5')
    ET.SubElement(root, 'sheetFormatPr', defaultRowHeight='18')
    columns = ET.SubElement(root, 'cols')
    for i, width in enumerate(widths, 1):
        ET.SubElement(columns, 'col', min=str(i), max=str(i), width=str(width), customWidth='1')
    data = ET.SubElement(root, 'sheetData')
    merged = ET.SubElement(root, 'mergeCells', count=str(len(ranges)))
    for area in ranges:
        ET.SubElement(merged, 'mergeCell', ref=area)
    ET.SubElement(root, 'printOptions', horizontalCentered='1')
    ET.SubElement(root, 'pageMargins', left='0.3', right='0.3', top='0.4', bottom='0.5',
                  header='0.15', footer='0.2')
    ET.SubElement(root, 'pageSetup', orientation='landscape', paperSize='8', fitToWidth='1', fitToHeight='0')
    ET.SubElement(ET.SubElement(root, 'headerFooter'), 'oddFooter').text = '&L检验草稿 · 待复核&R第 &P 页 / 共 &N 页'
    return root, data


def _worksheet(number, revision, review, digest, unit, rows):
    ranges = ('A1:J1', 'K1:M1', 'B2:E2', 'G2:H2', 'J2:K2', 'B3:M3')
    root, data = inspection_sheet(len(rows), WIDTHS, ranges)
    title = _row(data, 34)
    _cell(title, 'A', TITLE, HEADING)
    _cell(title, 'K', '待复核', STATUS)
    height = max(_lines(number, 62), _lines(revision, 27))
    meta = _row(data, min(405, 12 + 18 * height))
    for col, label, target, value in [('A', '图号', 'B', number), ('F', '版次', 'G', revision),
                                      ('I', '审阅修订', 'J', review), ('L', '单位', 'M', unit)]:
        _cell(meta, col, label, LABEL)
        _cell(meta, target, value, CONTENT)
    source = _row(data, 30)
    _cell(source, 'A', '原图 SHA-256', LABEL)
    _cell(source, 'B', digest, LEFT)
    headers = _row(data, 28)
    for column, label in zip('ABCDEFGHIJKLM', HEADERS):
        _cell(headers, column, label, HEADER)
    styles = (CONTENT, LEFT, LEFT, NUMBER, DEVIATION, DEVIATION, NUMBER, NUMBER, LEFT, LEFT, EMPTY, EMPTY, EMPTY)
    for values in rows:
        lines = max(_lines(values[i], WIDTHS[i] - 3) for i in (1, 2, 8, 9))
        row = _row(data, min(405, max(37, 12 + 18 * lines)))
        for column, value, style in zip('ABCDEFGHIJKLM', (*values, None, None, None), styles):
            _cell(row, column, value, style)
    return root


_Sheet = tuple[str, ET.Element, int]


def _book(sheets: tuple[_Sheet, ...]) -> ET.Element:
    root = ET.Element('workbook', {'xmlns': MAIN, 'xmlns:r': REL})
    ET.SubElement(ET.SubElement(root, 'bookViews'), 'workbookView', activeTab='0')
    tabs = ET.SubElement(root, 'sheets')
    names = ET.SubElement(root, 'definedNames')
    for index, (title, _, count) in enumerate(sheets):
        sheet_id = str(index + 1)
        ET.SubElement(tabs, 'sheet', {'name': title, 'sheetId': sheet_id, 'r:id': 'rId' + sheet_id})
        quoted = title.replace("'", "''")
        for name, area in [('Print_Titles', '$1:$4'), ('Print_Area', f'$A$1:$M${count + 4}')]:
            entry = ET.SubElement(names, 'definedName', name='_xlnm.' + name, localSheetId=str(index))
            entry.text = f"'{quoted}'!{area}"
    return root


def _types(paths: list[str]) -> ET.Element:
    root = ET.Element('Types', xmlns=PACKAGE + '/content-types')
    ET.SubElement(root, 'Default', Extension='rels', ContentType='application/vnd.openxmlformats-package.relationships+xml')
    ET.SubElement(root, 'Default', Extension='xml', ContentType='application/xml')
    parts = [('workbook.xml', 'sheet.main'), ('styles.xml', 'styles')]
    parts.extend((path, 'worksheet') for path in paths)
    for path, kind in parts:
        ET.SubElement(root, 'Override', PartName=f'/xl/{path}', ContentType=MIME + kind + '+xml')
    return root


def _relationships(entries):
    root = ET.Element('Relationships', xmlns=PACKAGE + '/relationships')
    for i, (kind, target) in enumerate(entries, 1):
        ET.SubElement(root, 'Relationship', Id=f'rId{i}', Type=f'{REL}/{kind}', Target=target)
    return root


def package_sheet(worksheet: ET.Element, count: int, *additional: _Sheet) -> bytes:
    """默认只打包主表。附表按（页签名、工作表、数据行数）依次加入，各自设置打印区域。"""
    sheets = ((TITLE, worksheet, count), *additional)
    paths = [f'worksheets/sheet{i}.xml' for i in range(1, len(sheets) + 1)]
    links = [('worksheet', path) for path in paths]
    links.append(('styles', 'styles.xml'))
    output = BytesIO()
    parts = {
        '[Content_Types].xml': _types(paths),
        '_rels/.rels': _relationships([('officeDocument', 'xl/workbook.xml')]),
        'xl/workbook.xml': _book(sheets),
        'xl/_rels/workbook.xml.rels': _relationships(links),
        'xl/styles.xml': _styles(),
    }
    for path, (_, sheet, _) in zip(paths, sheets):
        parts['xl/' + path] = sheet
    with ZipFile(output, 'w', compression=ZIP_DEFLATED) as archive:
        for path, root in parts.items():
            archive.writestr(path, ET.tostring(root, encoding='utf-8', xml_declaration=True))
    return output.getvalue()


def workbook(number, revision, review, digest, unit, rows):
    return package_sheet(_worksheet(number, revision, review, digest, unit, rows), len(rows))
