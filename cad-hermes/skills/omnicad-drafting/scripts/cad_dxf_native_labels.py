"""Qualified native DIMENSION readings for attachment review."""

import re

from cad_dxf_dimension_limits import MAGNITUDE


_DIAMETER = r'[Ø⌀∅Φφ]'
# Match the attachment inspection hint. A trailing x and number can be a multiplier.
_SHAFT_ZONE = r'(?:[a-hjkmnprstuvyz]|cd|ef|fg|js|z[abc])'
_SHAFT_FIT = re.compile(rf'{_DIAMETER}\s*({MAGNITUDE})\s*{_SHAFT_ZONE}(?:0[01]?|[1-9]|1[0-8])(?:\s*mm)?')
_REFERENCE = re.compile(rf'\(\s*(?:R|{_DIAMETER})?\s*({MAGNITUDE})\s*(?:mm)?\s*\)')


def qualified_reading(text: str) -> dict | None:
    """Keep the complete printed label. A fit code supplies no numerical limits."""
    if len(text.splitlines()) != 1:
        return None
    if reference := _REFERENCE.fullmatch(text):
        return {'value': float(reference[1].replace(',', '.')), 'reference': True}
    if fit := _SHAFT_FIT.fullmatch(text):
        value = float(fit[1].replace(',', '.'))
        if value > 0:
            return {'value': value, 'hasTolerance': True}
    return None
