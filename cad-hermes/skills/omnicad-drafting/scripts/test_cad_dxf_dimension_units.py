"""Printed one-sided limits and tolerance units through the DWG/DXF reader."""

from hashlib import sha256
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import ezdxf

from cad_dxf_dimension_candidates import dimension_candidates
from cad_source_balloons import read_page
from deliver_drawing import converter_input, run
from test_cad_dxf_dimension_candidates import label, table
from test_cad_section import tool


READINGS = [
    'Ø40.00 mm +18.0 µm/-2 µm', 'Ø40 mm 下偏差 −5 μm', '90° +0.2° / -0.10°',
    '≥22.50°', '≤18.000 mm', '12.00 µm ±0.10', '12.00 um ±0.10', '40,00±0,10 mm',
    '40.00±0.10 mm', '90,00° +0,2° / -0,10°', 'Ø40,00 mm +18,0 µm/-2 µm',
    'Ø40 mm 上偏差 -0.005', '8×Ø18 上偏差 +0.020 下偏差 0 mm', 'D2≥132.00 mm',
    '≤Ø18.0 mm', 'Ø40 mm 下偏差：−8 μm，上偏差：+2 um', 'Ø40 mm +18 um/+2 um',
    '12 um +2/-1', '≥0.000 µm',
]


class DimensionUnitsTest(unittest.TestCase):
    def setUp(self):
        self.doc = ezdxf.new('R2010', setup=True, units=4)
        self.model = self.doc.modelspace()

    def sheet(self, folder):
        self.model.add_lwpolyline([(0, 0), (205, 0), (205, 150), (0, 150)], close=True)
        for index, text in enumerate(READINGS):
            x, y = 50 + 100 * (index // 10), 140 - 14 * (index % 10)
            if index % 2:
                label(self.model, text, x, y)
            else:
                self.model.add_text(text, height=2).set_placement((x - 15, y))
        path = Path(folder) / 'limits.dxf'
        self.doc.saveas(path)
        return path

    def assert_page(self, path, extra=()):
        page = read_page(path, sha256(path.read_bytes()).hexdigest(), 1)
        self.assertFalse(page['incomplete'])
        self.assertCountEqual([item['text'] for item in page['items']], [*READINGS, *extra])
        return page

    def test_dxf_text_and_mtext_keep_exact_source_readings(self):
        with TemporaryDirectory() as folder:
            self.assert_page(self.sheet(folder))
        self.assertEqual(dimension_candidates(self.doc)['candidates'], [])

    @unittest.skipUnless(tool('dxf2dwg') and tool('dwgread'), 'Requires LibreDWG')
    def test_dwg_round_trip_preserves_limits_and_detects_literal_millimetre_conflict(self):
        override = '40 mm 下偏差 −5 μm'
        self.model.add_linear_dim((50, 156), (50, 151), (70, 151), text=override, dimstyle='Standard').render()
        with TemporaryDirectory() as folder, patch.dict(os.environ, HALV_CAD_DWGREAD=tool('dwgread')):
            dxf = self.sheet(folder)
            dwg = dxf.with_suffix('.dwg')
            run(tool('dxf2dwg'), '--as', 'r2000', '-o', str(dwg), str(converter_input(dxf)))
            page = self.assert_page(dwg, [override])
        self.assertEqual([(r['expected'], r['shown']) for r in page.get('overrides', [])], [(20, 40)])

    def candidates(self):
        report = dimension_candidates(self.doc, sheet=(0, 0, 220, 180), include_tolerances=True)
        self.assertFalse(report['incomplete'])
        return report['candidates']

    def test_native_boundary_and_micron_nominal_are_not_millimetre_overrides(self):
        texts = ['≤25.000 mm', '≥18 mm', '20000 µm ±10', '20 mm 下偏差 −5 μm',
                 '40 mm 下偏差 −5 μm', 'D2≥132.00 mm', '90° 上偏差 +0.2°', 'R≤.50 mm']
        for index, text in enumerate(texts):
            y = 20 + index * 18
            self.model.add_linear_dim((50, y), (50, y - 5), (70, y - 5), text=text, dimstyle='Standard').render()
        rows = self.candidates()
        self.assertEqual([row['text'] for row in rows], texts)
        self.assertTrue(all(row['hasTolerance'] and row['definitionMeasurement'] == 20 for row in rows))
        self.assertEqual([row['value'] for row in rows], [25, 18, 20000, 20, 40, 132, 90, .5])
        self.assertEqual(rows[5]['field'], 'D2')
        self.assertEqual([(r['text'], r['overrideConflict']) for r in rows if 'overrideConflict' in r],
                         [('40 mm 下偏差 −5 μm', {'expected': 20, 'shown': 40})])

    def test_table_keeps_field_and_count_with_explicit_limits(self):
        cells = table(self.model)
        self.doc.entitydb[cells['L']].text = '≤280,00 mm'
        self.doc.entitydb[cells['D2']].text = '132 下偏差 +0.10 mm'
        self.doc.entitydb[cells['Z-d']].text = '8-∅18,00 mm 上偏差 +20 µm 下偏差 0 um'
        rows = self.candidates()
        self.assertEqual({r['field']: r['handle'] for r in rows if r['source'] == 'table'}, cells)
        self.assertEqual([(r['field'], r['value'], r.get('count')) for r in rows if r.get('hasTolerance')],
                         [('L', 280, None), ('D2', 132, None), ('Z-d', 18, 8)])

    def test_field_separator_and_deviation_separator_are_not_numeric_punctuation(self):
        texts = ['D2：≥132,00 mm', 'L≤280 mm', 'Ø40 mm 上偏差 +0,020,下偏差 0,00',
                 '90° 下偏差 −0.10°,上偏差 +0.2°']
        for index, text in enumerate(texts):
            label(self.model, text, 80, 20 + 10 * index)
        rows = self.candidates()
        self.assertEqual([r['text'] for r in rows], texts)
        self.assertEqual([(r.get('field'), r['value']) for r in rows],
                         [('D2', 132), ('L', 280), (None, 40), (None, 90)])

    def test_only_explicit_complete_ordered_limits_are_candidates(self):
        texts = [
            '<18 mm', '>18 mm', '≤18±0.1 mm', '≥20 +0.2/-0.1', '≤150°C', '≤8×Ø18', 'Ø≤0 mm',
            'R≤-1 mm', 'R≤3°', 'D2≥132°', '备注 ≤18.000 mm', '1:2 上偏差 +0.1 mm',
            'Ø40 mm -5 μm', 'Ø40 下偏差 0.1 mm', 'Ø40 下偏差 -0.2 /', 'Ø40 上偏差 +0.1 上偏差 +0.2',
            'Ø40 下偏差 +0.2 上偏差 +0.1', 'Ø40 mm 上偏差 -0.005 下偏差 0', 'Ø40 +18μm/-2μm',
            'Ø40 下偏差 −5 μm', '20 mm±0.1 μm', '20 mm +2 μm/-1', '20 mm +2/-1 μm',
            '20 mm 下偏差 −5 μm 上偏差 +0.2 mm', '90° 下偏差 −5 um', '12 um ±0.1 mm',
            '≤12,345 mm', 'Ø40 mm 上偏差 +1,234 μm', '40,00±0.10 mm', '90° +0,2°/-0.10°',
            '≤,5 mm', 'Ø4.0 mm 下偏差 -,1',
        ]
        for index, text in enumerate(texts):
            label(self.model, text, 80, 5 + 5 * index)
        self.assertEqual([r['text'] for r in self.candidates()], [])


if __name__ == '__main__':
    unittest.main()
