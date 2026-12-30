"""将端视块的文字排成带旋转包围盒的本地字串。"""

from dataclasses import dataclass
from math import isfinite
import re
from unicodedata import east_asian_width
from xml.etree import ElementTree as ET

from ezdxf.colors import RGB, aci2rgb
from ezdxf.lldxf.encoding import decode_dxf_unicode
from ezdxf.math import Vec2
from ezdxf.render.mleader import get_style
from ezdxf.tools.text import MTextContext, MTextParser, TokenType, plain_text


def ink(aci: int) -> RGB:
    """ACI 7 在白底纸张上用黑色。"""
    return RGB(0, 0, 0) if aci == 7 else aci2rgb(aci)


@dataclass(frozen=True)
class Label:
    kind: str
    color: RGB
    text: str
    origin: Vec2
    angle: float
    height: float
    width: float

    @property
    def points(self) -> list:
        # 预留字母下伸部及中文字体边距，旋转后再取轴对齐包围盒。
        h = self.height
        return [tuple(self.origin + Vec2(x, y).rotate_deg(self.angle))
                for x in (-0.08 * h, self.width + 0.08 * h) for y in (-0.35 * h, 1.2 * h)]

    def paint(self, parent, pixel, scale, segments, boxes, rotation=0) -> None:
        xs, ys = zip(*(pixel(p) for p in self.points))
        boxes.append((min(xs), min(ys), max(xs), max(ys)))
        if parent is None:
            return
        x, y = pixel(self.origin)
        node = ET.SubElement(parent, 'text', x=str(x), y=str(y), fill=self.color.to_hex(),
                             transform=f'rotate({-self.angle - rotation} {x} {y})', textLength=str(self.width * scale),
                             lengthAdjust='spacingAndGlyphs', attrib={'data-kind': self.kind,
                             'font-size': str(self.height * scale * 1.2), 'xml:space': 'preserve'})
        node.text = self.text


def leader_text_frame(entity, runs):
    """在文字自身坐标系给整段 MTEXT 加一个框，保留实际换行和公差栈。"""
    if not get_style(entity, entity.doc).get('has_text_frame'):
        return []
    gap = entity.context.landing_gap_size
    if not 0 <= gap <= 1e12:
        raise ValueError('多重引线文字框间距异常')
    origin, angle = runs[0].origin, runs[0].angle
    points = [(Vec2(point) - origin).rotate_deg(-angle) for run in runs for point in run.points]
    xs, ys = zip(*points)
    # 基线末端与文字插入点相隔 landing_gap，字形边距已包含在 Label.points。
    pad = max(0, gap - 0.08 * runs[0].height)
    left, right = min(xs) - pad, max(xs) + pad
    bottom, top = min(ys) - pad, max(ys) + pad
    corners = [(left, bottom), (right, bottom), (right, top), (left, top), (left, bottom)]
    return [tuple(origin + Vec2(p).rotate_deg(angle)) for p in corners]


def _advance(text, height, factor):
    return height * factor * sum(1.2 if east_asian_width(c) in 'WF' else 0.75 for c in text)


def _mtext(text, height, color):
    # LibreDWG 可输出空公差栈。先处理栈分隔符，避免 ^; 被解析为控制字符。
    text = re.sub(r'\\S\s*[\^/#]\s*;', '', text)
    text = re.sub(r'(\\S[^;^]*\^)(?=\S)', r'\1 ', text)
    ctx = MTextContext()
    ctx.cap_height = height
    ctx.rgb = color
    for token in MTextParser(text, ctx):
        style = token.ctx
        rgb = style.rgb or (ink(style.aci) if 0 < style.aci < 256 else color)
        h, factor = style.cap_height, style.width_factor
        if not (0 < h <= 1e6 and 0 < factor <= 100):
            raise ValueError('标注文字比例异常')
        if token.type in (TokenType.NEW_PARAGRAPH, TokenType.NEW_COLUMN, TokenType.WRAP_AT_DIMLINE):
            yield None
            continue
        if token.type == TokenType.STACK:
            upper, lower, separator = token.data
            if separator == '^':
                runs = [(upper, 0.25 * h), (lower, -1.1 * h)]
                yield [(s, rgb, h, _advance(s, h, factor), dy) for s, dy in runs if s]
                continue
            value = upper + ('/' if separator else '') + lower
        elif token.type == TokenType.WORD:
            value = token.data
        else:
            value = '    ' if token.type == TokenType.TABULATOR else ' '
        yield [(value, rgb, h, _advance(value, h, factor), 0)]


def _rows(tokens, width):
    rows, line, x = [], [], 0
    for runs in tokens:
        advance = max((run[3] for run in runs or ()), default=0)
        if runs is None or (width and line and x + advance > width):
            rows.append((x, line))
            x, line = 0, []
        if not runs:
            continue
        for text, rgb, height, length, dy in runs:
            if line and len(runs) == 1 and not dy:
                left, previous_dy, previous, fill, size, used = line[-1]
                if not previous_dy and fill == rgb and size == height and abs(left + used - x) < 1e-9:
                    line[-1] = (left, dy, previous + text, rgb, height, used + length)
                    continue
            line.append((x, dy, text, rgb, height, length))
        x += advance
    rows.append((x, line))
    return rows


def labels(entity, color: RGB):
    """只排版图元实际携带的字符，绝不从测量值补写尺寸。"""
    dxf = entity.dxf
    kind = entity.dxftype()
    raw = entity.text if kind == 'MTEXT' else dxf.text
    if len(raw) > 2048:
        raise ValueError('单条标注文字过长')
    text = decode_dxf_unicode(raw).strip()
    if re.search(r'[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]', text):
        raise ValueError('标注文字含非法字符')
    if kind == 'MTEXT':
        anchor = dxf.insert
        angle = entity.get_rotation()
        height = dxf.char_height
        row, column = divmod(dxf.attachment_point - 1, 3)
        rows = _rows(_mtext(text, height, color), dxf.width)
        spacing = height * dxf.line_spacing_factor * 5 / 3
        baseline = (height + spacing * (len(rows) - 1)) * row / 2 - height
    else:
        align, anchor, end = entity.get_placement()
        angle, height = dxf.rotation, dxf.height
        text = plain_text(text)
        width = _advance(text, height, dxf.width)
        column = dxf.halign
        if align.name in ('FIT', 'ALIGNED') and width:
            delta = Vec2(end) - Vec2(anchor)
            if align.name == 'ALIGNED':
                height *= delta.magnitude / width
            angle, width, column = delta.angle_deg, delta.magnitude, 0
        if align.name == 'MIDDLE':
            column, baseline = 1, -height / 2
        else:
            baseline = (0, 0, -height / 2, -height)[dxf.valign]
        spacing = 0
        rows = [(width, [(0, 0, text, color, height, width)])] if text else []
    if not isfinite(angle) or not 0 < height <= 1e6 or not abs(anchor.z) <= 1e-6:
        raise ValueError('标注文字方向、位置或字高无效')
    for index, (length, runs) in enumerate(rows):
        for x, dy, value, rgb, h, width in runs:
            if not value.strip():
                continue
            if not width > 0:
                raise ValueError('标注文字宽度无效')
            offset = Vec2(x - column * length / 2, baseline - index * spacing + dy)
            yield Label(kind, rgb, value, Vec2(anchor) + offset.rotate_deg(angle), angle, h, width)
