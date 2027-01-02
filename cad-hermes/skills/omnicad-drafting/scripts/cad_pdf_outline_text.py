"""Recover complete CAD text runs painted as a single compound PDF path."""

from collections import defaultdict
from collections.abc import Iterator
from dataclasses import dataclass
from functools import lru_cache
from math import atan2, degrees
import os
from pathlib import Path
from string import ascii_letters, digits, punctuation

import numpy as np
from pypdf import PageObject
from pypdf.errors import PdfReadError

from cad_source_pdf_holes import _MAX_BYTES, _MAX_OPERATIONS, _MAX_PATHS, _clip_box, _layer_operations
from cad_valve_connection_pdf import _multiply, _transform


_CHARS = (
    ascii_letters + digits + punctuation + 'Øø×°±≤≥μΦαβΔ，。；：（）、·□'
    '分度圆首孔组位置逆顺时针均布通盲螺纹深正背面前后左右端大头小锥形柱沉销'
    '法兰凸台密封剖视图基准平行垂直同轴径向跳动公差尺寸中心角起始间距数量'
    '阶梯阀杆主及加工详待程复核方键槽宽长配合倒棱退刀两处段肩外内螺距牙底'
    '粗糙表硬材料技术要求去毛刺未注锐边钝半全局部放比例厚高总对称线孔口钻攻'
    '有效旋穿止见侧另一标记扁切截沿周等单个为与和每至过盈隙排算尖转按缘计'
    '草稿样例来源存在定横从看保护作完整自体不含附另参考设计检验测量取值'
)
_FILL = {b'f', b'F', b'f*', b'B', b'B*', b'b', b'b*'}
_MAX_FILLS = 4096
_MAX_POINTS = 8192
_MAX_RUN = 256


def _operations(page: PageObject, resources: dict) -> list:
    stream = page.get_contents()
    if stream is None or len(stream.get_data()) > _MAX_BYTES:
        return []
    operations = stream.operations
    if len(operations) > _MAX_OPERATIONS:
        return []
    if sum(op in (b'm', b're') for _, op in operations) > _MAX_PATHS:
        return []
    if not 0 < sum(op in _FILL for _, op in operations) <= _MAX_FILLS:
        return []
    if '/Properties' in resources:
        # The shared layer pass suppresses hidden stroke paints, including B.
        # Map fill-only paints to B for that pass without mutating the PDF.
        paints = [(args, b'B' if op in _FILL else op) for args, op in operations]
        return _layer_operations(page, paints, resources)
    return operations


def _inside(points: np.ndarray, clip: tuple) -> bool:
    low, high = points.min(axis=0), points.max(axis=0)
    return (clip[0] <= low[0] < high[0] <= clip[2] and
            clip[1] <= low[1] < high[1] <= clip[3])


def _fills(page: PageObject) -> Iterator[tuple[str, np.ndarray]]:
    resources = page['/Resources'] if '/Resources' in page else {}
    styles = resources['/ExtGState'] if '/ExtGState' in resources else {}
    clip = tuple(map(float, page.cropbox))
    visible = True
    matrix = (1, 0, 0, 1, 0, 0)
    stack = []
    codes, points = [], []
    start = None
    valid = True
    for args, op in _operations(page, resources):
        if op == b'q':
            stack.append((matrix, clip, visible))
        elif op == b'Q' and stack:
            matrix, clip, visible = stack.pop()
        elif op == b'gs' and args[0] in styles:
            style = styles[args[0]]
            if '/ca' in style:
                visible = float(style['/ca']) > 0
        elif op == b'cm':
            matrix = _multiply(matrix, tuple(map(float, args)))
        elif op == b're' and valid:
            if len(points) + 4 > _MAX_POINTS or len(args) != 4:
                valid = False
                continue
            x, y, w, h = map(float, args)
            points.extend(_transform(matrix, p) for p in (
                (x, y), (x + w, y), (x + w, y + h), (x, y + h)))
            codes.append('re')
        elif op in (b'W', b'W*'):
            clip = _clip_box(clip, [points]) if valid else ()
        elif op in (b'm', b'l', b'c') and valid:
            count = 3 if op == b'c' else 1
            if len(points) + count > _MAX_POINTS or len(args) != 2 * count:
                valid = False
                continue
            codes.append(op.decode() * count)
            for i in range(0, len(args), 2):
                points.append(_transform(matrix, args[i:i + 2]))
            if op == b'm':
                start = points[-1]
        elif op == b'h' and valid and start is not None:
            if start != points[-1]:
                codes.append('l')
                points.append(start)
        elif op in (b'v', b'y'):
            valid = False
        elif op in _FILL or op in (b'n', b'S', b's'):
            if (op in _FILL and clip and visible and valid and 're' not in codes
                    and 5 < len(points) <= _MAX_POINTS):
                vertices = np.array(points, dtype=float)
                if _inside(vertices, clip):
                    yield ''.join(codes), vertices
            codes, points = [], []
            start = None
            valid = True


@dataclass
class _Glyph:
    char: str
    codes: str
    points: np.ndarray
    advance: float


def _template(char, path, advance) -> _Glyph:
    """Expand quadratic controls into the cubic controls written by Matplotlib."""
    codes, points = [], []
    for vertices, code in path.iter_segments(simplify=False):
        if code == path.CURVE3:
            control, end = vertices.reshape(2, 2)
            points.extend(((points[-1] + 2 * control) / 3, (end + 2 * control) / 3, end))
            codes.append('ccc')
        elif code == path.CURVE4:
            points.extend(vertices.reshape(3, 2))
            codes.append('ccc')
        else:
            points.append(vertices)
            codes.append('m' if code == path.MOVETO else 'l')
    return _Glyph(char, ''.join(codes), np.array(points), advance)


@lru_cache(maxsize=2)
def _alphabets(chinese: str):
    from ezdxf.fonts import fonts
    from ezdxf.fonts.font_manager import get_ttf_font_face
    from ezdxf.npshapes import to_matplotlib_path
    from fontTools.ttLib import TTLibError

    from cad_pdf import _CadTextRenderer, _has_outline

    configured = Path(chinese)
    if configured.is_file():
        try:
            face = get_ttf_font_face(configured)
        except (OSError, TTLibError):
            return []
        fonts.font_manager._font_cache.add_entry(configured, face)
    names = (configured.name or 'simhei.ttf', 'STXIHEI.TTF', 'arial.ttf')
    faces = [fonts.get_font_face(name) for name in names]
    renderer = _CadTextRenderer(faces[1], faces[0])
    result = []
    for face in dict.fromkeys(faces):
        font = renderer.get_font(face)
        if not isinstance(font, fonts.TrueTypeFont):
            continue
        cache = font.glyph_cache
        scale = cache.get_scaling_factor(1)
        index = defaultdict(list)
        for char in dict.fromkeys(_CHARS):
            if not _has_outline(font, char) and not renderer._replacement(font, char):
                continue
            paths = renderer.get_text_glyph_paths(char, face)
            glyph = _template(char, to_matplotlib_path(paths), cache.get_glyph_width(char) * scale)
            index[glyph.codes.split('m')[1]].append(glyph)
        result.append((index, cache.get_glyph_width(' ') * scale))
    return result


def _fit(glyph: _Glyph, points: np.ndarray) -> np.ndarray | None:
    # A single baseline, width factor and cap height apply to the entire run.
    source = glyph.points - glyph.points.mean(axis=0)
    target = points - points.mean(axis=0)
    axes, _, rank, _ = np.linalg.lstsq(source, target, rcond=None)
    width, height = np.linalg.norm(axes, axis=1)
    if rank < 2 or height <= 0 or not 0.45 <= width / height <= 1.8:
        return None
    if np.linalg.det(axes) < 0 or abs(axes[0] @ axes[1]) > 0.002 * width * height:
        return None
    if np.max(np.abs(source @ axes - target)) > height * 0.0005:
        return None
    return axes


def _matches(codes, points, index, space) -> Iterator[tuple[str, float]]:
    contours = codes.split('m')[1:]
    if not codes.startswith('m') or not space:
        return
    for first in index.get(contours[0], ()):
        if not codes.startswith(first.codes):
            continue
        axes = _fit(first, points[:len(first.points)])
        if axes is None:
            continue
        local = (points - points[0]) @ np.linalg.inv(axes) + first.points[0]
        offset = len(first.points)
        pos = first.advance
        text = first.char
        contour = first.codes.count('m')
        while offset < len(points) and len(text) < _MAX_RUN:
            if codes[offset] != 'm':
                break
            candidates = []
            for glyph in index.get(contours[contour], ()):
                if not codes.startswith(glyph.codes, offset):
                    continue
                delta = local[offset:offset + len(glyph.points)] - glyph.points
                spaces = round((delta[0, 0] - pos) / space)
                if not 0 <= spaces <= 8:
                    continue
                start = pos + spaces * space
                if np.max(np.abs(delta - (start, 0))) < 0.003:
                    candidates.append((glyph, spaces, start))
            if len(candidates) != 1:
                break
            glyph, spaces, start = candidates[0]
            text += ' ' * spaces + glyph.char
            pos = start + glyph.advance
            offset += len(glyph.points)
            contour += glyph.codes.count('m')
        if offset == len(points) and len(text) <= _MAX_RUN:
            angle = degrees(atan2(axes[0, 1], axes[0, 0]))
            yield text, round(angle, 3) % 360


def _recognize(page: PageObject) -> list[dict]:
    result = []
    chinese = os.environ.get('HALV_CAD_CHINESE_FONT', '')
    for codes, points in _fills(page):
        matches = {match for index, space in _alphabets(chinese)
                   for match in _matches(codes, points, index, space)}
        if len(matches) == 1:
            text, angle = matches.pop()
            box = _ink_box(codes, points)
            result.append(dict(text=text, box=box, angle=angle))
    return result


def _ink_box(codes: str, points: np.ndarray) -> tuple:
    from matplotlib.path import Path as PlotPath

    # Control points can lie outside the printed ink, especially after rotation.
    table = {'m': PlotPath.MOVETO, 'l': PlotPath.LINETO, 'c': PlotPath.CURVE4}
    path = PlotPath(points, [table[code] for code in codes])
    return tuple(path.get_extents().extents.tolist())


def outline_text(page: PageObject) -> list[dict]:
    """Return visible whole fills in original PDF coordinates with CCW baseline angles.

    Each box is (left, bottom, right, top) before CropBox translation or page
    rotation. Unsupported, ambiguous or partially clipped runs are omitted.
    """
    try:
        return _recognize(page)
    except (PdfReadError, ValueError, TypeError, IndexError, KeyError, OverflowError, np.linalg.LinAlgError):
        # An unsupported stream cannot supply reliable partial evidence.
        return []
