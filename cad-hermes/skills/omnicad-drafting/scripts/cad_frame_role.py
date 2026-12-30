"""图框与标题栏的块名、图层名判定，供读图和投影识别共用。"""

import re

from ezdxf.lldxf.encoding import decode_dxf_unicode


# 英文 FRAME 也可指机架，仅接受独立名称或明确的图纸、图幅组合。
_PREFIX = r'(?:CAD|ISO|GB|DIN|ANSI|DWG|DRAWING|SHEET|PAPER|[AZ0-9])*'
_FRAME = re.compile(_PREFIX + r'(?:BORDER|FRAME)(?:LINE|A[0-6]|ISO|GB|DIN|ANSI|\d)*[A-E]?')
_TITLE = re.compile(_PREFIX + r'TITLE(?:BLOCK|BOX|BAR|FRAME)?(?:A[0-6]|\d)*[A-E]?')


def frame_role(name: str) -> str | None:
    key = re.sub(r'[\s_.-]+', '', decode_dxf_unicode(name).upper())
    if any(s in key for s in ('标题栏', '标题框', '图签')) or _TITLE.fullmatch(key):
        return 'title'
    if '图框' in key or '图纸边框' in key or key == '图幅' or _FRAME.fullmatch(key):
        return 'frame'
    return None
