"""Explicit drawing identifiers only. Keep each source handle or page for review."""

from dataclasses import dataclass, field
from datetime import datetime
import re

from ezdxf.document import Drawing

from cad_external_views import _unclipped, _visible


MAX_TITLES = 64
MAX_ENTITIES = 200_000
MAX_DEPTH = 12
_NUMBER = r'图\s*号|图纸(?:号|编号)|图样(?:号|编号)|(?:drawing|dwg)[\s_-]*(?:no\.?|number|num|#)'
_REVISION = r'版\s*次|版本号?|修订(?:号|版次?)?|rev(?:ision)?\.?(?:[\s_-]*(?:no\.?|number|#))?'
_LABEL = re.compile(fr'(?P<number>{_NUMBER})|(?P<revision>{_REVISION})', re.I)
_VALUE = re.compile(r'[^\W_][\w./+-]*')
_PAIR = re.compile(fr'(?:{_LABEL.pattern})(?:\s*[:：=]\s*|\s+)(?P<value>{_VALUE.pattern})(?=\s|$)', re.I)
_PLATE_NUMBER = re.compile(r'PL[0-9]{2}-[0-9]{1,3}[A-Z]?', re.I | re.ASCII)


def _field(label: str) -> str | None:
    match = _LABEL.fullmatch(label.strip())
    return match.lastgroup if match else None


def _plate_title(scale: str, number: str, issued: str) -> bool:
    """LVVWD 详图的图号位于非比例声明和签发日期之间。日期不代表版次。"""
    if not _PLATE_NUMBER.fullmatch(number) or scale.upper().split() != ['NOT', 'TO', 'SCALE']:
        return False
    if not re.fullmatch(r'[0-9]{6}', issued):
        return False
    try:
        datetime.strptime(issued, '%m%d%y')
    except ValueError:
        return False
    return True


@dataclass
class TitleScan:
    rows: list[dict] = field(default_factory=list)
    incomplete: bool = False
    page_text: list[bool] = field(default_factory=list)

    def add(self, name: str, value: str, source: dict) -> None:
        if len(value) > 128:
            self.incomplete = True
            return
        self.rows.append({'field': name, 'value': value, **source})
        if len(self.rows) >= MAX_TITLES:
            self.incomplete = True


def collect_titles(scan: TitleScan, text: str, source: dict) -> None:
    """Keep labels and values on the same line, including adjacent labelled fields."""
    for line in text.splitlines():
        if len(line) > 1024:
            scan.incomplete = True
            continue
        if 'page' in source:
            fields = line.rsplit(maxsplit=2)
            if len(fields) == 3 and _plate_title(*fields):
                scan.add('number', fields[1], source)
                if len(scan.rows) >= MAX_TITLES:
                    return
                continue
        for part in re.split(r'[,，;；|]', line):
            part = part.strip()
            pending = []
            while part:
                match = _PAIR.match(part)
                if not match:
                    break
                value = match['value']
                if _field(value) or value.casefold() in {'no', 'no.', 'number', 'history', 'date', 'description', 'table'}:
                    break
                field = 'number' if match['number'] else 'revision'
                pending.append((field, value))
                part = part[match.end():].lstrip()
            if not part:
                for name, value in pending:
                    scan.add(name, value, source)
                    if len(scan.rows) >= MAX_TITLES:
                        return


def _plate_attributes(scan: TitleScan, fields: dict) -> None:
    if not all(fields.values()):
        return
    if len(fields['SCALE']) != 1 or len(fields['ISDATE']) != 1:
        scan.incomplete = True
        return
    scale, issued = fields['SCALE'][0][0], fields['ISDATE'][0][0]
    # 保留全部候选及句柄，让桌面端按不同图号判定歧义。
    for number, source in fields['DETNAM']:
        if _plate_title(scale, number, issued):
            scan.add('number', number, source)
            if len(scan.rows) >= MAX_TITLES:
                return


def dwg_titles(doc: Drawing) -> TitleScan:
    """Scan placed entities only. Instance attributes belong to their own INSERT."""
    visible = TitleScan()
    clipped = TitleScan()
    seen = set()
    remaining = MAX_ENTITIES

    def visit(space, depth: int, scan: TitleScan, plate: dict | None = None) -> None:
        nonlocal remaining
        for entity in space:
            if remaining <= 0 or len(scan.rows) >= MAX_TITLES:
                scan.incomplete = True
                return
            remaining -= 1
            kind = entity.dxftype()
            if kind == 'INSERT':
                if not _visible(doc, entity):
                    continue
                # 裁剪块中的候选只触发待核，不能补全图号或版次。
                branch = scan
                if entity.has_extension_dict and not _unclipped(doc, (entity.dxf.handle,)):
                    branch = clipped
                fields = {'SCALE': [], 'DETNAM': [], 'ISDATE': []} if len(entity.attribs) >= 3 else None
                visit(entity.attribs, depth + 1, branch, fields)
                if fields and not branch.incomplete:
                    _plate_attributes(branch, fields)
                block = entity.block()
                if block is None or depth >= MAX_DEPTH:
                    branch.incomplete = True
                    continue
                key = (block.name, branch is clipped)
                if key not in seen:
                    seen.add(key)
                    visit(block, depth + 1, branch)
                continue
            if kind == 'ATTDEF' and not entity.is_const:
                continue
            if kind not in ('TEXT', 'MTEXT', 'ATTRIB', 'ATTDEF') or not _visible(doc, entity):
                continue
            source = {'handle': entity.dxf.handle}
            text = entity.plain_text().strip()
            if kind in ('ATTRIB', 'ATTDEF'):
                if entity.is_invisible:
                    continue
                tag = entity.dxf.tag.strip().upper()
                if plate is not None and tag in plate:
                    plate[tag].append((text, source))
                field = _field(tag)
                if field and _VALUE.fullmatch(text):
                    scan.add(field, text, source)
                    continue
            collect_titles(scan, text, source)

    for layout in doc.layouts:
        visit(layout, 0, visible)
    if clipped.rows or clipped.incomplete:
        visible.incomplete = True
    return visible
