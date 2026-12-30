"""Editable millimetre dimensions for stepped stem profiles and local views."""

import re
from math import isclose

from ezdxf.entities import Dimension
from ezdxf.entities.dimstyleoverride import DimStyleOverride
from ezdxf.math import Vec2

from cad_section import dimension_label


_DETAIL = re.compile(
    r'stem-detail-[1-9][0-9]*-(?:chamfer-size|(?:thread|slot|square|centerHole)-([A-Za-z][A-Za-z0-9]*))-dimension'
)
_DIAMETERS = {'diameter', 'drillDiameter', 'rootDiameter', 'outerDiameter', 'seatDiameter'}


def shaft_segments(segments: list[dict]) -> dict[str, dict]:
    """Index only main-view shaft diameters, including custom segment IDs."""
    return {f"segment-{segment.get('id', index)}-diameter": segment
            for index, segment in enumerate(segments, 1)}


def _diameter_post(segment: dict) -> str:
    grade = segment.get('designation')
    return 'Ø<>' + (f' {grade}' if grade else '')


def check_shaft_label(dim: Dimension, name: str, segment: dict) -> None:
    """Check both editable formatting and the anonymous block against this revision."""
    diameter = segment['diameter']
    post = _diameter_post(segment)
    label = post.replace('<>', f'{diameter:.3f}'.rstrip('0').rstrip('.'))
    if (not isclose(dim.get_measurement(), diameter, rel_tol=0, abs_tol=1e-9)
            or dimension_label(dim) != ('<>', post, (label,), (3, ord('.'), 8, 0))):
        raise ValueError(f'Unexpected DWG DIMENSION label for {name}: expected {label}')


class StemDimensions:
    def __init__(self, segments: list[dict]) -> None:
        length = sum(segment['length'] for segment in segments)
        diameter = max(segment['diameter'] for segment in segments)
        self.scale = max(0.3, min(length / 180, diameter / 40))
        details = ('thread', 'slot', 'square', 'centerHole', 'chamfer')
        self.has_details = any(key in segment for segment in segments for key in details)
        self.labels = {'total-length': '(<>)'}
        for name, segment in shaft_segments(segments).items():
            self.labels[name] = _diameter_post(segment)

    def configure(self, dim: DimStyleOverride, item: dict) -> None:
        name = item['id']
        post = self.labels.get(name, '<>')
        detail = _DETAIL.fullmatch(name)
        if detail:
            post = 'Ø<>' if detail.group(1) in _DIAMETERS else '<>'
        elif name.startswith('stem-detail-'):
            raise ValueError(f'Invalid stem detail dimension ID: {name}')
        scale = self.scale
        dim.update({'dimtxt': 2.5 * scale, 'dimasz': 2 * scale, 'dimexo': scale,
                    'dimexe': 1.5 * scale, 'dimgap': 0.8 * scale, 'dimtad': 1,
                    'dimdec': 3, 'dimzin': 8, 'dimdsep': ord('.'), 'dimpost': post})
        if detail:
            _place_detail(dim, item)
        elif self.has_details and post.startswith('Ø'):
            # Keep main-view diameter labels between the axis and the stock outline.
            diameter = dim.dimension.get_measurement()
            if _label_space(dim, diameter) <= diameter / 2:
                dim.shift_text(dh=diameter / 4, dv=0)


def _label_space(dim: DimStyleOverride, measured: float) -> float:
    digits = f'{measured:.3f}'.rstrip('0').rstrip('.')
    width = len(dim['dimpost'].replace('<>', digits)) * dim['dimtxt']
    return width + 2 * dim['dimgap']


def _place_detail(dim: DimStyleOverride, item: dict) -> None:
    measured = dim.dimension.get_measurement()
    nominal = item.get('expected', round(measured, 3))
    # Projection of translated or rotated endpoints can carry sub-micrometre float noise.
    if nominal <= 0 or nominal != round(nominal, 3) or not isclose(measured, nominal, rel_tol=0, abs_tol=1e-8):
        raise ValueError(f"Invalid stem dimension {item['id']}: expected {nominal} mm, measured {measured} mm")

    data = dim.dimension.dxf
    axis = Vec2.from_deg_angle(data.angle)
    first, last = Vec2(data.defpoint2), Vec2(data.defpoint3)
    # A right-end depth runs towards -X. ezdxf orients arrows along the dimension axis.
    if (last - first).dot(axis) < 0:
        data.defpoint2, data.defpoint3 = data.defpoint3, data.defpoint2
    if 90 < data.angle < 270:
        data.text_rotation = data.angle - 180

    if _label_space(dim, measured) <= measured:
        return
    # Offset the native text midpoint on the outer side of both extension lines.
    normal = axis.orthogonal()
    middle = first.lerp(last)
    distance = (Vec2(item['base']) - middle).dot(normal)
    clearance = dim['dimexe'] + dim['dimgap'] + dim['dimtxt'] / 2
    offset = distance + (clearance if distance >= 0 else -clearance)
    dim.set_location(middle + normal * offset)
