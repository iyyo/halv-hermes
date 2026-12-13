"""Render an audited drawing and verify an independently converted DWG."""

import argparse
import json
import math
import os
from pathlib import Path
import subprocess
import sys

import ezdxf

FEATURE_CONTROL_SYMBOLS = {
    'straightness': '—', 'flatness': '▱', 'circularity': '○', 'cylindricity': '⌭',
    'profile_line': '⌒', 'profile_surface': '⌓', 'parallelism': '∥',
    'perpendicularity': '⟂', 'angularity': '∠', 'position': '⌖',
    'concentricity': '◎', 'symmetry': '≡', 'circular_runout': '↗', 'total_runout': '↗',
}


def chinese_font_path() -> Path:
    configured_font = os.environ.get('HALV_CAD_CHINESE_FONT')
    font_path = Path(configured_font) if configured_font else Path(
        os.environ.get('WINDIR', r'C:\Windows')) / 'Fonts' / 'simhei.ttf'
    if not font_path.is_file():
        raise FileNotFoundError(f'Chinese CAD font was not found: {font_path}')
    return font_path


def cad_symbol_font_path() -> Path:
    font_path = Path(os.environ.get('WINDIR', r'C:\Windows')) / 'Fonts' / 'STXIHEI.TTF'
    if not font_path.is_file():
        raise FileNotFoundError(f'CAD diameter-symbol font was not found: {font_path}')
    return font_path


def build_dxf(folder: Path, dxf: Path, font_path: Path) -> ezdxf.document.Drawing:
    drawing = ezdxf.new('R2000', units=4)
    drawing.styles.get('Standard').dxf.font = font_path.name
    drawing.styles.new('CADSymbols').dxf.font = cad_symbol_font_path().name
    space = drawing.modelspace()
    request = json.loads((folder / 'input.json').read_text(encoding='utf-8'))
    for item in request['entities']:
        layer = item.get('layer', '0')
        if layer not in drawing.layers:
            drawing.layers.new(layer)
        attrs = {'layer': layer}
        kind = item['type']
        if kind == 'line':
            space.add_line(item['start'], item['end'], dxfattribs=attrs)
        elif kind == 'circle':
            space.add_circle(item['center'], item['radius'], dxfattribs=attrs)
        elif kind == 'arc':
            space.add_arc(item['center'], item['radius'], item['start_angle'],
                          item['end_angle'], dxfattribs=attrs)
        elif kind == 'polyline':
            space.add_lwpolyline(item['points'], close=item['closed'], dxfattribs=attrs)
        elif kind == 'spline':
            space.add_spline(fit_points=item['points'], degree=min(3, len(item['points']) - 1),
                             dxfattribs=attrs)
        elif kind == 'text':
            height = item['height']
            text = item['text'].replace('⌀', 'Ø')
            if text == '技术要求':
                height = 6
            elif text.startswith(('1 对材料的要求', '2 未注锐角倒钝')):
                height = 3.5
            elif text == '共   张   第   张':
                height = 2.4
            text_style = 'CADSymbols' if 'Ø' in text else 'Standard'
            space.add_text(text, dxfattribs={
                **attrs, 'insert': item['insert'], 'height': height,
                'style': text_style,
                'rotation': item.get('rotation', 0),
            })
        elif kind == 'linear_dimension':
            dimension = space.add_linear_dim(base=item['base'], p1=item['start'],
                                             p2=item['end'], angle=item['angle'],
                                             dxfattribs=attrs)
            dimension.render()
        elif kind == 'feature_control_frame':
            x, y = item['insert']
            height = item['height']
            total_width = sum(cell['width'] for cell in item['cells'])
            space.add_lwpolyline(
                [(x, y), (x + total_width, y), (x + total_width, y + height),
                 (x, y + height)], close=True, dxfattribs=attrs,
            )
            cursor = x
            for index, cell in enumerate(item['cells']):
                if index < len(item['cells']) - 1:
                    space.add_line((cursor + cell['width'], y),
                                   (cursor + cell['width'], y + height), dxfattribs=attrs)
                label = FEATURE_CONTROL_SYMBOLS.get(cell.get('symbol'),
                                                     cell.get('value', cell.get('datum', '')))
                space.add_text(label, dxfattribs={
                    **attrs, 'insert': (cursor + 0.45, y + height * 0.2),
                    'height': min(height * 0.58, cell['width'] * 0.62),
                })
                cursor += cell['width']
        else:
            raise ValueError(f'Unsupported drawing entity: {kind}')
    if drawing.audit().errors or len(space) < len(request['entities']):
        raise ValueError('Invalid drawing geometry')
    dxf.parent.mkdir(parents=True, exist_ok=True)
    drawing.saveas(dxf)
    return drawing


def run(*args: str) -> None:
    subprocess.run(args, check=True, stdout=sys.stderr, timeout=40)


def sheet_bounds(drawing: ezdxf.document.Drawing, folder: Path) -> tuple[float, float, float, float] | None:
    request = json.loads((folder / 'input.json').read_text(encoding='utf-8'))
    sheet = request.get('sheet')
    if not sheet:
        return None
    bounds = tuple(float(value) for value in sheet['bounds'])
    from ezdxf import bbox
    extents = bbox.extents(drawing.modelspace())
    tolerance = 0.25
    if (extents.extmin.x < bounds[0] - tolerance or extents.extmin.y < bounds[1] - tolerance
            or extents.extmax.x > bounds[2] + tolerance or extents.extmax.y > bounds[3] + tolerance):
        raise ValueError('Drawing geometry exceeds the declared sheet bounds')
    return bounds


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('folder', type=Path)
    parser.add_argument('stage', choices=('render', 'convert'))
    parser.add_argument('--name', required=True)
    parser.add_argument('--converter')
    parser.add_argument('--reader')
    args = parser.parse_args()
    folder = args.folder
    dxf = folder / 'source' / 'drawing.dxf'
    dwg = folder / f'{args.name}.dwg'
    if args.stage == 'render':
        font_path = chinese_font_path()
        symbol_font_path = cad_symbol_font_path()
        import matplotlib
        matplotlib.use('Agg')
        from ezdxf.addons.drawing.matplotlib import MatplotlibBackend
        from ezdxf.addons.drawing.frontend import Frontend
        from ezdxf.addons.drawing.properties import LayoutProperties, RenderContext
        from ezdxf import bbox
        from ezdxf.fonts import fonts as ezdxf_fonts
        from ezdxf.fonts.font_manager import get_ttf_font_face
        import matplotlib.pyplot as plt

        font_face = get_ttf_font_face(font_path)
        ezdxf_fonts.font_manager._font_cache.add_entry(font_path, font_face)
        drawing = build_dxf(folder, dxf, font_path)
        ezdxf_fonts.font_manager._font_cache.add_entry(
            symbol_font_path, get_ttf_font_face(symbol_font_path),
        )
        figure = plt.figure(figsize=(11.69, 8.27), dpi=300)
        axes = figure.add_axes((0, 0, 1, 1))
        backend = MatplotlibBackend(axes, adjust_figure=False)
        context = RenderContext(drawing)
        frontend = Frontend(context, backend)
        layout_properties = LayoutProperties.from_layout(drawing.modelspace())
        layout_properties.set_colors('#FFFFFF', '#000000')
        frontend.draw_layout(
            drawing.modelspace(), finalize=True, layout_properties=layout_properties,
        )
        # Keep the exported sheet fixed to A4 landscape and provide enough inset
        # for the drawing extents discovered by ezdxf, including oversized notes.
        sheet = sheet_bounds(drawing, folder)
        if sheet:
            min_x, min_y, max_x, max_y = sheet
        else:
            bounds = bbox.extents(drawing.modelspace())
            min_x, min_y = bounds.extmin.x, bounds.extmin.y
            max_x, max_y = bounds.extmax.x, bounds.extmax.y
        width = max_x - min_x
        height = max_y - min_y
        margin = max(width, height) * 0.035
        sheet_ratio = 297 / 210
        content_width = width + 2 * margin
        content_height = height + 2 * margin
        if content_width / content_height > sheet_ratio:
            content_height = content_width / sheet_ratio
        else:
            content_width = content_height * sheet_ratio
        center_x = (min_x + max_x) / 2
        center_y = (min_y + max_y) / 2
        axes.set_xlim(center_x - content_width / 2, center_x + content_width / 2)
        axes.set_ylim(center_y - content_height / 2, center_y + content_height / 2)
        axes.set_aspect('equal', adjustable='box')
        figure.savefig(folder / f'{args.name}.pdf', dpi=300, facecolor='#FFFFFF')
        plt.close(figure)
        return

    if not args.converter or not args.reader:
        raise ValueError('Configure dxf2dwg and dwgread for drawing without AutoCAD')
    run(args.converter, '--as', 'r2000', '-o', str(dwg), str(dxf))
    readback = folder / 'readback.dxf'
    run(args.reader, '-O', 'DXF', '-o', str(readback), str(dwg))
    # LibreDWG's Windows text-mode exporter can double the carriage returns.
    contents = readback.read_bytes()
    if b'\r\r\n' in contents:
        readback.write_bytes(contents.replace(b'\r\r\n', b'\r\n'))
    restored = ezdxf.readfile(readback)
    source = ezdxf.readfile(dxf)
    if not len(restored.modelspace()) or restored.audit().errors:
        raise ValueError('Invalid DWG readback')
    if sorted(entity.dxftype() for entity in restored.modelspace()) != sorted(
        entity.dxftype() for entity in source.modelspace()
    ):
        raise ValueError('DWG conversion changed the drawing entity types or counts')


if __name__ == '__main__':
    main()
