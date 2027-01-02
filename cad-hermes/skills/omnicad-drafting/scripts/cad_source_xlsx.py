"""按主气泡导出原件检验表，按需附上测点明细和合并标注来源。"""

from dataclasses import dataclass
from decimal import Decimal
from io import BytesIO
import json
import re
from string import ascii_uppercase
import sys
from typing import Literal
from xml.etree import ElementTree as ET
from zipfile import ZIP_DEFLATED, ZipFile

from cad_external_xlsx import (
    CONTENT, EMPTY, HEADER, HEADING, LABEL, LEFT, NUMBER, STATUS,
    _cell, _lines, _row, inspection_sheet, package_sheet,
)
from cad_source_xlsx_marks import reading, source_rows, text_value as _text


MAX_INPUT = 2 * 1024 * 1024
MAX_MARKS = 200
MAX_POINTS = 2000
MAX_HEIGHT = 405
HEADERS = ('气泡号', '特性ID', '当前读数', '原文或手动补标', '核对状态', '关联标注',
           '下限尺寸', '上限尺寸', '量具', '备注', '实测', '结论', '签核')
POINT_HEADERS = ('气泡号', '特性ID', '测点ID', '测点', '特性名称', '单位',
                 '下限尺寸', '上限尺寸', '量具', '公差依据', '实测', '结论', '签核')
LOCATION_HEADERS = ('原图X（未旋转）\n从左向右 0～1\n归一化（无单位）',
                    '原图Y（未旋转）\n从上向下 0～1\n归一化（无单位）')
# 外图检验表的两列长文本宽度在这里分配给原文和关联标注。
WIDTHS = (12, 19, 22, 23, 14, 32, 16, 16, 15, 14, 14, 12, 14)
POINT_WIDTHS = (12, 19, 21, 22, 22, 12, 16, 16, 18, 32, 14, 12, 14)
RANGES = ('A1:J1', 'K1:M1', 'B2:E2', 'G2:H2', 'J2:M2', 'B3:M3')
INSPECTION_FIELDS = {'name', 'point', 'count', 'unit', 'instrument', 'lowerLimit', 'upperLimit',
                     'toleranceSource', 'locations'}


@dataclass(frozen=True)
class _Inspection:
    name: str
    point: str
    count: int
    unit: str
    instrument: str | None
    lower: str | None
    upper: str | None
    source: str | None
    locations: tuple[tuple[float, float], ...]


def _positive(value: object, field: str) -> int:
    if type(value) is not int or not 1 <= value < 2**53:
        raise ValueError(f'{field}须为正整数')
    return value


def _limit(plan: dict, key: str) -> str | None:
    if key not in plan:
        return None
    value = plan[key]
    if not isinstance(value, str) or not re.fullmatch(r'[+-]?[0-9]{1,12}(?:\.[0-9]{1,12})?', value):
        raise ValueError(f'{key} 须为整数和小数部分各不超过 12 位的十进制字符串')
    return value


def _locations(raw: object, count: int) -> tuple[tuple[float, float], ...]:
    if not isinstance(raw, list) or len(raw) != count:
        raise ValueError('原图孔位数量须与测点数一致')
    positions = []
    seen = set()
    for index, location in enumerate(raw, 1):
        if not isinstance(location, dict) or location.keys() != {'x', 'y'}:
            raise ValueError(f'第 {index} 个孔位须且只能包含 x、y')
        pair = (location['x'], location['y'])
        if not all(type(value) in (int, float) and 0 <= value <= 1 for value in pair):
            raise ValueError(f'第 {index} 个孔位坐标须为 0 至 1 的有限数值')
        if pair in seen:
            raise ValueError(f'第 {index} 个孔位与前面的孔位重复')
        seen.add(pair)
        positions.append(pair)
    return tuple(positions)


def _inspection(raw: object) -> _Inspection:
    if not isinstance(raw, dict) or raw.keys() - INSPECTION_FIELDS:
        raise ValueError('检验计划字段无效')
    name = _text(raw.get('name'), '特性名称', limit=64, trim=True)
    point = _text(raw.get('point'), '测点名称', limit=64, trim=True)
    count = raw.get('count')
    if type(count) is not int or not 1 <= count <= 200:
        raise ValueError('测点数须为 1 至 200 的整数')
    unit = raw.get('unit')
    if unit not in ('mm', '°', 'μm'):
        raise ValueError('检验单位须为 mm、° 或 μm')
    instrument = None
    if 'instrument' in raw:
        instrument = _text(raw['instrument'], '量具', limit=64, trim=True)
    lower = _limit(raw, 'lowerLimit')
    upper = _limit(raw, 'upperLimit')
    # 只在比较时转为 Decimal，两个页签均写入原始十进制文本。
    if lower is not None and upper is not None and Decimal(lower) > Decimal(upper):
        raise ValueError('下限尺寸不能大于上限尺寸')
    if (lower is not None or upper is not None) != ('toleranceSource' in raw):
        raise ValueError('上下限尺寸至少填写一项时须同时填写公差依据')
    source = None
    if 'toleranceSource' in raw:
        source = _text(raw['toleranceSource'], '公差依据', limit=160, trim=True)
    locations = _locations(raw['locations'], count) if 'locations' in raw else ()
    return _Inspection(name, point, count, unit, instrument, lower, upper, source, locations)


def _reference_text(references: list, *, detailed: bool) -> str | None:
    if not references:
        return None
    labels = [_text(ref, '关联标注') for ref in references]
    related = '\n'.join(labels)
    # 超过外图模板的单行高度时，改为连续排版，让 F 列按宽度自动换行。
    if 12 + 18 * _lines(related, WIDTHS[5] - 3) > MAX_HEIGHT:
        related = '、'.join(labels)
    if len(related.encode('utf-16-le')) > 2 * 32767:
        if detailed:
            return f'{len(labels)} 处关联标注，详见「标注来源」'
        raise ValueError('关联标注超过 Excel 单元格容量')
    return related


def _rows(items: object) -> tuple[list[tuple], list[tuple], list[tuple]]:
    if not isinstance(items, list) or not 1 <= len(items) <= MAX_MARKS:
        raise ValueError('主气泡数量应为 1 至 200')
    numbers = set()
    ids = set()
    count = len(items)
    rows = []
    points = []
    sources = []
    for item in items:
        if not isinstance(item, dict):
            raise ValueError('主气泡数据无效')
        number, text, original, status = reading(item)
        key = _text(item.get('id'), '特性ID')
        # 同一编号的不同补零写法也不能占两行，写入时仍保留原串。
        serial = number.lstrip('0')
        if serial in numbers or key.strip() in ids:
            raise ValueError('气泡号或特性ID重复')
        numbers.add(serial)
        ids.add(key.strip())

        references = item.get('references')
        if not isinstance(references, list) or count + len(references) > MAX_MARKS:
            raise ValueError('关联标注无效或标注总数超过 200')
        count += len(references)
        annotations = source_rows(item, numbers)
        sources.extend(annotations)
        row = (number, key, text, original, status, _reference_text(references, detailed=bool(annotations)))
        if 'inspection' not in item:
            rows.append(row)
            continue
        if not item['checked']:
            raise ValueError('只有已核对读数的气泡可填写检验计划')
        plan = _inspection(item['inspection'])
        if len(points) + plan.count > MAX_POINTS:
            raise ValueError('每页测点总数不能超过 2000')
        summary = f'{plan.name}（{plan.unit}） · {plan.count} 个测点'
        rows.append((*row, plan.lower, plan.upper, plan.instrument, summary))
        for index in range(1, plan.count + 1):
            label = plan.point
            if plan.count > 1:
                label = f'{plan.point} {index}'
            point = (number, key, f'{key}-{index:02d}', label, plan.name, plan.unit,
                     plan.lower, plan.upper, plan.instrument, plan.source, None, None, None)
            if plan.locations:
                # 以文本保留原图坐标的往返精度，避免 Excel 截断到 15 位有效数字。
                x, y = plan.locations[index - 1]
                point += (str(x), str(y))
            points.append(point)
    return rows, points, sources


def _worksheet(metadata: tuple[str, int, int, str], rows: list[tuple], *,
               title: Literal['检验表', '测点明细', '标注来源'] = '检验表',
               located: bool = False, scanned: bool = False) -> ET.Element:
    name, page, revision, digest = metadata
    photo = scanned and name.lower().endswith(('.png', '.jpg', '.jpeg'))
    coordinates = tuple(label.replace('原图', '校正图') for label in LOCATION_HEADERS) if photo else LOCATION_HEADERS
    ranges = RANGES
    heading = f'原件气泡{title}草稿'
    if title == '标注来源':
        labels = ('主气泡号', '特性ID', '标注角色', '标注号', '原始文字', '当前读数', '核对状态',
                  *coordinates, '图页', '草稿修订', '文件名', '原件 SHA-256')
        widths = (13, 16, 13, 12, 24, 24, 14, 22, 22, 9, 13, 26, 34)
        styles = (CONTENT, LEFT, CONTENT, CONTENT, LEFT, LEFT, CONTENT, NUMBER, NUMBER, CONTENT, CONTENT, LEFT, LEFT)
    elif title == '测点明细':
        labels, widths = POINT_HEADERS, POINT_WIDTHS
        styles = (CONTENT, LEFT, LEFT, LEFT, LEFT, CONTENT, CONTENT, CONTENT, LEFT, LEFT, EMPTY, EMPTY, EMPTY)
        if located:
            labels += coordinates
            widths += (22, 22)
            styles += (NUMBER, NUMBER)
            ranges = tuple(area.replace(':M', ':O') for area in RANGES)
    else:
        labels, widths = HEADERS, WIDTHS
        if scanned:
            labels = (*HEADERS[:3], 'OCR 读数或手动补标', *HEADERS[4:])
        styles = (CONTENT, LEFT, LEFT, LEFT, CONTENT, LEFT, CONTENT, CONTENT, LEFT, LEFT)
    if scanned:
        heading += ' · 图纸照片' if photo else ' · 扫描页'
    sheet, data = inspection_sheet(len(rows), widths, ranges)
    if located:
        sheet.find('dimension').set('ref', f'A1:O{len(rows) + 4}')
    banner = _row(data, 34)
    _cell(banner, 'A', heading, HEADING)
    _cell(banner, 'K', '待工程复核', STATUS)
    meta = _row(data, min(MAX_HEIGHT, 12 + 18 * _lines(name, sum(widths[1:5]) - 3)))
    _cell(meta, 'A', '文件名', LABEL)
    _cell(meta, 'B', name, CONTENT)
    _cell(meta, 'F', '图页', LABEL)
    _cell(meta, 'G', page, CONTENT)
    _cell(meta, 'I', '草稿修订', LABEL)
    _cell(meta, 'J', revision, CONTENT)
    source = _row(data, 30)
    _cell(source, 'A', '原件 SHA-256', LABEL)
    _cell(source, 'B', digest, LEFT)
    headers = _row(data, 66 if located or title == '标注来源' else 28)
    columns = ascii_uppercase[:len(labels)]
    for column, label in zip(columns, labels):
        _cell(headers, column, label, HEADER)

    for values in rows:
        if title == '标注来源':
            values = (*values, str(page), str(revision), name, digest)
        lines = max(_lines(value or '', width - 3) for value, width in zip(values, widths))
        row = _row(data, min(MAX_HEIGHT, max(37, 12 + 18 * lines)))
        for column, value, style in zip(columns, values, styles):
            _cell(row, column, value, style)
        for column in columns[len(values):]:
            _cell(row, column, None, EMPTY)
    return sheet


def _location_print_area(raw: bytes, count: int) -> bytes:
    # 共用打包器将打印区域固定到 M 列。只扩展测点明细的打印区域。
    output = BytesIO()
    with ZipFile(BytesIO(raw)) as source, ZipFile(output, 'w', compression=ZIP_DEFLATED) as target:
        for path in source.namelist():
            data = source.read(path)
            if path == 'xl/workbook.xml':
                book = ET.fromstring(data)
                area = book.find(".//{*}definedName[@localSheetId='1'][@name='_xlnm.Print_Area']")
                if area is None:
                    raise ValueError('测点明细缺少打印区域')
                area.text = f"'测点明细'!$A$1:$O${count + 4}"
                data = ET.tostring(book, encoding='utf-8', xml_declaration=True)
            target.writestr(path, data)
    return output.getvalue()


def workbook(digest: str, request: dict) -> bytes:
    """每个主气泡占一行，测点明细始终排在标注来源之前。原件摘要由主进程计算。"""
    if not isinstance(request, dict):
        raise ValueError('检验表参数无效')
    if not re.fullmatch(r'[0-9a-f]{64}', digest) or request.get('sha256') != digest:
        raise ValueError('原件 SHA-256 无效或与草稿不符')
    name = _text(request.get('name'), '文件名')
    page = _positive(request.get('page'), '图页')
    revision = _positive(request.get('revision'), '草稿修订')
    rows, points, sources = _rows(request.get('rows'))
    metadata = (name, page, revision, digest)
    scanned = request.get('scanned', False)
    if not isinstance(scanned, bool):
        raise ValueError('扫描页标记无效')
    sheet = _worksheet(metadata, rows, scanned=scanned)
    located = any(len(point) > len(POINT_HEADERS) for point in points)
    additional = []
    if points:
        details = _worksheet(metadata, points, title='测点明细', located=located, scanned=scanned)
        additional.append(('测点明细', details, len(points)))
    if sources:
        annotations = _worksheet(metadata, sources, title='标注来源', scanned=scanned)
        additional.append(('标注来源', annotations, len(sources)))
    raw = package_sheet(sheet, len(rows), *additional)
    if located:
        return _location_print_area(raw, len(points))
    return raw


def _unique_object(pairs: list[tuple[str, object]]) -> dict:
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError('草稿含重复键')
        result[key] = value
    return result


def main() -> None:
    if len(sys.argv) != 3 or not sys.argv[1]:
        raise ValueError('需要原件路径和 SHA-256')
    raw = sys.stdin.buffer.read(MAX_INPUT + 1)
    if len(raw) > MAX_INPUT:
        raise ValueError('草稿输入超限')
    request = json.loads(raw.decode('utf-8'), object_pairs_hook=_unique_object)
    output = workbook(sys.argv[2], request)
    sys.stdout.buffer.write(output)


if __name__ == '__main__':
    try:
        main()
    except ValueError as error:
        sys.exit(str(error))
