"""严格读取原始 DXF，仅接受完整且无需修复的图纸。"""

from math import isfinite
from pathlib import Path
import re

from ezdxf.document import Drawing
from ezdxf.filemanagement import dxf_file_info
from ezdxf.lldxf.tagger import DOUBLE, ascii_tags_loader, binary_tags_loader
from ezdxf.lldxf.validator import is_binary_dxf_file, is_dxf_file

from cad_readback import normalize_drawing


def _checked(tags):
    # ezdxf 默认可忽略节外标签、重复节及 EOF 后的内容。原图核对不能丢弃这些证据。
    sections = set()
    section = None
    eof = False
    handles = set()
    for index, tag in enumerate(tags):
        code, value = tag
        if index >= 5_000_000 or eof or not 0 <= code <= 1071:
            raise ValueError
        if isinstance(value, str) and '\x00' in value:
            raise ValueError
        if code in DOUBLE and not isfinite(float(value)):
            raise ValueError
        if section == '':
            if code != 2 or not value or value in sections:
                raise ValueError
            section = value
            sections.add(section)
        elif tag == (0, 'SECTION'):
            if section is not None:
                raise ValueError
            section = ''
        elif tag == (0, 'EOF'):
            if section is not None or 'ENTITIES' not in sections:
                raise ValueError
            eof = True
        elif section is None:
            raise ValueError
        elif tag == (0, 'ENDSEC'):
            section = None
        elif section in ('BLOCKS', 'ENTITIES') and code == 5:
            handle = value.upper()
            if not re.fullmatch('[0-9A-F]{1,32}', handle) or int(handle, 16) == 0 or handle in handles:
                raise ValueError
            handles.add(handle)
        yield tag
    if not eof:
        raise ValueError


def read_dxf(path: Path) -> Drawing:
    try:
        if is_binary_dxf_file(str(path)):
            tags = binary_tags_loader(path.read_bytes(), errors='strict')
            doc = Drawing.load(_checked(tags))
        elif is_dxf_file(str(path)):
            encoding = dxf_file_info(path).encoding
            with path.open(encoding=encoding, errors='strict') as stream:
                doc = Drawing.load(_checked(ascii_tags_loader(stream)))
                if any(line.strip() for line in stream):
                    raise ValueError
        else:
            raise ValueError
        # 部分缺字段的实体会由 ezdxf 属性访问器补默认值，不能拿默认半径或坐标当原图证据。
        for entity in doc.entitydb.values():
            dxf = entity.dxf
            if entity.dxftype() in ('CIRCLE', 'ARC') and (not dxf.hasattr('center') or dxf.get('radius', 0) <= 0):
                raise ValueError
            if entity.dxftype() == 'LINE' and not (dxf.hasattr('start') and dxf.hasattr('end')):
                raise ValueError
        audit = doc.audit()
        if audit.errors or audit.fixes or not any(len(layout) for layout in doc.layouts):
            raise ValueError
        return normalize_drawing(doc)
    except Exception:
        raise ValueError('DXF 文件无效、内容不完整或需要修复。') from None
