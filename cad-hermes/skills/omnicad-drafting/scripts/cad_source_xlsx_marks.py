"""原图工作簿的标注读数和合并来源，坐标取自未旋转的图页。"""

import re


def text_value(value: object, field: str, *, limit: int = 512, trim: bool = False) -> str:
    if not isinstance(value, str) or re.search(r'[\x00-\x1f\x7f-\x9f\ud800-\udfff\ufffe\uffff]', value):
        raise ValueError(f'{field}缺失或含非法字符')
    if trim:
        value = value.strip()
    if not value.strip() or len(value) > limit:
        raise ValueError(f'{field}缺失、过长或含非法字符')
    return value


def reading(item: dict) -> tuple[str, str, str, str]:
    number = text_value(item.get('number'), '气泡号')
    if not re.fullmatch(r'0*[1-9][0-9]*', number):
        raise ValueError('气泡号须为正整数字符串')
    text = text_value(item.get('text'), '当前读数')
    if 'original' not in item or not isinstance(item.get('checked'), bool):
        raise ValueError('气泡原文或核对状态无效')
    original = '手动补标' if item['original'] is None else text_value(item['original'], '原文')
    status = '已核对读数' if item['checked'] else '待核对'
    return number, text, original, status


def source_rows(item: dict, numbers: set[str]) -> list[tuple]:
    """旧版仅有摘要字符串。新版每个合并组依次提供主标注、关联标注。"""
    if 'sources' not in item:
        return []
    sources = item['sources']
    references = item['references']
    if not references or not isinstance(sources, list) or len(sources) != len(references) + 1:
        raise ValueError('标注来源数量与关联标注不符')
    rows = []
    for index, source in enumerate(sources):
        if not isinstance(source, dict):
            raise ValueError('标注来源无效')
        number, text, original, status = reading(source)
        x, y = source.get('x'), source.get('y')
        if not all(type(value) in (int, float) and 0 <= value <= 1 for value in (x, y)):
            raise ValueError('标注来源坐标须为 0 至 1 的有限数值')
        if index == 0:
            if any(source[key] != item[key] for key in ('number', 'text', 'original', 'checked')):
                raise ValueError('主标注来源与气泡不符')
        else:
            serial = number.lstrip('0')
            if serial in numbers:
                raise ValueError('标注来源编号重复')
            numbers.add(serial)
            suffix = '' if original == text else f'（{original}）'
            if references[index - 1] != f'{number} {text}{suffix}':
                raise ValueError('关联标注来源与摘要不符')
        role = '主标注' if index == 0 else '关联标注'
        rows.append((item['number'], item['id'], role, number, original, text, status, str(x), str(y)))
    return rows
