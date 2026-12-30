"""以端视轴线和通孔投影复核盲法兰的侧视轮廓及分解英寸标注。"""

from math import dist, isclose, isfinite
import re

from ezdxf.math import Matrix44, Vec3

from cad_flange_scale import EPS, _arrow, _arrow_outline, _check, _check_ref, _require


def _blocks(doc, refs, anchor):
    # 严格限定单套同基点侧视，不跨不同原点挑选看似吻合的轮廓、标注。
    dimensions = [r for r in refs if dist(r.dxf.insert, anchor.dxf.insert) > EPS
                  and len(r.block().query('SOLID'))]
    _require(len(dimensions) == 3)
    origin = dimensions[0].dxf.insert
    scale = dimensions[0].dxf.xscale
    _require(1e-4 <= scale <= 1e4)
    group = [r for r in refs if dist(r.dxf.insert, origin) <= EPS]
    _require(len(group) == 6 and all(r in group for r in dimensions))
    profiles = [r for r in group if r not in dimensions]
    for ref in group:
        _check_ref(doc, ref, origin, scale)
        # 绕基点做 XY 等比缩放时可保留原 Z 比例，六块仍须有同一个正向变换。
        _require(isclose(ref.dxf.zscale, dimensions[0].dxf.zscale) and isclose(ref.dxf.xscale, scale))
        _require(ref.dxf.rotation == anchor.dxf.rotation and len(ref.block()) <= 11)
        for e in ref.block():
            _check(doc, e)
            _require(e.dxftype() in ('LINE', 'SOLID', 'POLYLINE', 'TEXT') and not e.dxf.thickness)
            if e.dxftype() == 'LINE':
                for p in (e.dxf.start, e.dxf.end):
                    _require(all(map(isfinite, p)) and abs(p.z) <= EPS)
    _require(all(all(e.dxftype() == 'LINE' for e in ref.block()) for ref in profiles))
    profiles.sort(key=lambda r: min(e.dxf.start.x for e in r.block()))
    return profiles, dimensions, scale


def _same(a, b, p, q):
    return ((dist(a, p) <= EPS and dist(b, q) <= EPS)
            or (dist(a, q) <= EPS and dist(b, p) <= EPS))


def _contour(ref, vertices):
    remaining = list(ref.block())
    _require(len(remaining) == len(vertices))
    for i, p in enumerate(vertices):
        matches = [e for e in remaining if _same(e.dxf.start, e.dxf.end, (*p, 0), (*vertices[i - 1], 0))]
        _require(len(matches) == 1)
        remaining.remove(matches[0])


def _model_edges(doc, ref, radius, inner, outer, face, height, thickness):
    # 同图模型空间保留了精度更高的实体边。使用独立实测值，避免块内单精度尾差改变舍入结果。
    inverse = ref.matrix44()
    inverse.inverse()
    lines = [(e, inverse.transform(e.dxf.start), inverse.transform(e.dxf.end))
             for e in doc.modelspace().query('LINE')]

    def span(y, left, right):
        # 顶面和台肩可能拆成多段，检查连续覆盖，防止仅缩放了部分模型边。
        pieces = []
        for entity, a, b in lines:
            if max(abs(a.y - y), abs(b.y - y), abs(a.z), abs(b.z)) > EPS:
                continue
            start, end = sorted((a.x, b.x))
            if end <= left + EPS or start >= right - EPS:
                continue
            _check(doc, entity)
            _require(not entity.dxf.thickness and end - start > EPS)
            pieces.append((start, end))
        cursor = left
        for start, end in sorted(pieces):
            _require(abs(start - cursor) <= EPS)
            cursor = end
        _require(abs(cursor - right) <= EPS)

    def measure(p, q):
        matches = [e for e, a, b in lines if _same(a, b, (*p, 0), (*q, 0))]
        _require(len(matches) == 1)
        edge = matches[0]
        _check(doc, edge)
        _require(not edge.dxf.thickness)
        return dist(edge.dxf.start, edge.dxf.end)

    span(thickness, -radius, radius)
    span(0, -radius, -face)
    span(0, face, radius)
    depths = [measure((x, 0), (x, thickness)) for r in (radius, inner, outer) for x in (-r, r)]
    raises = [measure((x, 0), (x, -height)) for x in (-face, face)]
    for values in (depths, raises):
        _require(max(values) - min(values) <= EPS * ref.dxf.xscale)
    diameter = measure((-face, -height), (face, -height))
    return dict(thickness=depths[0], faceDiameter=diameter, faceHeight=raises[0])


def _profile(doc, profiles, anchor, outer, holes):
    left, middle, right = profiles
    end_scale = anchor.dxf.xscale
    inverse = anchor.matrix44()
    inverse.inverse()
    origin = inverse.transform(middle.dxf.insert)
    radius = outer.dxf.radius / end_scale
    points = [inverse.transform(h.dxf.center) for h in holes]
    section = sorted(p.x for p in points if abs(p.y) <= EPS)
    hole = holes[0].dxf.radius / end_scale
    _require(len(section) == 2 and abs(sum(section)) <= EPS
             and all(abs(p.y) <= EPS or abs(p.y) > hole + EPS for p in points))
    inner, rim = section[1] - hole, section[1] + hole
    vertices = [p for e in middle.block() for p in (e.dxf.start, e.dxf.end)]
    thickness = max(p.y for p in vertices)
    height = -min(p.y for p in vertices)
    face = max(p.x for p in vertices if abs(p.y + height) <= EPS)
    # 端视反变换后的轴线位置用端视单位，侧视厚度须先换算到同一坐标系。
    top = origin.y + thickness * middle.dxf.xscale / end_scale
    _require(abs(origin.x) <= EPS and abs(origin.z) <= EPS and top < -radius - EPS
             and min(thickness, height, face, inner - face, radius - rim) > EPS)
    for ref, a, b in ((left, -radius, -rim), (right, rim, radius)):
        _contour(ref, [(a, 0), (a, thickness), (b, thickness), (b, 0)])
    _contour(middle, [(inner, 0), (face, 0), (face, -height), (-face, -height),
                      (-face, 0), (-inner, 0), (-inner, thickness), (inner, thickness)])
    raw = _model_edges(doc, middle, radius, inner, rim, face, height, thickness)
    # 每项按测量轴排序，第二坐标是尺寸界线所对应的实体边端点。
    limits = {'faceDiameter': ((-face, -height), (face, -height)),
              'thickness': ((0, radius), (thickness, radius)),
              'faceHeight': ((-height, face), (0, radius))}
    return raw, limits


def _arrows(block):
    outlines = list(block.query('POLYLINE'))
    solids = list(block.query('SOLID'))
    _require(len(solids) == len(outlines) == 2)
    arrows = []
    for solid in solids:
        tip, base, vertices = _arrow(solid, Matrix44(), 2 * EPS)
        _require(all(abs(p.z) <= EPS for p in vertices))
        _arrow_outline(outlines, Matrix44(), vertices)
        arrows.append((tip, base))
    return arrows


def _text(block, diameter):
    texts = sorted(block.query('TEXT'), key=lambda e: e.dxf.insert.x)
    _require(len(texts) == (3 if diameter else 2))
    if diameter:
        _require(texts[0].plain_text().strip() in ('Ø', '⌀'))
    number, unit = texts[-2:]
    digits = number.plain_text().strip()
    _require(unit.plain_text().strip() in ('"', '″') and re.fullmatch(r'[0-9]{1,8}(?:\.[0-9]{1,8})?', digits))
    first = texts[0].dxf
    for index, text in enumerate(texts):
        d = text.dxf
        _require(d.halign == 5 and not d.valign and not d.rotation and not d.oblique
                 and not d.text_generation_flag and EPS < d.height < 1000 and abs(d.height - first.height) <= EPS
                 and d.align_point.x > d.insert.x and abs(d.insert.y - first.insert.y) <= EPS
                 and abs(d.insert.y - d.align_point.y) <= EPS and max(abs(d.insert.z), abs(d.align_point.z)) <= EPS)
        if index:
            gap = d.insert.x - texts[index - 1].dxf.align_point.x
            _require(abs(gap) <= EPS if text is unit else -EPS <= gap <= 2 * d.height)
    center = first.insert.lerp(unit.dxf.align_point) + Vec3(0, first.height / 2)
    width = unit.dxf.align_point.x - first.insert.x
    return number.dxf.handle, float(digits), len(digits.partition('.')[2]), center, first.height, width


def _lines(block, arrows, axis, limits, height):
    # 所有线必须一一匹配。界线从轮廓留空后伸过箭尖，尺寸线则连接箭底。
    cross = 1 - axis
    lines = [(e.dxf.start, e.dxf.end) for e in block.query('LINE')]
    _require(len(lines) == 4)
    offsets = []
    ends = []
    for (tip, base), (target, edge) in zip(arrows, limits):
        _require(abs(tip[axis] - target) <= EPS and abs(tip[cross] - base[cross]) <= 2 * EPS)
        extensions = [(a, b) for a, b in lines if max(abs(a[axis] - target), abs(b[axis] - target)) <= EPS]
        _require(len(extensions) == 1)
        lines.remove(extensions[0])
        near, far = sorted(extensions[0], key=lambda p: abs(p[cross] - edge))
        sign = 1 if axis else -1
        _require(sign * (tip[cross] - near[cross]) > EPS)
        offsets.extend([sign * (near[cross] - edge), sign * (far[cross] - tip[cross])])
        stems = [(a, b) for a, b in lines if min(dist(a, base), dist(b, base)) <= 2 * EPS]
        _require(len(stems) == 1)
        lines.remove(stems[0])
        end = max(stems[0], key=lambda p: dist(p, base))
        _require(abs(end[cross] - tip[cross]) <= EPS and (end[axis] - base[axis]) * (base[axis] - tip[axis]) > 0)
        ends.append(end[axis])
    _require(min(offsets) > EPS and max(offsets) <= 2 * height and max(offsets) - min(offsets) <= 2 * EPS)
    return ends


def _reading(ref, limits, raw, scale):
    block = ref.block()
    arrows = _arrows(block)
    diameter = abs(arrows[0][0].y - arrows[1][0].y) <= EPS
    axis = 0 if diameter else 1
    arrows.sort(key=lambda pair: pair[0][axis])
    (low, base1), (high, base2) = arrows
    _require(abs(low[1 - axis] - high[1 - axis]) <= EPS and low[axis] < high[axis])
    if diameter:
        _require(low.x < base1.x < base2.x < high.x)
        key = 'faceDiameter'
    else:
        _require(base1.y < low.y < high.y < base2.y)
        key = 'thickness' if high.y > EPS else 'faceHeight'
    handle, value, decimals, center, height, width = _text(block, diameter)
    ends = _lines(block, arrows, axis, limits[key], height)
    _require(abs(center.x - (low.x + high.x) / 2) <= 2 * EPS)
    gap = None
    if key == 'faceHeight':
        gap = ends[0] - (center.y + height / 2)
        _require(0 < gap <= 2 * height)
    else:
        _require(abs(center.y - (low.y + high.y) / 2) <= 2 * EPS)
        _require(abs(sum(ends) - low[axis] - high[axis]) <= 2 * EPS)
        if diameter:
            gap = (ends[1] - ends[0] - width) / 2
            _require(0 < gap <= 2 * height)
    _require(value > 0 and abs(raw[key] / scale - value) <= 0.5 * 10 ** -decimals + 1e-10)
    reading = dict(raw=round(raw[key], 10), value=value, insertHandle=ref.dxf.handle,
                   textHandle=handle, decimals=decimals)
    return key, reading, gap


def side_scale(doc, refs, anchor, outer, holes):
    profiles, dimensions, scale = _blocks(doc, refs, anchor)
    raw, limits = _profile(doc, profiles, anchor, outer, holes)
    readings, gaps = {}, []
    for ref in dimensions:
        key, reading, gap = _reading(ref, limits, raw, scale)
        _require(key not in readings)
        readings[key] = reading
        if gap is not None:
            gaps.append(gap)
    # 突面高度文字外置，必须与直径文字使用相同的尺寸线留白。
    _require(readings.keys() == limits.keys() and abs(gaps[0] - gaps[1]) <= 2 * EPS)
    return dict(scale=scale, profileHandles=[r.dxf.handle for r in profiles], **readings)
