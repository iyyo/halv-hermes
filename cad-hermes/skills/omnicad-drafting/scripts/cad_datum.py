"""Draw datum feature symbols and verify ordered frame references on the restored drawing."""

from collections import Counter, defaultdict
import re

from ezdxf.document import Drawing
from ezdxf.enums import TextEntityAlignment
from ezdxf.layouts import Modelspace
from ezdxf.lldxf.encoding import decode_dxf_unicode
from ezdxf.math import Vec2

from cad_feature_frame import draw_frame


_EPSILON = 1e-8
_DATUM = re.compile(r'[A-Z]{1,2}')


def _point(values: object) -> Vec2:
    if (not isinstance(values, (list, tuple)) or len(values) != 2
            or any(type(v) not in (int, float) or not -1e6 <= v <= 1e6 for v in values)):
        raise ValueError('Invalid datum feature point')
    return Vec2(values)


def _geometry(item: dict) -> tuple:
    datum, height = item.get('datum'), item.get('height')
    if not isinstance(datum, str) or not _DATUM.fullmatch(datum) or item.get('layer') != 'DIMENSIONS':
        raise ValueError('Expected a one- or two-letter datum on DIMENSIONS')
    if type(height) not in (int, float) or not 0 < height <= 1e6:
        raise ValueError('Invalid datum height')
    point, base = _point(item.get('point')), _point(item.get('base'))
    delta = base - point
    if delta.magnitude < 3 * height or min(abs(delta.x), abs(delta.y)) > _EPSILON:
        raise ValueError('Expected an axis-aligned datum leader at least three text heights long')
    direction = delta.normalize()
    half = direction.orthogonal() * (0.6 * height)
    apex = point + direction * height
    half_width = (len(datum) + 1) * height / 2
    reach = half_width if abs(delta.x) > abs(delta.y) else height
    box = tuple(base + Vec2(x, y) for x, y in (
        (-half_width, -height), (half_width, -height), (half_width, height), (-half_width, height),
    ))
    return (point - half, point + half, apex), (apex, base - direction * reach), box


def draw_annotation(space: Modelspace, item: dict, attrs: dict, layers: dict) -> None:
    """Preserve the existing frame style and use hollow outlines for datum features."""
    if item['type'] == 'feature_control_frame':
        if 'weight' not in layers.get(attrs['layer'], {}):
            attrs['lineweight'] = 50
        draw_frame(space, item, attrs)
        return
    triangle, leader, box = _geometry(item)
    space.add_lwpolyline(triangle, close=True, dxfattribs=attrs)
    space.add_line(*leader, dxfattribs=attrs)
    space.add_lwpolyline(box, close=True, dxfattribs=attrs)
    label = space.add_text(item['datum'], dxfattribs={**attrs, 'height': item['height'], 'style': 'CADSymbols'})
    label.set_placement(item['base'], align=TextEntityAlignment.MIDDLE_CENTER)


def _edge(item: dict, target: dict) -> tuple[Vec2, Vec2]:
    if target['type'] == 'line' and 'edgeIndex' not in item:
        return _point(target['start']), _point(target['end'])
    if target['type'] != 'polyline':
        raise ValueError('Expected a datum target line or an indexed polyline edge')
    points, index = target['points'], item.get('edgeIndex')
    count = len(points) if target.get('closed') else len(points) - 1
    if type(index) is not int or not 0 <= index < count:
        raise ValueError('Invalid datum edgeIndex')
    return _point(points[index]), _point(points[(index + 1) % len(points)])


def _check_attachment(item: dict, target: dict, triangle: tuple) -> None:
    start, end = _edge(item, target)
    delta = end - start
    if delta.magnitude <= _EPSILON or min(abs(delta.x), abs(delta.y)) > _EPSILON:
        raise ValueError('Expected a horizontal or vertical datum target')
    axis = delta.normalize()
    if abs((Vec2(item['base']) - Vec2(item['point'])).dot(axis)) > _EPSILON:
        raise ValueError('Datum leader must be perpendicular to the target')
    for corner in triangle[:2]:
        offset = corner - start
        if abs(axis.det(offset)) > _EPSILON or not -_EPSILON <= offset.dot(axis) <= delta.magnitude + _EPSILON:
            raise ValueError('Entire datum triangle base must lie on the target edge')


def attached_geometry(item: dict, target: dict) -> tuple:
    """Resolve the full marker and check the triangle against the referenced edge."""
    triangle, leader, box = _geometry(item)
    _check_attachment(item, target, triangle)
    return triangle, leader, box


def _xy(point) -> tuple[float, float]:
    return round(point[0], 8), round(point[1], 8)


def _drawing_index(drawing: Drawing) -> tuple:
    outlines = Counter()
    labels = defaultdict(list)
    for entity in drawing.modelspace():
        data = entity.dxf
        layer = decode_dxf_unicode(data.layer).upper()
        if data.invisible:
            continue
        if entity.dxftype() == 'LINE' and data.start.z == data.end.z == 0:
            outlines[layer, 'line', _xy(data.start), _xy(data.end)] += 1
        elif entity.dxftype() == 'LWPOLYLINE' and not entity.has_arc and data.elevation == 0:
            points = tuple(map(_xy, entity.get_points('xy')))
            outlines[layer, 'polyline', entity.closed, points] += 1
        elif entity.dxftype() == 'TEXT':
            alignment, center, _ = entity.get_placement()
            if alignment == TextEntityAlignment.MIDDLE_CENTER and center.z == 0:
                labels[layer, _xy(center)].append(data)
    return outlines, labels


def _check_label(labels: dict, layer: str, center, datum: str, height: float, style: str) -> None:
    matches = labels.get((layer, _xy(center)), ())
    if len(matches) != 1:
        raise ValueError(f'Expected one centered datum TEXT for {datum}')
    text = matches[0]
    if (text.text != datum or text.style.upper() != style or abs(text.height - height) > _EPSILON
            or text.rotation % 360 or text.text_generation_flag):
        raise ValueError(f'Wrong datum TEXT or frame order: expected {datum}')


def _check_frame(frame: dict, datums: set[str], labels: dict) -> None:
    """Check the actual left-to-right cell positions, regardless of model-space entity order."""
    x, y = frame['insert']
    height = frame['height']
    layer = frame.get('layer', '0').upper()
    seen = set()
    for cell in frame['cells']:
        width = cell['width']
        if 'datum' in cell:
            datum = cell['datum']
            if datum in seen:
                raise ValueError(f'Duplicate datum in feature control frame: {datum}')
            seen.add(datum)
            if datum not in datums:
                raise ValueError(f'Missing datum feature for frame reference: {datum}')
            size = min(height * 0.52, width * 0.8 / len(datum))
            _check_label(labels, layer, (x + width / 2, y + height / 2), datum, size, 'STANDARD')
        x += width


def check_datums(request: dict, drawing: Drawing) -> None:
    """Verify only manifests that explicitly declare datum features."""
    items = request.get('entities', [])
    features = [item for item in items if item['type'] == 'datum_feature']
    if not features:
        return
    unique = {}
    for item in items:
        name = item.get('id')
        if isinstance(name, str) and name.strip():
            unique[name] = None if name in unique else item
    outlines, labels = _drawing_index(drawing)
    datums = set()
    for item in features:
        name, target_id = item.get('id'), item.get('targetId')
        target = unique.get(target_id) if isinstance(target_id, str) else None
        if not target:
            raise ValueError(f'Expected one datum target: {target_id}')
        triangle, leader, box = attached_geometry(item, target)
        datum = item['datum']
        if not isinstance(name, str) or unique.get(name) is not item or datum in datums:
            raise ValueError(f'Duplicate or missing datum ID or letter: {datum}')
        datums.add(datum)
        layer = target.get('layer', '0').upper()
        if target['type'] == 'line':
            target_key = layer, 'line', _xy(target['start']), _xy(target['end'])
        else:
            target_key = layer, 'polyline', target.get('closed', False), tuple(map(_xy, target['points']))
        if not outlines[target_key]:
            raise ValueError(f'Missing datum target geometry for {datum}')
        for shape in (triangle, box):
            if not outlines['DIMENSIONS', 'polyline', True, tuple(map(_xy, shape))]:
                raise ValueError(f'Missing closed datum outline for {datum}')
        if not outlines['DIMENSIONS', 'line', _xy(leader[0]), _xy(leader[1])]:
            raise ValueError(f'Missing datum leader for {datum}')
        _check_label(labels, 'DIMENSIONS', item['base'], datum, item['height'], 'CADSYMBOLS')
    for item in items:
        if item['type'] == 'feature_control_frame':
            _check_frame(item, datums, labels)
