"""Shared native geometry checks for flange tolerance frames."""

from math import isfinite, remainder

from ezdxf.entities import Leader, Text
from ezdxf.enums import TextEntityAlignment
from ezdxf.layouts import Modelspace
from ezdxf.math import Vec2, Vec3

from cad_group_sections import EPS, contains_cut
from cad_surface import leader_signature


def positive(value: object) -> bool:
    return type(value) in (float, int) and 0 < value <= 1e6


def point(values: object) -> Vec2:
    if (not isinstance(values, (list, tuple)) or len(values) != 2
            or any(type(v) not in (float, int) or not -1e6 <= v <= 1e6 for v in values)):
        raise ValueError('Invalid flange annotation point')
    return Vec2(values)


def visible(entity) -> bool:
    data = entity.dxf
    if (data.invisible or data.layer not in entity.doc.layers or not data.handle
            or entity.doc.entitydb.get(data.handle) is not entity):
        return False
    layer = entity.doc.layers.get(data.layer)
    return (not layer.is_off() and not layer.is_frozen() and data.linetype.upper() in ('BYLAYER', 'CONTINUOUS')
            and layer.dxf.linetype.upper() == 'CONTINUOUS')


def outline(entity, points: list | tuple) -> bool:
    return (len(entity) == len(points) and entity.closed and not entity.has_arc and not entity.has_width
            and not entity.dxf.elevation and not entity.dxf.thickness and entity.dxf.extrusion == (0, 0, 1)
            and visible(entity) and contains_cut(list(map(Vec2, entity.vertices())), points))


def on_face(tip: Vec2, start: Vec2, end: Vec2, y: float) -> bool:
    return (abs(tip.y - y) <= EPS and abs(start.y - y) <= EPS and abs(end.y - y) <= EPS
            and min(start.x, end.x) < tip.x < max(start.x, end.x))


def check_face_label(space: Modelspace, note: dict, key: str) -> None:
    insert = point(note.get('insert'))
    labels = [t for t in space.query('TEXT[layer=="NOTES"]') if t.dxf.text == note['text']]
    if len(labels) != 1 or not visible(labels[0]) or not labels[0].get_placement()[1].distance(insert) <= EPS:
        raise ValueError(f'Wrong DWG {key} face label')


def centered_text(space: Modelspace, center: Vec3, label: str, size: float, style: str, key: str) -> Text:
    """Group 11 stays at the cell center when CAD recalculates the baseline origin."""
    matches = [text for text in space.query('TEXT')
               if text.get_placement()[1].distance(center) <= EPS]
    if len(matches) != 1:
        raise ValueError(f'Expected one DWG TEXT for {key}, found {len(matches)}')
    text = matches[0]
    data = text.dxf
    if (data.layer != 'DIMENSIONS' or data.text != label or not visible(text) or data.style.upper() != style
            or text.get_align_enum() != TextEntityAlignment.MIDDLE_CENTER or not data.hasattr('align_point')
            or data.text_generation_flag or data.oblique or data.width != 1 or data.thickness
            or data.extrusion != (0, 0, 1) or not isfinite(data.rotation) or abs(remainder(data.rotation, 360)) > EPS
            or not abs(data.height - size) <= EPS):
        raise ValueError(f'Wrong DWG TEXT for {key}')
    return text


def check_leader(leader: Leader, tip: Vec2, bend: Vec2, end: Vec2, height: float) -> None:
    data = leader.dxf
    # DWG exporters omit group 75 when false. ezdxf's default for an absent 75 is true.
    if (not visible(leader) or data.layer != 'DIMENSIONS' or data.get('has_hookline', 0)
            or data.normal_vector != (0, 0, 1) or data.annotation_type != 3 or not positive(height)
            or abs(bend.y - end.y) > EPS or end.x - bend.x < height - EPS
            or abs(bend.y - tip.y) <= EPS or bend.distance(tip) < height - EPS):
        raise ValueError('Invalid flange LEADER')
    vertices, triangle, *_ = leader_signature(leader)
    for actual, expected in zip(vertices, (tip, bend, end), strict=True):
        if not Vec3(actual).distance(expected) <= EPS:
            raise ValueError('Displaced DWG flange LEADER')
    offset = (bend - tip).normalize(height)
    base = tip + offset * 0.8
    half = offset.orthogonal() * 0.15
    if len(triangle) != 3 or any(not any(Vec3(v).distance(p) <= EPS for v in triangle)
                                 for p in (tip, base - half, base + half)):
        raise ValueError('Wrong DWG flange LEADER arrow')


def frame_leader(space: Modelspace, frame: dict) -> Leader:
    leader = frame['_leader']
    end = point(frame['insert']) + Vec2(0, frame['height'] / 2)
    leaders = space.query('LEADER')
    matches = [line for line in leaders if line.vertices and Vec3(line.vertices[-1]).distance(end) <= EPS]
    if len(leaders) != frame['_leader_count'] or len(matches) != 1:
        raise ValueError(f"Expected one LEADER ending at {frame['id']}")
    check_leader(matches[0], point(leader.get('point')), point(leader.get('base')), end, leader.get('height'))
    return matches[0]
