"""Render an audited drawing and verify an independently converted DWG."""

import argparse
from collections import Counter
import math
import os
from pathlib import Path
import re
import subprocess
import sys
from tempfile import TemporaryDirectory

import ezdxf
from ezdxf import bbox
from ezdxf.lldxf.encoding import decode_dxf_unicode
from ezdxf.math import arc_angle_span_deg
import cad_angular
import cad_diameter
from cad_blind_hole import check_blind_holes
from cad_center_hole import check_center_holes
import cad_datum
import cad_radius
import cad_section
import cad_surface
from cad_countersink import check_countersinks
from cad_flange_groups import check_flange_groups
from cad_native_conversion import autocad_2019_console, convert_native
from cad_pdf import render_pdf
from cad_readback import prepare_readback, read_drawing, read_request, write_readback
from cad_readback_diff import write_failure_diff
from cad_stem import StemDimensions
from cad_taper_pin import check_taper_pins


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


def check_features(request: dict, drawing: ezdxf.document.Drawing) -> None:
    check_flange_groups(request, drawing)
    check_taper_pins(request, drawing)
    check_countersinks(request, drawing)
    check_blind_holes(request, drawing)
    check_center_holes(request, drawing)
    cad_datum.check_datums(request, drawing)


def build_dxf(folder: Path, dxf: Path, font_path: Path) -> ezdxf.document.Drawing:
    drawing = ezdxf.new('R2000', units=4)
    # The empty R2000 template refers to ISO-25 but defines only Standard.
    drawing.header['$DIMSTYLE'] = 'Standard'
    drawing.styles.get('Standard').dxf.font = font_path.name
    drawing.styles.new('CADSymbols').dxf.font = cad_symbol_font_path().name
    space = drawing.modelspace()
    request = read_request(folder)
    cad_radius.validate_targets(request)
    cad_diameter.validate_targets(request)
    callouts = cad_surface.callout_ends(request)
    stem = StemDimensions(request['stem']['recipe']['segments']) if 'stem' in request else None
    drawing_scale = stem.scale if stem else 1
    if 'flange' in request:
        recipe = request['flange']['recipe']
        cad_section.check_flange_bore(recipe, request['entities'])
        drawing_scale = recipe['outerDiameter'] / 200
    if 'flange' in request or stem:
        drawing.dimstyles.get('Standard').dxf.dimtxsty = 'CADSymbols'
    for name, style in request.get('layers', {}).items():
        layer = drawing.layers.get(name) if name in drawing.layers else drawing.layers.new(name)
        if 'color' in style:
            layer.color = style['color']
        if 'weight' in style:
            layer.dxf.lineweight = style['weight']
            if layer.dxf.lineweight != style['weight']:
                raise ValueError(f'Unsupported lineweight on layer {name}')
        if 'linetype' in style:
            pattern = style['linetype']
            if pattern not in drawing.linetypes:
                segments = {'CENTER': [20, 12, -3, 2, -3], 'DASHED': [9, 6, -3]}
                drawing.linetypes.add(pattern, pattern=segments[pattern])
            layer.dxf.linetype = pattern
    for item in request['entities']:
        layer = item.get('layer', '0')
        if layer not in drawing.layers:
            drawing.layers.new(layer)
        attrs, kind = {'layer': layer}, item['type']
        if kind == 'line':
            space.add_line(item['start'], item['end'], dxfattribs=attrs)
        elif kind == 'circle':
            space.add_circle(item['center'], item['radius'], dxfattribs=attrs)
        elif kind == 'arc':
            space.add_arc(item['center'], item['radius'], item['start_angle'], item['end_angle'], dxfattribs=attrs)
        elif kind == 'polyline':
            space.add_lwpolyline(item['points'], close=item['closed'], dxfattribs=attrs)
        elif kind == 'hatch':
            cad_section.draw_hatch(space, item['points'], attrs, drawing_scale)
        elif kind == 'spline':
            space.add_spline(fit_points=item['points'], degree=min(3, len(item['points']) - 1),
                             dxfattribs=attrs)
        elif kind == 'text':
            text = item['text'].replace('⌀', 'Ø')
            symbols = 'Ø' in text or (stem and ('□' in text or '×' in text))
            space.add_text(text, dxfattribs={
                **attrs, 'insert': item['insert'], 'height': item['height'],
                'style': 'CADSymbols' if symbols else 'Standard', 'rotation': item.get('rotation', 0),
            })
        elif kind in ('leader', 'surface_finish'):
            cad_surface.draw_callout(space, item, callouts[item['id']])
        elif kind == 'angular_dimension':
            cad_angular.draw_angular(space, item, attrs)
        elif kind == 'radius_dimension':
            cad_radius.draw_radius(space, item, stem=stem is not None)
        elif kind == 'diameter_dimension':
            cad_diameter.draw_diameter(space, item)
        elif kind == 'linear_dimension':
            dimension = space.add_linear_dim(base=item['base'], p1=item['start'], p2=item['end'],
                                             angle=item.get('angle', 0) % 360, dxfattribs=attrs)
            if 'flange' in request:
                cad_section.configure_flange_dimension(dimension, recipe, item, drawing_scale)
            elif stem:
                stem.configure(dimension, item)
            dimension.render()
            measured = dimension.dimension.get_measurement()
            expected = item.get('expected')
            if expected is not None and not math.isclose(measured, expected, rel_tol=0, abs_tol=max(1, expected) * 1e-6):
                raise ValueError(f'Dimension mismatch: expected {expected} mm, measured {measured} mm')
            # Cache the rendered geometry's projection (DXF 42), keeping the native <> text.
            dimension.dimension.dxf.actual_measurement = measured
        elif kind in ('feature_control_frame', 'datum_feature'):
            cad_datum.draw_annotation(space, item, attrs, request.get('layers', {}))
        else:
            raise ValueError(f'Unsupported drawing entity: {kind}')
    if drawing.audit().errors or len(space) < len(request['entities']):
        raise ValueError('Invalid drawing geometry')
    check_features(request, drawing)
    dxf.parent.mkdir(parents=True, exist_ok=True)
    drawing.saveas(dxf)
    if callouts:
        cad_surface.explicit_arrowheads(dxf)
    return drawing


def run(*args: str) -> None:
    subprocess.run(args, check=True, stdout=sys.stderr, timeout=40)


def converter_input(dxf: Path) -> Path:
    # LibreDWG 0.15 reads group 50 only after the AcDbRotatedDimension marker.
    # ezdxf writes it at the end of the preceding subclass. Keep the original
    # DXF for comparison and normalize only the converter's input.
    data = dxf.read_bytes()
    converted = re.sub(
        rb'(^ *50\r?\n[-+0-9.eE]+\r?\n)(100\r?\nAcDbRotatedDimension\r?\n)',
        rb'\2\1', data, flags=re.MULTILINE,
    )
    converted = cad_angular.libredwg_input(converted)
    if converted == data:
        return dxf
    adjusted = dxf.with_name('libredwg-input.dxf')
    adjusted.write_bytes(converted)
    return adjusted


def sheet_bounds(drawing: ezdxf.document.Drawing, folder: Path) -> tuple[float, float, float, float] | None:
    sheet = read_request(folder).get('sheet')
    if not sheet:
        return None
    bounds = tuple(float(value) for value in sheet['bounds'])
    extents = bbox.extents(drawing.modelspace())
    tolerance = 0.25
    if (extents.extmin.x < bounds[0] - tolerance or extents.extmin.y < bounds[1] - tolerance
            or extents.extmax.x > bounds[2] + tolerance or extents.extmax.y > bounds[3] + tolerance):
        raise ValueError(f'Drawing geometry exceeds the declared sheet bounds: '
                         f'{extents.extmin} to {extents.extmax}, sheet {bounds}')
    return bounds


def geometry_signature(entity):
    def point(values, places=6):
        return tuple(round(float(value), places) for value in values)

    def font(style):
        return style.upper(), Path(entity.doc.styles.get(style).dxf.font).name.casefold()

    data, kind = entity.dxf, entity.dxftype()
    layer = decode_dxf_unicode(data.layer).upper()
    if kind == 'LINE':
        geometry = point(data.start), point(data.end)
    elif kind == 'CIRCLE':
        geometry = point(data.center), round(data.radius, 9)
    elif kind == 'ARC':
        span = arc_angle_span_deg(data.start_angle, data.end_angle)
        geometry = point(data.center), round(data.radius, 6), round(data.start_angle % 360, 6) % 360, round(span, 6)
    elif kind == 'LWPOLYLINE':
        places = 9 if layer == 'SECTION' else 6
        vertices = tuple(point(vertex, places) for vertex in entity.get_points('xyb'))
        geometry = entity.closed, round(data.elevation, 6), vertices
    elif kind == 'HATCH':
        geometry = cad_section.hatch_signature(entity)
    elif kind == 'LEADER':
        geometry = cad_surface.leader_signature(entity)
    elif kind == 'SPLINE':
        geometry = data.degree, tuple(point(vertex) for vertex in entity.fit_points)
    elif kind == 'TEXT':
        # AutoCAD recomputes the baseline origin for centered text. Its alignment
        # point is authoritative. Aligned and fitted text have two anchors.
        alignment, start, end = entity.get_placement()
        geometry = (data.text, alignment.name, point(start), point(end) if end is not None else None,
                    round(data.height, 6), round(data.rotation % 360, 6), data.text_generation_flag, font(data.style))
    elif kind == 'DIMENSION':
        dimensions = cad_radius if entity.dimtype == cad_radius.DIM_RADIUS else cad_angular
        geometry = dimensions.dimension_signature(entity)
        geometry += (font(entity.override().get('dimtxsty') or 'Standard'),)
    else:
        raise ValueError(f'Unsupported drawing entity in DWG verification: {kind}')
    if kind in ('ARC', 'CIRCLE', 'LWPOLYLINE', 'TEXT', 'DIMENSION'):
        geometry += (point(data.extrusion),)
    if (kind in ('LINE', 'ARC', 'CIRCLE', 'LWPOLYLINE')
            and layer in ('HIDDEN', 'CENTER', 'COUNTERBORE', 'COUNTERSINK', 'TAPER_PIN', 'HOLES',
                          'HOLES_EXTRA', 'HOLES_REAR', 'RECESS_EXTRA', 'RECESS_REAR', 'RAISED_FACE',
                          'TAPER_EXTRA', 'TAPER_REAR')):
        geometry += (cad_section.circle_linetype(entity), round(entity.doc.header['$LTSCALE'], 6))
    return kind, layer, geometry


def verify_readback(source: ezdxf.document.Drawing, restored: ezdxf.document.Drawing) -> None:
    if restored.units != source.units or not len(restored.modelspace()) or restored.audit().errors:
        raise ValueError('Invalid DWG readback or drawing units changed')
    before = Counter(geometry_signature(entity) for entity in source.modelspace())
    after = Counter(geometry_signature(entity) for entity in restored.modelspace())
    if before != after:
        kinds = sorted({entry[0] for entry in (before - after) | (after - before)})
        raise ValueError(f'DWG conversion changed geometry, layer or placement: {", ".join(kinds)}')


def read_dwg(reader: str, dwg: Path, readback: Path) -> ezdxf.document.Drawing:
    run(reader, '-O', 'DXF', '-o', str(readback), str(dwg))
    # LibreDWG's Windows text-mode exporter can double the carriage returns.
    contents = readback.read_bytes()
    if b'\r\r\n' in contents:
        readback.write_bytes(contents.replace(b'\r\r\n', b'\r\n'))
    return read_drawing(readback)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('folder', type=Path)
    parser.add_argument('stage', choices=('build', 'convert', 'render', 'render-existing'))
    parser.add_argument('--name', required=True)
    parser.add_argument('--converter')
    parser.add_argument('--reader')
    args = parser.parse_args()
    folder = args.folder
    dxf = folder / 'source' / 'drawing.dxf'
    dwg = folder / f'{args.name}.dwg'
    readback = folder / 'readback.dxf'
    if args.stage == 'build':
        sheet_bounds(build_dxf(folder, dxf, chinese_font_path()), folder)
        return
    if args.stage in ('render', 'render-existing'):
        if args.stage == 'render-existing' and not args.reader:
            parser.error('render-existing requires --reader')
        with TemporaryDirectory(dir=folder) as temp:
            if args.stage == 'render-existing':
                drawing = read_dwg(args.reader, dwg, Path(temp) / 'readback.dxf')
                if not len(drawing.modelspace()) or drawing.audit().errors:
                    raise ValueError('Invalid DWG readback')
            else:
                drawing = read_drawing(readback)
            pdf = Path(temp) / 'drawing.pdf'
            render_pdf(drawing, pdf, (chinese_font_path(), cad_symbol_font_path()), sheet_bounds(drawing, folder))
            pdf.replace(folder / f'{args.name}.pdf')
        return

    diff_path = folder / 'readback-diff.json'
    diff_path.unlink(missing_ok=True)
    items = prepare_readback(folder)
    if not args.converter or not args.reader:
        raise ValueError('Configure dxf2dwg and dwgread for drawing without AutoCAD')
    console = autocad_2019_console()
    if console:
        convert_native(console, dxf, dwg)
    else:
        run(args.converter, '--as', 'r2000', '-o', str(dwg), str(converter_input(dxf)))
    source = restored = None
    try:
        restored = read_dwg(args.reader, dwg, readback)
        source = read_drawing(dxf)
        verify_readback(source, restored)
        check_features(read_request(folder), restored)
        sheet_bounds(restored, folder)
        write_readback(dwg, restored, items)
    except Exception:
        write_failure_diff(diff_path, source, restored)
        raise


if __name__ == '__main__':
    main()
