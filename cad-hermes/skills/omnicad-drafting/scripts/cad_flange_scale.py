"""无原生尺寸时，只读复核模型圆与分解的英寸直径标注。"""

from math import atan2, dist, isclose, isfinite, sin, tau
import re

from cad_external_transform import planar_ref
from cad_external_views import _continuous
from cad_flange_candidate import _HANDLE, _TEXT, _unsafe
from cad_frame_role import frame_role


EPS = 1e-7


def _require(condition):
    if not condition:
        raise ValueError('缺少唯一、完整的英寸直径证据')


def _check(doc, entity):
    d = entity.dxf
    _require(_HANDLE.fullmatch(d.handle) and doc.entitydb.get(d.handle) is entity
             and not frame_role(d.layer) and _continuous(doc, entity)
             and d.get('extrusion', (0, 0, 1)) == (0, 0, 1))


def _scan(doc):
    circles, refs, anchors = [], [], []
    budget = 10000
    for layout in doc.layouts:
        budget -= len(layout)
        _require(budget >= 0)
        for entity in layout:
            kind = entity.dxftype()
            _require(kind != 'DIMENSION')
            if kind in _TEXT:
                _require(not _unsafe(entity.plain_text()))
            if kind == 'CIRCLE' and layout.is_modelspace:
                d = entity.dxf
                _require(len(circles) < 512 and all(map(isfinite, (*d.center, d.radius))) and d.radius > EPS)
                circles.append(entity)
            if kind != 'INSERT':
                continue
            block = entity.block()
            _require(block and not block.block.is_xref and not block.block.is_xref_overlay)
            budget -= len(block) + len(entity.attribs)
            _require(budget >= 0 and not _unsafe(entity.dxf.name))
            words = []
            for item in (*block, *entity.attribs):
                _require(item.dxftype() not in ('INSERT', 'DIMENSION'))
                if item.dxftype() in _TEXT:
                    text = item.plain_text().strip().upper()
                    _require(not _unsafe(text))
                    words.append(text)
            _require(not _unsafe(' '.join(words)))
            if 'BOLT CIRCLE' in words:
                _require(layout.is_modelspace)
                anchors.append(entity)
            if layout.is_modelspace:
                refs.append(entity)
    _require(len(anchors) == 1)
    return circles, refs, anchors[0]


def _pattern(doc, circles, center):
    centered = [c for c in circles if dist(c.dxf.center, center) <= EPS]
    _require(len(centered) == 1)
    outer = centered[0]
    radius = outer.dxf.radius
    holes = [c for c in circles if c is not outer and dist(c.dxf.center.xy, center.xy) <= radius + c.dxf.radius + EPS]
    _require(3 <= len(holes) <= 256)
    for circle in [outer, *holes]:
        _check(doc, circle)
        d = circle.dxf
        _require(not d.thickness and abs(d.center.z - center.z) <= EPS)
    pitch = dist(holes[0].dxf.center, center)
    size = holes[0].dxf.radius
    _require(pitch * sin(tau / (2 * len(holes))) > size + EPS and pitch + size < radius - EPS)
    angles = []
    for hole in holes:
        delta = hole.dxf.center - center
        _require(abs(delta.magnitude - pitch) <= EPS and abs(hole.dxf.radius - size) <= EPS)
        angles.append(atan2(delta.y, delta.x) % tau)
    angles.sort()
    for index, angle in enumerate(angles):
        _require(abs((angle - angles[index - 1]) % tau - tau / len(holes)) <= EPS)
    return outer, holes, pitch


def _arrow(solid, matrix, tolerance):
    # 实心三角形的短边是箭底，另一个顶点才是落点。
    d = solid.dxf
    vertices = list(dict.fromkeys(matrix.transform(v) for v in (d.vtx0, d.vtx1, d.vtx2, d.vtx3)))
    _require(len(vertices) == 3 and all(isfinite(x) for v in vertices for x in v))
    tip = max(vertices, key=lambda p: sum(dist(p, q) for q in vertices))
    a, b = [v for v in vertices if v != tip]
    _require(EPS < dist(a, b) < dist(a, tip) and abs(dist(a, tip) - dist(b, tip)) < tolerance)
    return tip, a.lerp(b), vertices


def _arrow_outline(outlines, matrix, vertices):
    shapes = [e for e in outlines if e.is_closed and e.is_2d_polyline and len(e) == 3
              and all(not v.dxf.bulge for v in e.vertices)
              and all(any(dist(matrix.transform(v), p) <= EPS for v in e.points()) for p in vertices)]
    _require(len(shapes) == 1)
    outlines.remove(shapes[0])


def _label(texts, pitch):
    texts.sort(key=lambda e: e.dxf.insert.x)
    if pitch:
        notes = [e for e in texts if e.plain_text().strip().upper() == 'BOLT CIRCLE']
        _require(len(notes) == 1)
        texts.remove(notes[0])
    _require(len(texts) == 3)
    symbol, number, unit = texts
    _require(symbol.plain_text().strip() in ('Ø', '⌀') and unit.plain_text().strip() in ('"', '″'))
    digits = number.plain_text().strip()
    _require(re.fullmatch(r'[0-9]{1,8}(?:\.[0-9]{1,8})?', digits) and float(digits) > 0)
    origin = symbol.dxf.insert
    height = symbol.dxf.height
    _require(EPS < height < 1000)
    for text in texts:
        d = text.dxf
        _require(abs(d.insert.y - origin.y) <= EPS and abs(d.height - height) <= EPS
                 and 0 <= d.insert.x - origin.x < 16 * height)
    for first, second in zip(texts, texts[1:]):
        end = first.dxf.align_point if first.dxf.halign == 5 else first.dxf.insert
        _require(-EPS <= second.dxf.insert.x - end.x <= (2 if first.dxf.halign == 5 else 12) * height)
    if pitch:
        note = notes[0].dxf.insert
        _require(abs(note.x - origin.x) <= height and 0 < origin.y - note.y <= 3 * height)
    return number.dxf.handle, float(digits)


def _leader(lines, texts, arrows, matrix, tolerance):
    # 水平折尾须紧邻整行文字，另一端沿箭头轴线接至箭尖或箭底。
    origin = texts[0].dxf.insert
    height = texts[0].dxf.height
    right = texts[-1].dxf.align_point if texts[-1].dxf.halign == 5 else texts[-1].dxf.insert
    for line in lines:
        a, b = sorted((line.dxf.start, line.dxf.end), key=lambda p: p.x)
        if abs(a.y - b.y) > EPS or abs(a.y - origin.y - height / 2) > EPS:
            continue
        if 0 <= origin.x - b.x <= height:
            elbow = matrix.transform(a)
        elif 0 <= a.x - right.x <= height:
            elbow = matrix.transform(b)
        else:
            continue
        for stem in lines:
            if stem is line:
                continue
            near, far = sorted((matrix.transform(stem.dxf.start), matrix.transform(stem.dxf.end)),
                               key=lambda p: dist(p, elbow))
            if dist(near, elbow) <= tolerance and any(
                    min(dist(far, tip), dist(far, base)) <= tolerance
                    and (near - far).normalize().cross((tip - base).normalize()).magnitude <= 1e-6
                    for tip, base, _ in arrows):
                return True
    return False


def _reading(ref, matrix, texts, kind, raw, targets):
    block = ref.block()
    handle, value = _label(texts, kind == 'pitch')
    _require(isclose(raw / value, ref.dxf.xscale, rel_tol=1e-8))
    # 独立导出的引线与箭头端点各有约 1e-7 英寸的舍入误差。
    tolerance = 2 * EPS * max(1, ref.dxf.xscale)
    arrows = [_arrow(s, matrix, tolerance) for s in block.query('SOLID')]
    _require(len(arrows) == (1 if kind == 'hole' else 2))
    outlines = list(block.query('POLYLINE'))
    _require(not outlines or len(outlines) == len(arrows))
    stems = list(block.query('LINE'))
    _require(len(stems) == len(arrows) + 1 and _leader(stems, texts, arrows, matrix, tolerance))
    lines = [(matrix.transform(e.dxf.start), matrix.transform(e.dxf.end)) for e in stems]
    for tip, base, vertices in arrows:
        matches = [p for p in targets if abs(dist(tip, p) - raw / 2) <= tolerance]
        _require(len(matches) == 1)
        axis = (tip - base).normalize()
        _require(axis.cross((tip - matches[0]).normalize()).magnitude <= 1e-6)
        _require(any(min(dist(base, a), dist(base, b)) <= tolerance
                     and (b - a).normalize().cross(axis).magnitude <= 1e-6 for a, b in lines))
        if outlines:
            _arrow_outline(outlines, matrix, vertices)
    if len(arrows) == 2:
        _require(dist(arrows[0][0].lerp(arrows[1][0]), targets[0]) <= tolerance)
    arcs = list(block.query('ARC'))
    _require(len(arcs) <= (1 if kind == 'pitch' else 0))
    for arc in arcs:
        _require(dist(matrix.transform(arc.dxf.center), targets[0]) <= EPS
                 and abs(arc.dxf.radius * ref.dxf.xscale - raw / 2) <= tolerance)
    return dict(raw=round(raw, 10), value=value, insertHandle=ref.dxf.handle, textHandle=handle)


def _check_ref(doc, ref, center, scale):
    _check(doc, ref)
    _require(planar_ref(doc, (ref.dxf.handle,)) and not frame_role(ref.dxf.name)
             and not ref.attribs and ref.block().units in (0, 1) and abs(ref.dxf.xscale - scale) <= EPS * scale
             and dist(ref.matrix44().transform((0, 0, 0)), center) <= EPS)


def _identify(doc):
    circles, refs, anchor = _scan(doc)
    center = anchor.dxf.insert
    scale = anchor.dxf.xscale
    _require(1e-4 <= scale <= 1e4 and all(map(isfinite, center)))
    outer, holes, pitch = _pattern(doc, circles, center)
    readings = {}
    count = None
    hole_label = None
    for ref in refs:
        block = ref.block()
        matrix = ref.matrix44()
        if dist(ref.dxf.insert, center) > EPS:
            # 不得从异位块拼接证据，也不得忽略指向本视图的第二组箭头。
            for solid in block.query('SOLID'):
                _require(all(dist(matrix.transform(point), center) > outer.dxf.radius + EPS
                             for point in solid.vertices()))
            continue
        _check_ref(doc, ref, center, scale)
        _require(ref.dxf.zscale == 1 or isclose(ref.dxf.zscale, scale))
        texts = list(block.query('TEXT'))
        if not texts and all(e.dxftype() in ('LINE', 'ARC') for e in block):
            continue
        _require(len(block) <= 32 and ref.dxf.rotation == anchor.dxf.rotation)
        for item in block:
            _check(doc, item)
            _require(item.dxftype() in ('TEXT', 'SOLID', 'POLYLINE', 'LINE', 'ARC'))
        for text in texts:
            d = text.dxf
            _require(not d.rotation and not d.text_generation_flag and d.height > 0 and d.halign in (0, 5)
                     and abs(matrix.transform(d.insert).z - center.z) <= EPS)
            if d.halign == 5:
                _require(d.align_point.x > d.insert.x and abs(d.align_point.y - d.insert.y) <= EPS
                         and abs(d.align_point.z - d.insert.z) <= EPS)
        if len(texts) == len(block) == 2:
            number, symbol = sorted(texts, key=lambda e: e.dxf.insert.x)
            _require(count is None and number.plain_text().strip() == str(len(holes))
                     and symbol.plain_text().strip().upper() in ('X', '×'))
            _require(abs(number.dxf.insert.y - symbol.dxf.insert.y) <= EPS
                     and 0 < symbol.dxf.insert.x - number.dxf.insert.x < 5 * number.dxf.height)
            count = number.dxf.insert
            continue
        if ref is anchor:
            kind, raw, targets = 'pitch', 2 * pitch, [center]
        elif len(block.query('SOLID')) == 1:
            kind, raw, targets = 'hole', 2 * holes[0].dxf.radius, [h.dxf.center for h in holes]
            hole_label = min(texts, key=lambda e: e.dxf.insert.x).dxf
        else:
            kind, raw, targets = 'outer', 2 * outer.dxf.radius, [center]
        _require(kind not in readings)
        readings[kind] = _reading(ref, matrix, texts, kind, raw, targets)
    _require(len(readings) == 3 and count is not None and hole_label is not None
             and abs(count.x - hole_label.insert.x) <= hole_label.height
             and 0 < count.y - hole_label.insert.y <= 3 * hole_label.height)
    result = dict(scale=scale, unit='in', outerHandle=outer.dxf.handle,
                  holeHandles=[h.dxf.handle for h in holes], **readings)
    try:
        from cad_flange_side_scale import side_scale
        side = side_scale(doc, refs, anchor, outer, holes)
        if side:
            result['side'] = side
    except Exception:
        # 侧视为可选的独立证据，转换残缺时仍可展示已核对的端视。
        pass
    return result


def flange_scale(doc, report):
    """独立只读证据，不生成尺寸行或可改图候选。"""
    if (doc.units not in (0, 1) or report.get('dimensions') or report.get('viewMatches') or report.get('incomplete')
            or report.get('viewMatchesIncomplete') or report.get('titleEvidence', {}).get('incomplete')):
        return None
    try:
        return _identify(doc)
    except (ValueError, TypeError, AttributeError, ArithmeticError, KeyError):
        return None
