"""Render editable frame geometry and preserve the original datum order."""

from ezdxf.enums import TextEntityAlignment


SYMBOLS = {
    'straightness': '—', 'circularity': '○', 'cylindricity': '⌭',
    'profile_line': '⌒', 'profile_surface': '⌓', 'parallelism': '∥',
    'perpendicularity': '⟂', 'angularity': '∠', 'concentricity': '◎',
    'symmetry': '≡', 'circular_runout': '↗', 'total_runout': '↗',
}


def flatness_vertices(cx: float, cy: float, size: float) -> list[tuple[float, float]]:
    return [
        (cx - size * .36, cy - size * .18), (cx + size * .18, cy - size * .18),
        (cx + size * .36, cy + size * .18), (cx - size * .18, cy + size * .18),
    ]


def cell_text_height(height: float, width: float, label: str) -> float:
    return min(height * .52, width * .80 / max(len(label), 1))


def position_cross(cx: float, cy: float, size: float) -> tuple:
    reach = size * .38
    return ((cx - reach, cy), (cx + reach, cy)), ((cx, cy - reach), (cx, cy + reach))


def draw_frame(space, item, attrs):
    x, y = item['insert']
    height = item['height']
    total = sum(cell['width'] for cell in item['cells'])
    space.add_lwpolyline([(x, y), (x + total, y), (x + total, y + height), (x, y + height)],
                         close=True, dxfattribs=attrs)
    for index, cell in enumerate(item['cells']):
        if index:
            space.add_line((x, y), (x, y + height), dxfattribs=attrs)
        width = cell['width']
        cx, cy = x + width / 2, y + height / 2
        size = min(width, height)
        symbol = cell.get('symbol')
        if symbol == 'flatness':
            space.add_lwpolyline(flatness_vertices(cx, cy, size), close=True, dxfattribs=attrs)
        elif symbol == 'position':
            space.add_circle((cx, cy), size * .25, dxfattribs=attrs)
            for start, end in position_cross(cx, cy, size):
                space.add_line(start, end, dxfattribs=attrs)
        else:
            label = SYMBOLS[symbol] if symbol else cell.get('value', cell.get('datum', ''))
            text_height = cell_text_height(height, width, label)
            label = label.replace('⌀', 'Ø')
            style = 'CADSymbols' if 'Ø' in label else 'Standard'
            text = space.add_text(label, dxfattribs={**attrs, 'height': text_height, 'style': style})
            text.set_placement((cx, cy), align=TextEntityAlignment.MIDDLE_CENTER)
        x += width
