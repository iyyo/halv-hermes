"""Bind manifest IDs to native dimensions, finish and flange tolerances on the restored DWG."""

from bisect import bisect_left, bisect_right
from collections import defaultdict
import hashlib
import json
from math import degrees, isfinite, pi, remainder
from pathlib import Path
import re
from tempfile import TemporaryDirectory

import ezdxf
from ezdxf.document import Drawing
from ezdxf.entities import Dimension, Text
from ezdxf.lldxf.const import DIM_ANGULAR_3P, DIM_LINEAR, DIM_RADIUS
from ezdxf.lldxf.encoding import decode_dxf_unicode
from ezdxf.math import Vec2, Vec3
from ezdxf.units import MM

from cad_angular import in_sector
from cad_diameter import check_readback_item
from cad_flange_flatness import FRAME_ID, flatness_reading, prepare_flatness
from cad_flange_position import FRAME_ID as POSITION_ID, prepare_position
from cad_flange_position_readback import position_reading
from cad_section import dimension_label
from cad_stem import check_shaft_label, shaft_segments
from cad_surface import finish_text, text_insert


# Coordinate and angle tolerances in mm and degrees. Preserve the full DWG reading.
_EPSILON = 1e-9
_DIM_TYPES = {
    'linear_dimension': DIM_LINEAR,
    'diameter_dimension': DIM_LINEAR,
    'angular_dimension': DIM_ANGULAR_3P,
    'radius_dimension': DIM_RADIUS,
}
_DEFINITION_POINTS = {
    DIM_LINEAR: ('defpoint', 'defpoint2', 'defpoint3'),
    DIM_ANGULAR_3P: ('defpoint', 'defpoint2', 'defpoint3', 'defpoint4'),
    DIM_RADIUS: ('defpoint', 'defpoint4'),
}


def read_drawing(path: Path) -> Drawing:
    return normalize_drawing(ezdxf.readfile(path))


def normalize_drawing(drawing: Drawing) -> Drawing:
    # DXF zero means no rounding. ezdxf treats a stored zero as integer rounding on re-render.
    for style in drawing.dimstyles:
        if style.dxf.get('dimrnd') == 0:
            style.dxf.discard('dimrnd')
    # R2000 stores Unicode as DXF escapes, which the PDF renderer measures literally.
    for entity in drawing.entitydb.values():
        if entity.dxftype() == 'TEXT':
            entity.dxf.text = decode_dxf_unicode(entity.dxf.text)
        elif entity.dxftype() == 'MTEXT':
            entity.text = decode_dxf_unicode(entity.text)
    return drawing


def read_request(folder: Path) -> dict:
    return json.loads((folder / 'input.json').read_text(encoding='utf-8'))


def prepare_readback(folder: Path) -> list[dict] | None:
    """Invalidate a previous attempt before running either converter."""
    request = read_request(folder)
    if ('stem' not in request and 'flange' not in request
            and not any(item.get('type') == 'diameter_dimension' for item in request.get('entities', []))):
        return None
    (folder / 'readback.json').unlink(missing_ok=True)
    frame = prepare_flatness(request) if 'flange' in request else None
    position = prepare_position(request) if 'flange' in request else None
    items = []
    for item in request['entities']:
        if item['type'] in _DIM_TYPES or item['type'] == 'surface_finish':
            items.append(item)
        elif frame is not None and item.get('id') == FRAME_ID:
            items.append(frame)
        elif position is not None and item.get('id') == POSITION_ID:
            items.append(position)
    if 'stem' in request:
        segments = shaft_segments(request['stem']['recipe']['segments'])
        for item in items:
            if item['type'] == 'linear_dimension' and item.get('id') in segments:
                item['_shaft_segment'] = segments[item['id']]
    return items


def _point(item: dict, key: str) -> Vec2:
    point = item.get(key)
    if (not isinstance(point, (list, tuple)) or len(point) != 2
            or any(type(v) not in (int, float) or not isfinite(v) for v in point)):
        raise ValueError(f"Invalid {item['type']} {key} for {item['id']}")
    return Vec2(point)


def _check_angular_item(item: dict) -> None:
    expected = item.get('expected')
    height = item.get('height')
    layer = item.get('layer')
    if (type(expected) not in (int, float) or not 0 < expected < 180
            or type(height) not in (int, float) or not isfinite(height) or height <= 0
            or not isinstance(layer, str) or not layer.strip()):
        raise ValueError(f"Invalid angular DIMENSION parameters for {item['id']}")
    points = [_point(item, key) for key in ('center', 'start', 'end', 'base')]
    if not in_sector(*points):
        raise ValueError(f"Invalid angular DIMENSION direction or arc for {item['id']}")


def _check_radius_item(item: dict) -> None:
    target = item.get('targetId')
    expected, height = item.get('expected'), item.get('height')
    if (not isinstance(target, str) or not target.strip() or target == item['id']
            or item.get('layer') != 'DIMENSIONS' or not isinstance(item.get('reference', False), bool)
            or type(expected) not in (int, float) or not isfinite(expected) or expected <= 0
            or type(height) not in (int, float) or not isfinite(height) or height <= 0):
        raise ValueError(f"Invalid radius DIMENSION parameters for {item['id']}")
    center = _point(item, 'center')
    spoke = _point(item, 'point') - center
    leader = _point(item, 'base') - center
    radius = spoke.magnitude
    if (radius <= 0 or abs(radius - expected) > _EPSILON or leader.magnitude <= radius
            or leader.dot(spoke) <= 0 or abs(leader.det(spoke)) > _EPSILON * radius):
        raise ValueError(f"Invalid radius DIMENSION point or leader for {item['id']}")


def _item_index_x(item: dict) -> float:
    kind = item.get('type')
    if kind == 'radius_dimension':
        _check_radius_item(item)
        return item['center'][0]
    if kind == 'diameter_dimension':
        check_readback_item(item)
        return min(item['start'][0], item['end'][0])
    if kind == 'angular_dimension':
        _check_angular_item(item)
    elif kind != 'linear_dimension':
        raise ValueError(f"Invalid DIMENSION type for {item['id']}")
    return min(item['start'][0], item['end'][0])


def _check_native(dim: Dimension) -> None:
    data = dim.dxf
    if not data.hasattr('dimtype') or dim.dimtype not in _DEFINITION_POINTS:
        raise ValueError('Unexpected DWG DIMENSION type')
    if not data.extrusion.isclose(Vec3(0, 0, 1), rel_tol=0, abs_tol=_EPSILON):
        raise ValueError('Unexpected DWG DIMENSION orientation')
    points = [data.get(key) for key in _DEFINITION_POINTS[dim.dimtype]]
    if any(p is None or not all(map(isfinite, p)) or abs(p.z) > _EPSILON for p in points):
        raise ValueError('Invalid DWG DIMENSION definition point')
    if dim.dimtype == DIM_ANGULAR_3P:
        base, start, end, center = map(Vec2, points)
        if not in_sector(center, start, end, base):
            raise ValueError('Invalid DWG angular DIMENSION direction or arc')
        if dim.override().get('dimaunit', 0) != 0:
            raise ValueError('Expected DWG angular DIMENSION in decimal degrees')


def _index_x(dim: Dimension) -> float:
    if dim.dimtype == DIM_RADIUS:
        return dim.dxf.defpoint.x
    return min(dim.dxf.defpoint2.x, dim.dxf.defpoint3.x)


def _matches(item: dict, dim: Dimension) -> bool:
    data = dim.dxf
    if _DIM_TYPES.get(item.get('type')) != dim.dimtype:
        return False
    if decode_dxf_unicode(data.layer).upper() != item.get('layer', '0').upper():
        return False
    if dim.dimtype == DIM_RADIUS:
        # DXF 10 and 15 fix the ray. A second callout on that ray can have a different midpoint.
        anchor = data.get('text_midpoint')
        return (Vec2(data.defpoint).distance(item['center']) <= _EPSILON
                and Vec2(data.defpoint4).distance(item['point']) <= _EPSILON
                and anchor is not None and Vec2(anchor).distance(item['base']) <= _EPSILON)
    start, end = Vec2(item['start']), Vec2(item['end'])
    first, last = Vec2(data.defpoint2), Vec2(data.defpoint3)
    if dim.dimtype == DIM_ANGULAR_3P:
        center = Vec2(data.defpoint4)
        radius = Vec2(item['center']).distance(item['base'])
        return (first.distance(start) <= _EPSILON and last.distance(end) <= _EPSILON
                and center.distance(item['center']) <= _EPSILON
                and abs(center.distance(data.defpoint) - radius) <= _EPSILON)
    angle = item.get('angle', 0) % 360
    if not isfinite(data.angle) or abs(remainder(data.angle - angle, 360)) > _EPSILON:
        return False
    # Rendering may reverse the extension origins for right-hand depths.
    if not ((first.distance(start) <= _EPSILON and last.distance(end) <= _EPSILON)
            or (first.distance(end) <= _EPSILON and last.distance(start) <= _EPSILON)):
        return False
    # DXF group 10 can move along the dimension line when ezdxf renders it.
    normal = Vec2.from_deg_angle(angle).orthogonal()
    return abs((Vec2(data.defpoint) - Vec2(item['base'])).dot(normal)) <= _EPSILON


def _dimension_reading(item: dict, ordered: list[Dimension]) -> dict:
    dimension_id = item['id']
    x = _item_index_x(item)
    left = bisect_left(ordered, x - _EPSILON, key=_index_x)
    right = bisect_right(ordered, x + _EPSILON, key=_index_x)
    matches = [dim for dim in ordered[left:right] if _matches(item, dim)]
    if len(matches) != 1:
        raise ValueError(f'Expected one DWG DIMENSION for {dimension_id}, found {len(matches)}')
    dim = matches[0]
    data = dim.dxf
    value = dim.get_measurement()
    anchor = data.get('text_midpoint')
    if (not isfinite(value) or value <= 0 or anchor is None
            or not all(map(isfinite, anchor)) or abs(anchor.z) > _EPSILON):
        raise ValueError(f'Invalid DWG measurement or anchor for {dimension_id}')
    if dim.dimtype == DIM_LINEAR and '_shaft_segment' in item:
        check_shaft_label(dim, dimension_id, item['_shaft_segment'])
    elif dim.dimtype == DIM_ANGULAR_3P:
        # get_measurement derives degrees from groups 15, 13 and 14. Group 42 caches radians.
        if value >= 180 or abs(value - item['expected']) > _EPSILON:
            raise ValueError(f'Unexpected DWG angle in degrees for {dimension_id}')
        cached = data.get('actual_measurement')
        if cached is not None and (not 0 < cached < pi or abs(degrees(cached) - value) > _EPSILON):
            raise ValueError(f'Invalid DWG group 42 angle in radians for {dimension_id}')
    elif dim.dimtype == DIM_RADIUS:
        if abs(value - item['expected']) > _EPSILON:
            raise ValueError(f'Unexpected DWG radius in mm for {dimension_id}')
        cached = data.get('actual_measurement')
        if cached is not None and (not isfinite(cached) or cached <= 0 or abs(cached - value) > _EPSILON):
            raise ValueError(f'Invalid DWG group 42 radius in mm for {dimension_id}')
    elif item.get('type') == 'diameter_dimension':
        expected = item.get('expected')
        if expected is not None and abs(value - expected) > _EPSILON:
            raise ValueError(f'Unexpected DWG diameter in mm for {dimension_id}')
        text, post, _, _ = dimension_label(dim)
        if text != '<>' or post != 'Ø<>':
            raise ValueError(f'Expected editable DWG diameter for {dimension_id}')
    return {'dimensionId': dimension_id, 'handle': data.handle,
            'value': value, 'anchor': [anchor.x, anchor.y]}


def _finish_placement(text: Text, insert: Vec3, height: float) -> bool:
    data = text.dxf
    # The finish symbol uses horizontal, left-aligned baseline text in the drawing plane.
    return (data.hasattr('insert') and data.insert.distance(insert) <= _EPSILON
            and decode_dxf_unicode(data.layer).upper() == 'DIMENSIONS'
            and data.halign == 0 and data.valign == 0 and data.text_generation_flag == 0
            and not data.invisible and data.oblique == 0 and data.width == 1
            and isfinite(data.rotation) and abs(remainder(data.rotation, 360)) <= _EPSILON
            and data.extrusion.isclose(Vec3(0, 0, 1), rel_tol=0, abs_tol=_EPSILON)
            and data.hasattr('height') and data.height > 0 and abs(data.height - height) <= _EPSILON)


def _finish_reading(item: dict, texts: dict[str, list[Text]]) -> dict:
    """Read the specified surface finish printed on the drawing, in micrometres."""
    dimension_id = item['id']
    height = item.get('height')
    if item.get('layer') != 'DIMENSIONS' or type(height) not in (int, float) or not 0 < height <= 1e6:
        raise ValueError(f'Invalid surface finish for {dimension_id}')
    _point(item, 'base')
    label = finish_text(item)
    insert = Vec3(text_insert(item))
    matches = [text for text in texts.get(label, ()) if _finish_placement(text, insert, height)]
    if len(matches) != 1:
        raise ValueError(f'Expected one DWG TEXT for {dimension_id}, found {len(matches)}')
    data = matches[0].dxf
    specified = float(data.text.partition(' ')[2])
    if specified != item['value']:
        raise ValueError(f'Unexpected DWG surface finish for {dimension_id}')
    anchor = [data.insert.x + len(data.text) * 0.4 * data.height, data.insert.y + data.height / 2]
    return {'dimensionId': dimension_id, 'handle': data.handle, 'value': specified, 'anchor': anchor}


def dimension_readings(items: list[dict], drawing: Drawing) -> list[dict]:
    """Require a bijection even for repeated measurements and reordered model space."""
    if drawing.units != MM:
        raise ValueError('Expected DWG drawing units in millimetres')
    space = drawing.modelspace()
    dimensions = space.query('DIMENSION')
    if len(dimensions) != sum(item.get('type') in _DIM_TYPES for item in items):
        raise ValueError('Missing or unexpected DWG DIMENSION entities')
    texts: dict[str, list[Text]] = defaultdict(list)
    if any(item.get('type') == 'surface_finish' for item in items):
        for text in space.query('TEXT'):
            texts[text.dxf.text].append(text)
    for dim in dimensions:
        _check_native(dim)
    # Index radii by center and other dimensions by the leftmost extension origin.
    ordered = sorted(dimensions, key=_index_x)
    ids = set()
    handles = set()
    readings = []
    for item in items:
        dimension_id = item.get('id')
        if not isinstance(dimension_id, str) or not dimension_id.strip() or len(dimension_id) > 128 or dimension_id in ids:
            raise ValueError(f'Missing or duplicate dimension ID: {dimension_id}')
        ids.add(dimension_id)
        if item.get('type') == 'surface_finish':
            reading = _finish_reading(item, texts)
        elif item.get('type') == 'feature_control_frame' and dimension_id == FRAME_ID:
            reading = flatness_reading(item, space)
        elif item.get('type') == 'feature_control_frame' and dimension_id == POSITION_ID:
            if '_dimensions' not in item:
                raise ValueError('Missing flange position bindings')
            native = {dim['id']: drawing.entitydb[_dimension_reading(dim, ordered)['handle']]
                      for dim in item['_dimensions'].values()}
            reading = position_reading(item, space, native)
        else:
            reading = _dimension_reading(item, ordered)
        raw_handle = reading['handle']
        if not isinstance(raw_handle, str) or not re.fullmatch(r'(?!0+$)[0-9A-Fa-f]{1,16}', raw_handle):
            raise ValueError(f'Invalid DWG handle for {dimension_id}')
        handle = int(raw_handle, 16)
        if handle in handles:
            raise ValueError(f'DWG handle reused for {dimension_id}')
        handles.add(handle)
        readings.append(reading)
    return readings


def write_readback(dwg: Path, restored: Drawing, items: list[dict] | None) -> None:
    """Publish only complete, validated drawing annotations for the converted part."""
    if items is None:
        return
    readings = dimension_readings(items, restored)
    with dwg.open('rb') as stream:
        digest = hashlib.file_digest(stream, 'sha256').hexdigest()
    payload = {'schemaVersion': 1, 'dwgSha256': digest, 'dimensions': readings}
    with TemporaryDirectory(dir=dwg.parent) as temporary:
        partial = Path(temporary) / 'readback.json'
        partial.write_text(json.dumps(payload, ensure_ascii=False, allow_nan=False), encoding='utf-8')
        partial.replace(dwg.parent / 'readback.json')
