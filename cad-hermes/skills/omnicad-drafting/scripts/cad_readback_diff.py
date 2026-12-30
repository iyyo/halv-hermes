"""Numeric evidence for a failed DWG readback. Validation stays in deliver_drawing."""

from collections import Counter, defaultdict
import json
from math import dist, isfinite
from pathlib import Path
import re
import sys
from tempfile import TemporaryDirectory

from ezdxf.document import Drawing
from ezdxf.lldxf.const import DIM_ANGULAR_3P, DIM_LINEAR, DIM_RADIUS
from ezdxf.lldxf.encoding import decode_dxf_unicode
from ezdxf.units import MM


_CIRCLES = {
    'HOLES': '法兰孔', 'HOLES_EXTRA': '附加孔', 'HOLES_REAR': '背面附加孔',
    'COUNTERBORE': '圆柱沉孔', 'COUNTERSINK': '锥形沉孔', 'TAPER_PIN': '锥销孔大端',
    'RECESS_EXTRA': '附加沉孔', 'RECESS_REAR': '背面附加沉孔',
    'TAPER_EXTRA': '附加锥销孔大端', 'TAPER_REAR': '背面附加锥销孔大端',
    'OUTLINE': '轮廓圆', 'CENTER': '中心线圆', 'RAISED_FACE': '突面圆',
}
_DIMENSIONS = {DIM_LINEAR: ('线性尺寸', 'mm'), DIM_RADIUS: ('半径', 'mm'),
               DIM_ANGULAR_3P: ('角度', '°')}
_COUNTS = {'LINE': '直线', 'ARC': '圆弧', 'LWPOLYLINE': '多段线', 'HATCH': '填充',
           'SPLINE': '样条曲线', 'LEADER': '引线', 'TEXT': '文字', 'DIMENSION': '尺寸标注'}


def _row(label, expected, actual, unit):
    return dict(label=label, expected=expected, actual=actual, unit=unit)


def _point(vector):
    return tuple(round(v, 6) for v in vector)


def _circles(drawing):
    layers = defaultdict(list)
    for circle in drawing.modelspace().query('CIRCLE'):
        data = circle.dxf
        layer = decode_dxf_unicode(data.layer).upper()
        layers[layer].append(data)
    return layers


def _planar(data):
    return (data.extrusion == (0, 0, 1) and data.center.z == 0
            and all(map(isfinite, data.center)) and isfinite(data.radius * 2) and data.radius > 0)


def _circle_changes(name, before, after):
    if not all(map(_planar, before + after)):
        return
    # Cancel exact matches including multiplicity before pairing concentric circles.
    def key(data):
        return _point(data.center), round(data.radius, 9)

    expected = Counter(map(key, before))
    actual = Counter(map(key, after))
    missing = expected - actual
    added = actual - expected
    single_change = missing.total() == added.total() == 1
    by_center = defaultdict(list)
    for center, radius in added.elements():
        by_center[center].append(radius)
    centers = Counter(center for center, _ in missing.elements())
    for index, data in enumerate(before, 1):
        center, radius = key(data)
        if not missing[center, radius] or expected[center, radius] != 1:
            continue
        label = f'{name} {index}'
        candidates = by_center[center]
        if len(candidates) == centers[center] == 1:
            other = candidates[0]
            if actual[center, other] == 1:
                yield _row(label + ' 直径', radius * 2, other * 2, 'mm')
            continue
        # A missing hole and an unrelated extra hole must not imply a displacement.
        if not single_change:
            continue
        target, other = next(iter(added))
        if radius != other or actual[target, other] != 1:
            continue
        distance = dist(center, target)
        if len(before) == 1 and distance >= 2 * radius:
            continue
        if any(dist(center, _point(peer.center)) <= 2 * distance for peer in before if peer is not data):
            continue
        if any(dist(target, _point(peer.center)) <= 2 * distance for peer in after if key(peer) != (target, other)):
            continue
        for axis, old, new in zip('XY', center, target):
            if old != new:
                yield _row(f'{label} 圆心 {axis} 坐标', old, new, 'mm')


def _annotations(drawing):
    values = defaultdict(list)
    for entity in drawing.modelspace().query('DIMENSION TEXT'):
        data = entity.dxf
        layer = decode_dxf_unicode(data.layer).upper()
        if data.extrusion != (0, 0, 1):
            continue
        if entity.dxftype() == 'TEXT':
            match = re.fullmatch(r'(Ra|Rz) ([0-9]+(?:\.[0-9]+)?)', data.text)
            if match and layer == 'DIMENSIONS':
                values[layer, _point(data.insert), '表面粗糙度 ' + match[1], 'μm'].append(float(match[2]))
        elif entity.dimtype in _DIMENSIONS and data.hasattr('text_midpoint'):
            name, unit = _DIMENSIONS[entity.dimtype]
            values[layer, _point(data.text_midpoint), name, unit].append(round(entity.get_measurement(), 9))
    return values


def _changes(source, restored):
    before, after = _circles(source), _circles(restored)
    for layer, name in _CIRCLES.items():
        old, new = len(before[layer]), len(after[layer])
        if old != new:
            yield _row(name + '数量', old, new, '个')
    old = sum(len(group) for layer, group in before.items() if layer not in _CIRCLES)
    new = sum(len(group) for layer, group in after.items() if layer not in _CIRCLES)
    if old != new:
        yield _row('其他圆数量', old, new, '个')
    if source.units != MM or restored.units != MM:
        return
    for layer, name in _CIRCLES.items():
        yield from _circle_changes(name, before[layer], after[layer])
    old_counts = Counter(entity.dxftype() for entity in source.modelspace())
    new_counts = Counter(entity.dxftype() for entity in restored.modelspace())
    for kind, name in _COUNTS.items():
        if old_counts[kind] != new_counts[kind]:
            yield _row(name + '数量', old_counts[kind], new_counts[kind], '个')
    expected, actual = _annotations(source), _annotations(restored)
    for index, (key, values) in enumerate(expected.items(), 1):
        if len(values) == len(actual[key]) == 1:
            old, new = values[0], actual[key][0]
            if old != new and isfinite(old) and isfinite(new):
                yield _row(f'{key[2]}（标注 {index}）', old, new, key[3])


def write_failure_diff(path: Path, source: Drawing | None, restored: Drawing | None) -> None:
    """Publish at most 20 comparisons without masking the original conversion error."""
    rows = []
    if source is not None and restored is not None:
        try:
            for row in _changes(source, restored):
                rows.append(row)
                if len(rows) == 20:
                    break
        except Exception as error:
            print(f'Incomplete DWG diagnostics: {error}', file=sys.stderr)
    try:
        with TemporaryDirectory(dir=path.parent) as temp:
            partial = Path(temp) / path.name
            partial.write_text(json.dumps(rows, ensure_ascii=False, allow_nan=False), encoding='utf-8')
            partial.replace(path)
    except OSError as error:
        print(f'Cannot publish DWG diagnostics: {error}', file=sys.stderr)
