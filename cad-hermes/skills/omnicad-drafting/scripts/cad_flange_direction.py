"""核对独立端视图上方的首孔角参考示意，禁止忽略未匹配的直线。"""

from math import dist, isfinite
import re

from ezdxf.math import Vec3

from cad_external_views import _continuous, _visible


_NOTE = re.compile(r'G1 首孔 (-?\d{1,3}(?:\.\d+)?)°（\+X 起算）((?:顺|逆)时针)排孔')
_EPS = 1e-7


def _near(point, target):
    return point is not None and dist(point, target) <= _EPS


def _angle_matches(doc, dimension, report, center, axis, first, signed):
    data = dimension.dxf
    if (not _visible(doc, dimension) or data.layer != 'DIMENSIONS' or dimension.dimtype != 5
            or data.text not in ('', '<>') or data.extrusion != (0, 0, 1)):
        return False
    start, end = (axis, first) if signed > 0 else (first, axis)
    if not (_near(data.defpoint4, center) and _near(data.defpoint2, start) and _near(data.defpoint3, end)):
        return False
    row = next((item for item in report['dimensions']
                if item['handle'] == data.handle and not item['insertPath']), None)
    if not row or row['status'] != '一致' or row['unit'] != '°' or len(row['labels']) != 1:
        return False
    label = row['labels'][0]
    if not _visible(doc, doc.entitydb.get(label['handle'])):
        return False
    readings = (row['nativeMeasurement'], row['definitionMeasurement'], label['value'])
    return all(value is not None and abs(value - abs(signed)) <= _EPS for value in readings)


def valid_direction(doc, report, candidate, lines, notes, angles):
    if not (lines or notes or angles):
        return True
    if candidate['insertPath'] or len(notes) != 1:
        return False
    note = notes[0]
    match = _NOTE.fullmatch(note.plain_text().strip())
    if not match or note.dxf.layer != 'NOTES' or not _visible(doc, note):
        return False
    bearing = float(match.group(1))
    if not isfinite(bearing) or not 0 < abs(bearing) < 360:
        return False
    if not any(abs((hole['angleDegrees'] - bearing + 180) % 360 - 180) <= _EPS for hole in candidate['holes']):
        return False
    size = candidate['outerDiameter']
    hub = doc.entitydb[candidate['outerHandle']].dxf.center
    center = hub + Vec3(0, 1.03 * size, 0)
    if not _near(note.dxf.insert, center + Vec3(-0.2 * size, 0.2 * size, 0)):
        return False
    signed = (bearing + 180) % 360 - 180
    # The writer omits degenerate sectors and bearings beyond eight decimal places.
    if round(bearing, 8) != bearing or not 0.01 <= round(abs(signed), 8) <= 179.99:
        return not lines and not angles
    if len(lines) != 2 or len(angles) != 1:
        return False
    axis = center + Vec3(size * 0.15, 0, 0)
    first = center + Vec3.from_deg_angle(signed) * (size * 0.15)
    for line in lines:
        if (line.dxf.layer != 'DIMENSIONS' or not _continuous(doc, line) or line.dxf.thickness
                or not _near(line.dxf.start, center)):
            return False
    for point in (axis, first):
        if sum(_near(line.dxf.end, point) for line in lines) != 1:
            return False
    if not _angle_matches(doc, angles[0], report, center, axis, first, signed):
        return False
    if not candidate.get('additionalGroups'):
        _verify_order(doc, report, candidate, match, lines, notes, angles)
    return True


def _verify_order(doc, report, candidate, match, lines, notes, angles) -> None:
    """仅当角度示意、孔径标注和模型空间实际排孔顺序相互印证时允许复用。"""
    from cad_flange_group_template import _dimension, _directions, _holes, _layers, _linear_label, _on

    space = doc.modelspace()
    holes = list(space.query('CIRCLE[layer=="HOLES"]'))
    dims = [dim for dim in space.query('DIMENSION') if dim.dimtype == 0]
    circles = list(space.query('CIRCLE'))
    expected = len(circles) + len(dims) + len(notes) + len(lines) + len(angles)
    if (len(dims) != 4 or len(space) != expected or notes[0].dxftype() != 'TEXT'
            or len(circles) != len(holes) + 3 or not _layers(doc, single=True)
            or any(len(layout) for layout in doc.layouts if not layout.is_modelspace)):
        return
    text, sense = match.groups()
    bearing = float(text)
    size = candidate['outerDiameter']
    bore = candidate['boreDiameter']
    pitch = candidate['pitchDiameter']
    if (not _dimension(doc, dims[0], size, 'Ø', size * 117 / 200)
            or not _dimension(doc, dims[1], bore, 'Ø', bore / 4, vertical=True)
            or not _dimension(doc, dims[2], pitch, 'PCD Ø', -size * 117 / 200)):
        return
    if not _holes(doc, holes, candidate, True, bearing, sense):
        return
    if not _directions(doc, report, size, size * 0.75, [(1, bearing, sense, text)], notes, lines, angles):
        return
    diameter = candidate['holeDiameter']
    hole = dims[-1]
    half = Vec3(diameter / 2, 0)
    first = holes[0].dxf.center
    if (not _on(doc, hole, 'DIMENSIONS') or not _linear_label(doc, hole, diameter, f'{len(holes)}×Ø')
            or not _near(hole.dxf.defpoint2, first - half) or not _near(hole.dxf.defpoint3, first + half)):
        return
    candidate['verifiedSelection'] = {
        'firstHandle': holes[0].dxf.handle,
        'direction': 'clockwise' if sense == '顺时针' else 'counterclockwise',
    }
