"""Check flange hole callout clearance in editable dimensions and the exported PDF."""

import json
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import unittest

import ezdxf
from pypdf import PdfReader

from cad_pdf_outline_text import outline_text
from cad_readback import dimension_readings
from cad_section import configure_flange_dimension, dimension_label
from deliver_drawing import (build_dxf, cad_symbol_font_path, chinese_font_path, converter_input,
                             read_dwg, render_pdf, run, sheet_bounds, verify_readback)
from test_cad_flange_group_angles import MANIFEST, ROOT
from test_cad_flange_revision import pdf_circles
from test_cad_section import tool


def hole_dimension(diameter: float, scale: float, side: int, *, extra=False, legacy=False):
    doc = ezdxf.new('R2000', units=4)
    x = 75 * scale
    start = [x - diameter / 2, 0]
    end = [x + diameter / 2, 0]
    base = [x, side * 17 * scale]
    prefix = 'g2-' if extra else ''
    item = dict(type='linear_dimension', id=prefix + 'hole-dimension',
                start=start, end=end, base=base, angle=0, layer='DIMENSIONS', expected=diameter)
    dim = doc.modelspace().add_linear_dim(base=base, p1=start, p2=end, dxfattribs={'layer': 'DIMENSIONS'})
    if legacy:
        # Earlier deliveries let the renderer position the label between extension lines.
        dim.update(dict(dimtxt=4, dimasz=3, dimexo=1, dimexe=2, dimgap=1, dimtad=1,
                        dimdsep=46, dimdec=6, dimzin=8, dimpost='4×Ø<>'))
    else:
        configure_flange_dimension(dim, {'holeCount': 4, 'additionalGroups': [{'id': 'g2', 'holeCount': 12}]},
                                   item, scale)
    dim.render()
    dim.dimension.dxf.actual_measurement = dim.dimension.get_measurement()
    return doc, item, dim.dimension


class HoleClearanceTests(unittest.TestCase):
    def test_short_labels_clear_both_extensions_without_adding_a_leader(self):
        for scale, side, size, extra, label in (
            (1, -1, 18, False, '4×Ø18'), (0.5, 1, 9, False, '4×Ø9'),
            (2, -1, 36.125, True, '12×Ø36.125'),
        ):
            with self.subTest(label=label):
                _, item, dim = hole_dimension(size, scale, side, extra=extra)
                self.assertEqual(dimension_label(dim)[2], (label,))
                self.assertAlmostEqual(dim.get_measurement(), size)
                self.assertAlmostEqual(dim.dxf.defpoint.y, item['base'][1])
                self.assertAlmostEqual(dim.dxf.text_midpoint.x, item['base'][0])
                self.assertNotEqual(dim.override().get('dimtmove'), 1)
                lines = dim.get_geometry_block().query('LINE')
                extensions = [line for line in lines if line.dxf.start.x == line.dxf.end.x]
                self.assertEqual(len(extensions), 2)
                outside = max(side * p.y for line in extensions for p in (line.dxf.start, line.dxf.end))
                self.assertGreater(side * dim.dxf.text_midpoint.y - dim.override()['dimtxt'] / 2, outside)

    def test_wide_hole_keeps_default_placement(self):
        _, _, dim = hole_dimension(32, 1, -1)
        self.assertEqual(dimension_label(dim)[2], ('4×Ø32',))
        self.assertEqual(dim.dxf.text_midpoint.xy, (75, -14))

    def test_legacy_and_new_anchors_are_both_readable(self):
        for legacy, y in [(True, -12), (False, -22)]:
            with self.subTest(legacy=legacy):
                doc, item, dim = hole_dimension(18, 1, -1, legacy=legacy)
                row, = dimension_readings([item], doc)
                self.assertEqual(row['anchor'], [75, y])
                self.assertEqual(row['value'], 18)
                self.assertEqual(dimension_label(dim)[:3], ('<>', '4×Ø<>', ('4×Ø18',)))

    @unittest.skipUnless(os.name == 'nt' and tool('dxf2dwg') and tool('dwgread'), 'Requires Windows CAD fonts and LibreDWG')
    def test_f01_reopened_dwg_and_pdf(self):
        recipe = dict(units='mm', outerDiameter=200, boreDiameter=100, holeCount=4, holeDiameter=18,
                      pitchDiameter=150, thickness=24, startAngleDegrees=0, direction='counterclockwise')
        raw = subprocess.check_output(['node', '--import', 'tsx', '--input-type=module', '-e', MANIFEST],
                                      cwd=ROOT, input=json.dumps(recipe).encode(), timeout=30)
        with TemporaryDirectory() as temp:
            folder = Path(temp)
            (folder / 'input.json').write_bytes(raw)
            dxf, dwg, pdf = (folder / ('f01.' + ext) for ext in ('dxf', 'dwg', 'pdf'))
            fonts = (chinese_font_path(), cad_symbol_font_path())
            source = build_dxf(folder, dxf, fonts[0])
            run(tool('dxf2dwg'), '--as', 'r2000', '-o', str(dwg), str(converter_input(dxf)))
            reopened = read_dwg(tool('dwgread'), dwg, folder / 'readback.dxf')
            verify_readback(source, reopened)
            dims = reopened.modelspace().query('DIMENSION')
            self.assertCountEqual([dimension_label(d)[2][0] for d in dims],
                                  ['Ø200', 'Ø100', 'PCD Ø150', '4×Ø18', '24'])
            hole, = [d for d in dims if dimension_label(d)[2] == ('4×Ø18',)]
            self.assertEqual(hole.dxf.text, '<>')
            self.assertEqual(hole.get_measurement(), 18)
            self.assertEqual(hole.dxf.actual_measurement, 18)
            render_pdf(reopened, pdf, fonts, sheet_bounds(reopened, folder))
            page, = PdfReader(pdf).pages
            box, = [row['box'] for row in outline_text(page) if row['text'] == '4×Ø18']
            left, bottom, right, top = box
            self.assertTrue(0 < left < right < page.cropbox.width and 0 < bottom < top < page.cropbox.height)
            origin, radius = max(pdf_circles(pdf), key=lambda circle: circle[1])
            scale = radius / 100
            self.assertAlmostEqual((left + right) / 2, origin.x + 75 * scale, delta=scale)
            # Compare the visible glyph bounds with the two actual vertical strokes on paper.
            ops = page.get_contents().operations
            extensions = []
            for (start, move), (end, line), (_, paint) in zip(ops, ops[1:], ops[2:]):
                if (move, line, paint) != (b'm', b'l', b'S'):
                    continue
                x, y = map(float, start)
                end_x, end_y = map(float, end)
                if x == end_x and min(y, end_y) < origin.y - 241 * scale < max(y, end_y):
                    extensions.append(((x - origin.x) / scale, min(y, end_y)))
            for expected_x in (66, 84):
                tip, = [tip for x, tip in extensions if abs(x - expected_x) < 1e-4]
                self.assertLess(top, tip)


if __name__ == '__main__':
    unittest.main()
