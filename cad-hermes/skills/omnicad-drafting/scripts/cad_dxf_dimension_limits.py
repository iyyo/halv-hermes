"""Explicit printed deviations and manual dimension overrides for source balloons."""

from decimal import Decimal
from math import isclose, isfinite
import re

from ezdxf import bbox
from ezdxf.entities import Dimension
from ezdxf.lldxf.const import DIM_ALIGNED, DIM_DIAMETER, DIM_LINEAR, DIM_RADIUS
from ezdxf.lldxf.encoding import decode_dxf_unicode
from ezdxf.math import BoundingBox2d
from ezdxf.tools.text import plain_mtext
from ezdxf.units import MM


MAGNITUDE = r'(?:[0-9]+(?:[.,][0-9]+)?|[.,][0-9]+)'
ScaledView = tuple[float, float, BoundingBox2d]
_SIGNS = str.maketrans('−–－＋／µu', '---+/μμ')
_GROUPING = re.compile(r'(?<![0-9])(?:[1-9]|[0-9]{2,3}),[0-9]{3}(?![0-9])')
_UNIT = r'(?:\s*(mm|°|μm))?'
_NOMINAL = rf'(.*?[0-9]){_UNIT}\s*'
_SIGNED = rf'([+-]\s*{MAGNITUDE}){_UNIT}'
_TOLERANCE = re.compile(rf'{_NOMINAL}(?:±\s*{MAGNITUDE}{_UNIT}|{_SIGNED}\s*/\s*{_SIGNED})')
_SIDE = rf'([上下])偏差\s*[:：=]?\s*([+-]\s*{MAGNITUDE}|0(?:\.0+)?){_UNIT}'
_LABELLED = re.compile(rf'{_NOMINAL}{_SIDE}(?:\s*[/，,]?\s*{_SIDE})?')
_DIAMETER = r'[Ø⌀∅Φφ]'
_FIELD = r'((?:D1\s*/\s*)?PCD|D[12]?|L2?|b|f)(?:\s*[:：=])?'
_BOUND = re.compile(
    rf'(?:(?:{_FIELD}|({_DIAMETER}|R))?\s*[≤≥]|[≤≥]\s*({_DIAMETER}))'
    rf'\s*([+-]?{MAGNITUDE}){_UNIT}')


def _bound(text: str) -> tuple[str, str | None] | None:
    match = _BOUND.fullmatch(text)
    if not match:
        return None
    field, before, after, value, unit = match.groups()
    prefix = field or before or after
    if not prefix:
        return value, unit
    if unit == '°':
        return None
    if before or after or prefix.endswith('PCD'):
        if value[0] in '+-' or Decimal(value) <= 0:
            return None
    # Restore the separator consumed by the comparator in fields such as D2≥132.
    return f'{prefix} {value}', unit


def toleranced_nominal(text: str) -> tuple[str, str | None] | None:
    """Match one explicit limit or deviation, keeping the printed text as evidence."""
    if len(text.splitlines()) != 1:
        return None
    text = text.translate(_SIGNS)
    # Keep punctuation between labelled deviations. Only digits on both sides
    # can make a decimal comma, and 1,020 could also be a grouped integer.
    if re.search(r',[0-9]', text):
        if '.' in text or _GROUPING.search(text) or re.search(r'(?<![0-9]),[0-9]', text):
            return None
        text = re.sub(r'(?<=[0-9]),(?=[0-9])', '.', text)
    if '≤' in text or '≥' in text:
        return _bound(text)
    if '偏差' in text:
        match = _LABELLED.fullmatch(text)
        if not match:
            return None
        nominal, unit, side, first, first_unit, other, second, second_unit = match.groups()
        if side == other:
            return None
        upper, lower = (first, second) if side == '上' else (second, first)
        offsets = (first_unit, second_unit) if other else (first_unit,)
    else:
        match = _TOLERANCE.fullmatch(text)
        if not match:
            return None
        nominal, unit, symmetric_unit, upper, upper_unit, lower, lower_unit = match.groups()
        offsets = (upper_unit, lower_unit) if upper else (symmetric_unit,)

    # Micron offsets cannot establish the nominal unit. For a millimetre nominal
    # each directed offset must explicitly carry its own micron unit.
    if not unit and 'μm' in offsets:
        return None
    units = {unit, *offsets} - {None}
    if len(units) > 1 and not (unit == 'mm' and '±' not in text and set(offsets) == {'μm'}):
        return None
    if upper and lower:
        high, low = (Decimal(''.join(value.split())) for value in (upper, lower))
        if high < low:
            return None
    return nominal, unit or next(iter(units), None)


def scaled_views(spaces: dict) -> list[ScaledView]:
    """Bound unpaired scaled geometry in model space, independently of its annotations."""
    geometry = {}
    views = []
    for path, (layout, transform) in spaces.items():
        if not path:
            continue
        x = transform.transform_direction((1, 0, 0)).magnitude
        y = transform.transform_direction((0, 1, 0)).magnitude
        if isclose(x, 1) and isclose(y, 1):
            continue
        if layout.name not in geometry:
            shapes = layout.query('LINE ARC CIRCLE ELLIPSE LWPOLYLINE POLYLINE SPLINE')
            geometry[layout.name] = bbox.extents(shapes, fast=True)
        box = geometry[layout.name]
        if box.has_data:
            bounds = BoundingBox2d(transform.transform_vertices(box.cube_vertices()))
            bounds.grow(1e-7)
            views.append((min(x, y), max(x, y), bounds))
    return views


def override_conflict(dimension: Dimension, row: dict, shown: float,
                      views: list[ScaledView]) -> dict[str, float] | None:
    """Compare a literal printed override with an unambiguous millimetre measurement."""
    doc = dimension.doc
    if doc.units != MM or row['type'] not in (DIM_LINEAR, DIM_ALIGNED, DIM_DIAMETER, DIM_RADIUS):
        return None
    literal = dimension.dxf.text
    printed = row['labels'][0]['text']
    if not literal or '<>' in literal or '°' in printed:
        return None
    # LibreDWG can leave Unicode escapes in DIMENSION even when its MTEXT is decoded.
    if decode_dxf_unicode(plain_mtext(literal)).strip() != printed:
        return None
    # A limit is not a nominal, and a micron nominal is not a millimetre measurement.
    if '≤' in printed or '≥' in printed:
        return None
    if (parts := toleranced_nominal(printed)) and parts[1] == 'μm':
        return None
    measured = row['definitionMeasurement']
    factor = row['linearFactor']
    if measured is None or measured <= 0 or not isfinite(factor) or factor <= 0:
        return None
    # LibreDWG can write a zero group 42 when the source has no cached measurement.
    cached = row['nativeMeasurement']
    if cached and not isclose(measured, cached, rel_tol=1e-9, abs_tol=1e-8):
        return None
    if any(doc.entitydb[handle].has_scaling for handle in row['insertPath']):
        return None
    # A model-space dimension can measure the projection of a scaled part.
    for key in ('sourceCircle', 'sourceEdges'):
        source = row.get(key)
        if source and not isclose(measured, source['value'], rel_tol=1e-9, abs_tol=1e-8):
            return None

    style = dimension.override()
    if style.get('dimlunit', 2) != 2 or style.get('dimalt') or style.get('dimlim'):
        return None
    expected = measured * factor
    places = style.get('dimdec', 2)
    increment = style.get('dimrnd', 0)
    if not isfinite(expected) or not 0 <= places <= 8 or not isfinite(increment) or increment < 0:
        return None
    # DIMRND rounds the scaled length before DIMDEC limits the printed decimals.
    allowance = (increment + 10 ** -places) / 2 + 1e-8
    if isclose(expected, shown, rel_tol=1e-9, abs_tol=allowance) or isclose(measured, shown, abs_tol=1e-8):
        return None
    if views and not row['insertPath']:
        data = dimension.dxf
        if row['type'] in (DIM_LINEAR, DIM_ALIGNED):
            start, end = data.defpoint2, data.defpoint3
        else:
            start, end = data.defpoint, data.defpoint4
        for low, high, bounds in views:
            if (low * shown - allowance <= expected <= high * shown + allowance
                    and bounds.inside(start) and bounds.inside(end)):
                return None
    return {'expected': expected, 'shown': shown}
