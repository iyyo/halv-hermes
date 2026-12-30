"""单组项目全剖的端视证据，仅供 A-A 标注复核。"""

from math import pi, sin
import re

from cad_flange_group_template import EPS, _holes
from cad_section import js_number


_BEARING = re.compile(r'G1 首孔 (-?[0-9]{1,3}(?:\.[0-9]+)?(?:e-[0-9]+)?)°（\+X 起算）(顺时针|逆时针)排孔')


def single_section(doc, space, notes, front):
    # 单组没有多组说明行。非零角须另有首孔说明，后续由 _directions 复核射线和角度。
    if len(notes) > 1 or 'HOLES_EXTRA' in doc.layers:
        return
    patterns = []
    angle = 0
    senses = ('顺时针', '逆时针')
    if notes:
        match = _BEARING.fullmatch(notes[0].dxf.text)
        if not match:
            return
        angle = float(match[1])
        if not 0 < abs(angle) < 360 or match[1] != ('-' if angle < 0 else '') + js_number(abs(angle)):
            return
        senses = (match[2],)
        patterns.append((1, angle, match[2], match[1]))

    circles = list(space.query('CIRCLE'))
    if len(circles) < 4 or len({circle.dxf.handle for circle in circles}) != len(circles):
        return
    outer, bore, *holes, pitch = circles
    if (outer.dxf.layer != 'OUTLINE' or bore.dxf.layer != 'OUTLINE' or pitch.dxf.layer != 'CENTER'
            or any(c.dxf.center.magnitude > EPS for c in (outer, bore, pitch))):
        return
    size = outer.dxf.radius * 2
    radius = holes[0].dxf.radius
    distance = pitch.dxf.radius
    count = len(holes)
    if (not EPS < -size - front <= 1e6 or distance - radius <= bore.dxf.radius + EPS
            or distance + radius >= outer.dxf.radius - EPS
            or (count > 1 and distance * sin(pi / count) <= radius + EPS)
            or any(abs(h.dxf.radius - radius) > EPS for h in holes)):
        return
    group = dict(holeCount=count, holeDiameter=2 * radius, pitchDiameter=2 * distance,
                 startAngleDegrees=angle, holes=[{'handle': h.dxf.handle} for h in holes])
    # 零角无编号方向说明，只验证存在完整一致的写入顺序，不推断孔号方向。
    if not any(_holes(doc, holes, group, True, angle, sense) for sense in senses):
        return
    geometry = dict(outerDiameter=size, boreDiameter=2 * bore.dxf.radius)
    return geometry, [group], patterns
