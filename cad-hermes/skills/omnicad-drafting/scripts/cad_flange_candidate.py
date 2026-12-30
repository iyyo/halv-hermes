"""仅提取一个独立端视空间中的圆几何，不推断工艺或排孔起点。"""

from math import atan2, degrees, dist, isfinite
import re
from unicodedata import normalize

from ezdxf.document import Drawing
from ezdxf.lldxf.const import DIM_LINEAR
from ezdxf.lldxf.encoding import decode_dxf_unicode
from ezdxf.math import Matrix44, Vec3

from cad_external_transform import planar, planar_ref
from cad_external_views import _continuous, _visible
from cad_frame_role import frame_role
from cad_flange_direction import valid_direction


EPS = 1e-7
MAX_HOLES = 1994
MAX_GROUPS = 8
MIN_PCD_GAP = 0.01  # 毫米，近乎重合的分度圆不拆成独立孔组。
MAX_ENTITIES = 10000
_HANDLE = re.compile(r'[0-9a-fA-F]{1,32}')
_DIM_LABEL = re.compile(r'(?:PCD[ ]*|([1-9][0-9]{0,3})[ ]*×[ ]*)Ø([0-9]+(?:\.[0-9]+)?)')
_TEXT = {'TEXT', 'MTEXT', 'ATTRIB', 'ATTDEF'}
_UNSAFE = re.compile(
    r'(?<![A-Z])N[\s./_-]*T[\s./_-]*S(?![A-Z])|NOT[\s_-]*TO[\s_-]*SCALE|DO[\s_-]*NOT[\s_-]*SCALE'
    r'|(?:不按|不依|未按|非|无)比例|不得量取|示意图|沉孔|沉头|锪孔|盲孔|锥销孔|COUNTERBORE|COUNTERSINK'
    r'|(?:非|不|未)(?:贯穿|通|穿透|钻穿|钻透)|止孔|盲钻|不透孔|埋头|沉台|沉窝|锥孔|阶梯孔|螺纹|丝孔|攻丝|攻牙|牙孔'
    r'|孔深|钻深|深度|深[:=]?(?:约|为)?[ØΦ⌀]?[0-9.]|[↧⌴⌵]'
    r'|BLIND[-_]?(?:DRILL|HOLE|BORE|TAP)|HOLES?BLIND|(?:[0-9.]|MM)BLIND(?![A-Z])|BLIND[ØΦ⌀]'
    r'|(?:NOT?|NON)[_-]?(?:THRU|THROUGH)|COUNTERSUNK|TAPER(?:ED)?(?:PIN)?HOLES?'
    r"|C[.'/’_-]?(?:BORE|SINK|SK)|DEPTH|(?:[0-9.]|MM|IN)DEEP"
    r'|(?<![A-Z])(?:TAP(?:PED|PING)?|THREAD(?:S|ED)?|THD|UNC|UNF|NPTF?|BSP[PT]?|DEEP)(?![A-Z])'
    r'|(?<![A-Z])(?:[0-9]+[X×*])?M[0-9]+(?:\.[0-9]+)?(?=X|[^0-9A-Z]|$)'
    r'|(?<![A-Z])(?:G|RC|RP)[0-9]+/[0-9]+',
    re.I,
)


def _unsafe(text: str) -> bool:
    if len(text) > 4096:
        return True
    value = normalize('NFKC', decode_dxf_unicode(text))
    return bool(_UNSAFE.search(value) or _UNSAFE.search(re.sub(r'\s+', '', value)))


def _pitch_layer(doc, circle) -> bool:
    layer = circle.dxf.layer
    style = circle.dxf.linetype.upper()
    if style == 'BYLAYER':
        style = doc.layers.get(layer).dxf.linetype.upper()
    return style in ('CENTER', 'CENTER2', 'CENTERX2')


def _collect(doc: Drawing):
    """禁止跨实例拼圆。纸面注释也可声明整张图不按比例。"""
    circles = []
    rays, notes, angles = [], [], []
    pitches = []
    owner = None
    remaining = MAX_ENTITIES

    def visit(space, path, matrix, paper=False, annotation=False):
        nonlocal remaining, owner
        remaining -= len(space)
        if remaining < 0 or len(path) > 12:
            return False
        for item in space:
            kind = item.dxftype()
            if kind in _TEXT:
                text = item.plain_text()
                if _unsafe(text):
                    return False
                if not paper and not annotation and '首孔' in text:
                    if path or len(notes) >= 2 * MAX_GROUPS:
                        return False
                    notes.append(item)
                continue
            if annotation:
                continue
            if kind == 'DIMENSION':
                if not paper and item.dimtype == 5:
                    if path or len(angles) >= MAX_GROUPS:
                        return False
                    angles.append(item)
                if _unsafe(item.dxf.text or ''):
                    return False
                geometry = item.get_geometry_block()
                if geometry is not None and not visit(geometry, path, matrix, annotation=True):
                    return False
                continue
            if kind == 'INSERT':
                block = item.block()
                handle = item.dxf.handle
                if not block or not _HANDLE.fullmatch(handle) or _unsafe(item.dxf.name):
                    return False
                child = (*path, handle)
                if not paper and (not planar_ref(doc, child) or block.units not in (0, 4)
                                  or block.block.is_xref or block.block.is_xref_overlay
                                  or frame_role(item.dxf.name) or frame_role(item.dxf.layer)):
                    return False
                transform = item.matrix44() @ matrix
                if not planar(transform) or not visit(item.attribs, path, matrix, annotation=True):
                    return False
                if not visit(block, child, transform, paper):
                    return False
                continue
            if paper:
                continue
            if kind == 'LINE' and not path and len(rays) < 2 * MAX_GROUPS:
                rays.append(item)
                continue
            if kind != 'CIRCLE' or not _visible(doc, item) or frame_role(item.dxf.layer):
                return False
            data = item.dxf
            if (not _HANDLE.fullmatch(data.handle) or doc.entitydb.get(data.handle) is not item
                    or data.extrusion != (0, 0, 1) or data.thickness
                    or not all(map(isfinite, (*data.center, data.radius * 2))) or data.radius <= EPS):
                return False
            if owner is None:
                owner = path
            if owner != path:
                return False
            if data.layer.upper() in ('CENTER', 'CENTERLINE', '中心线', '分度圆'):
                if len(pitches) >= MAX_GROUPS or not _pitch_layer(doc, item):
                    return False
                pitches.append(data)
            elif _continuous(doc, item) and len(circles) < MAX_HOLES + 2:
                circles.append(data)
            else:
                return False
        return True

    for layout in doc.layouts:
        if not visit(layout, (), Matrix44(), paper=not layout.is_modelspace):
            return None
    if len(circles) < 5 or len({item.handle for item in circles}) != len(circles):
        return None
    return owner, circles, pitches, rays, notes, angles


def _ring(outer, bore, pitch, holes, *, position_section=False) -> dict | None:
    # Only the verified A-A position template supplies independent PCD and single locating-hole evidence.
    if len(holes) < 3 and not position_section:
        return None
    center = outer.center
    radius = holes[0].radius
    if not isfinite(2 * pitch) or pitch - radius <= bore.radius + EPS or pitch + radius >= outer.radius - EPS:
        return None
    angles = []
    for item in holes:
        delta = item.center - center
        if abs(delta.z) > EPS or abs(item.radius - radius) > EPS or abs(delta.xy.magnitude - pitch) > EPS:
            return None
        angle = round(degrees(atan2(delta.y, delta.x)) % 360, 10) % 360
        angles.append((angle, item))
    angles.sort(key=lambda pair: pair[0])
    step = 360 / len(holes)
    for index, (angle, item) in enumerate(angles):
        if len(angles) == 1:
            break
        previous, neighbor = angles[index - 1]
        if abs((angle - previous) % 360 - step) > 1e-7:
            return None
        if dist(item.center, neighbor.center) <= item.radius + neighbor.radius + EPS:
            return None
    return {
        'pitchDiameter': 2 * pitch, 'holeDiameter': 2 * radius,
        'holes': [{'handle': item.handle, 'angleDegrees': angle} for angle, item in angles],
    }


def _rings(center, holes, auxiliary, include_groups):
    rings = {}
    for hole in holes:
        distance = dist(hole.center.xy, center.xy)
        pitch = next((p for p in rings if abs(p - distance) <= EPS), None)
        if pitch is None:
            if len(rings) >= (MAX_GROUPS if include_groups else 1):
                return None
            if any(2 * abs(p - distance) < MIN_PCD_GAP for p in rings):
                return None
            pitch = distance
            rings[pitch] = []
        rings[pitch].append(hole)
    unmatched = set(rings)
    for circle in auxiliary:
        pitch = next((p for p in unmatched if abs(p - circle.radius) <= EPS), None)
        if pitch is None or dist(circle.center, center) > EPS:
            return None
        unmatched.remove(pitch)
    return list(rings.items())


def _geometry(path, circles, auxiliary, include_groups, *, position_rings=None) -> dict | None:
    outer = max(circles, key=lambda item: item.radius)
    center = outer.center
    hubs = [item for item in circles if item is not outer and dist(item.center, center) <= EPS]
    if len(hubs) != 1:
        return None
    bore = hubs[0]
    holes = [item for item in circles if item is not outer and item is not bore]
    if len({item.layer.casefold() for item in auxiliary}) > 1:
        return None
    rings = position_rings or _rings(center, holes, auxiliary, include_groups)
    if not rings:
        return None
    groups = []
    checked = []
    for pitch, current in sorted(rings, key=lambda pair: pair[0], reverse=True):
        group = _ring(outer, bore, pitch, current, position_section=bool(position_rings))
        if not group:
            return None
        outer_limit = max(dist(item.center.xy, center.xy) + item.radius for item in current)
        for inner_limit, previous in checked:
            if inner_limit > outer_limit + EPS:
                continue
            # 两组径向范围相交时仍可能错开，按实际孔心距离判定。
            if any(dist(a.center, b.center) <= a.radius + b.radius + EPS for a in current for b in previous):
                return None
        inner_limit = min(dist(item.center.xy, center.xy) - item.radius for item in current)
        checked.append((inner_limit, current))
        groups.append(group)
    return {
        'insertPath': list(path), 'outerHandle': outer.handle, 'boreHandle': bore.handle,
        'outerDiameter': 2 * outer.radius, 'boreDiameter': 2 * bore.radius, **groups[0],
        **({'additionalGroups': groups[1:]} if len(groups) > 1 else {}),
    }


def flange_candidate(doc: Drawing, report: dict, *, include_groups=False) -> dict | None:
    """默认兼容单组调用；读图报告可显式启用多组。"""
    if (doc.units != 4 or report.get('incomplete') or report.get('viewMatchesIncomplete')
            or report.get('titleEvidence', {}).get('incomplete')):
        return None
    source = _collect(doc)
    if not source:
        return None
    path, circles, pitches, rays, notes, angles = source
    candidate = _geometry(path, circles, pitches, include_groups)
    if not candidate:
        return None
    groups = [candidate, *candidate.get('additionalGroups', [])]
    layers = {doc.entitydb[hole['handle']].dxf.layer.casefold() for group in groups for hole in group['holes']}
    if len(layers) > 1 or (len(groups) > 1 and (rays or angles or notes or 'holes_extra' in layers)):
        from cad_flange_group_template import valid_group_template
        if layers != {'holes', 'holes_extra'} or not valid_group_template(doc, candidate, report):
            return None
        return candidate
    if len(angles) <= 1 and valid_direction(doc, report, candidate, rays, notes, angles):
        return candidate
    return None


def _verified_value(doc, row, path, group, center, holes):
    if (row['status'] != '待核' or row['type'] != DIM_LINEAR or row['linearFactor'] != 1
            or row['insertPath'] != path or len(row['labels']) != 1
            or row.get('sourceCircle') or row.get('sourceEdges')):
        return None
    label = row['labels'][0]
    text = label['text']
    match = _DIM_LABEL.fullmatch(text)
    if not match or label['value'] is not None or len(text) >= 160:
        return None
    count, number = match.groups()
    if count and int(count) != len(holes):
        return None
    value = float(number)
    diameter = group['holeDiameter' if count else 'pitchDiameter']
    if not isfinite(value) or value <= 0 or any(
        size is None or not isfinite(size) or abs(size - value) > 1e-8
        for size in (diameter, row['definitionMeasurement'], row['nativeMeasurement'])
    ):
        return None
    dim = doc.entitydb.get(row['handle'])
    rendered = doc.entitydb.get(label['handle'])
    if not _visible(doc, dim) or not _visible(doc, rendered) or rendered.plain_text().strip() != text:
        return None
    data = dim.dxf
    if data.text not in ('', '<>', text) or data.extrusion != (0, 0, 1):
        return None
    start, end = data.defpoint2, data.defpoint3
    if not all(map(isfinite, (*start, *end, data.angle))):
        return None
    # 投影长度相等仍可能是偏移尺寸或斜弦，定义点必须是对应圆沿标注轴的两个端点。
    axis = Vec3.from_deg_angle(data.angle) * (diameter / 2)
    midpoint = start.lerp(end)
    if count:
        if sum(dist(midpoint, point) <= EPS for point in holes) != 1:
            return None
    elif dist(midpoint, center) > EPS:
        return None
    if min(dist(start, midpoint + axis), dist(start, midpoint - axis)) > EPS:
        return None
    return value


def confirm_flange_labels(doc: Drawing, report: dict, candidate: dict) -> None:
    """仅提升原来待核且有完整同空间证据的两种线性标注，原有冲突保持原判。"""
    for handle in candidate['insertPath']:
        ref = doc.entitydb[handle].dxf
        if ref.xscale != 1 or ref.yscale != 1:
            return
    center = doc.entitydb[candidate['outerHandle']].dxf.center
    groups = [candidate, *candidate.get('additionalGroups', [])]
    rings = [(group, [doc.entitydb[item['handle']].dxf.center for item in group['holes']]) for group in groups]
    verified = []
    for row in report['dimensions']:
        matches = []
        for group, holes in rings:
            value = _verified_value(doc, row, candidate['insertPath'], group, center, holes)
            if value is not None:
                matches.append(value)
        if len(matches) == 1:
            verified.append((row, matches[0]))
    for row, value in verified:
        row['labels'][0]['value'] = value
        row['status'] = '一致'
