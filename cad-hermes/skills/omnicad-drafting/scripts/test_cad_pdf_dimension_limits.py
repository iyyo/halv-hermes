"""U08 vector PDF limits through the source balloon reader."""

import unittest

from cad_pdf_dimension_candidates import dimension_candidates
from test_cad_pdf_dimension_candidates import (
    _embed_test_font,
    _grid,
    _page,
    _shaft,
    _text,
)
from test_cad_pdf_dimension_overlays import _report


class PdfLimitTests(unittest.TestCase):
    def test_u08_sheet_preserves_all_eleven_labels_and_origins(self):
        values = [
            'Ø40.00 mm +18.0 µm/-2 µm', 'Ø40 mm 下偏差 −5 μm', '90° +0.2° / -0.10°',
            '≥22.50°', '≤18.000 mm', '12.00 µm ±0.10', '12.00 um ±0.10', '40,00±0,10 mm',
            '40.00±0.10 mm', '90,00° +0,2° / -0,10°', 'Ø40,00 mm +18,0 µm/-2 µm',
        ]
        commands = []
        for index, value in enumerate(values):
            y = 200 - 15 * index
            commands.extend([_shaft(y), _text(45, y + 2, value, 6)])
        result = _report(_page(*commands))
        self.assertFalse(result['incomplete'])
        self.assertEqual([item['text'] for item in result['items']], values)
        for index, item in enumerate(result['items']):
            self.assertAlmostEqual(item['x'], 35 / 280)
            self.assertAlmostEqual(item['y'], 1 - (182 - 15 * index) / 200)

    def test_table_uses_the_dimension_column_and_checks_overprints(self):
        grid = _grid(['DN', 'D', 'L', 'b'], ['80', 'Ø40 mm 下偏差 −5 μm', '≤18.000 mm', '12.00 um ±0.10'], size=4)
        result = _report(_page(*grid))
        self.assertEqual([row['text'] for row in result['items']],
                         ['D Ø40 mm 下偏差 −5 μm', 'L ≤18.000 mm', 'b 12.00 um ±0.10'])
        conflict = _report(_page(*grid, _text(80, 46, 'Ø40 mm 上偏差 −5 μm', 4), _shaft(44)))
        self.assertTrue(conflict['incomplete'])
        self.assertEqual(conflict['items'], result['items'][1:])

    def test_one_side_must_be_explicit_and_label_order_controls_a_pair(self):
        for value in ('Ø40 mm 上偏差 -0.005', 'Ø40 mm 下偏差：−8 μm，上偏差：+2 um',
                      '280.0 上偏差 0.00 / 下偏差 −0.15', 'Ø40 下偏差 +0.10 mm', '90° 上偏差 +0.2°'):
            with self.subTest(value=value):
                item, = _report(_page(_shaft(100), _text(45, 102, value, 6)))['items']
                self.assertEqual(item['text'], value)

    def test_newline_pair_is_one_flat_reading_with_the_printed_signs(self):
        for separator in ('\n', '\r\n', '\r'):
            with self.subTest(separator=repr(separator)):
                page = _page(_shaft(120), _text(45, 122, f'20 +0.2{separator}-0.05'),
                             _shaft(150), _text(45, 152, f'Ø40 mm +18 um{separator}−2 µm', 6),
                             _shaft(90), _text(45, 92, f'Ø40{separator}+0.20{separator}−0.01', 6))
                self.assertEqual([row['text'] for row in _report(page)['items']],
                                 ['Ø40 mm +18 um/−2 µm', '20 +0.2/-0.05', 'Ø40 +0.20/−0.01'])

    def test_geometric_stack_retains_both_offsets_and_their_ink(self):
        page = _page(_shaft(120), _text(45, 124, 'Ø40 mm'), _text(76, 122, '−2 μm', 6),
                     _text(76, 128, '+18 um', 6), rotation=90)
        _embed_test_font(page, 'Ø40 mm−2 μm+18 um')
        item, = _report(page)['items']
        self.assertEqual(item['text'], 'Ø40 mm +18 um/−2 μm')
        self.assertAlmostEqual(item['bounds']['left'], (122 - 20) / 200)
        self.assertAlmostEqual(item['bounds']['right'], (128 + 4.2 - 20) / 200)

    def test_no_unruled_notes_bom_or_title_numbers(self):
        values = ['≥22.50°', '≤18.000 mm', 'Ø40 mm 下偏差 −5 μm', '12.00 um ±0.10']
        for value in values:
            with self.subTest(value=value):
                page = _page(_shaft(120, right_tip=120), _text(45, 122, value, 6), _text(45, 152, value, 6))
                self.assertEqual(dimension_candidates(page), [])
        for fields in (['序号', '材料', '名称及规格', '数量'], ['图号', '日期', '比例', '编号']):
            with self.subTest(fields=fields):
                self.assertEqual(dimension_candidates(_page(*_grid(fields, values, 4), _shaft(44))), [])

    def test_crossing_shaft_cannot_override_a_conflicting_column(self):
        for value in ('≥22.50°', '90° 下偏差 −0.10°', 'R≤3 mm'):
            with self.subTest(value=value):
                grid = _grid(['DN', 'D', 'L'], ['80', value, '310'], 6)
                report = _report(_page(*grid, _shaft(44)))
                self.assertEqual([row['text'] for row in report['items']], ['L 310'])

    def test_different_limits_at_one_shaft_origin_do_not_affect_another_shaft(self):
        page = _page(_shaft(120), _text(45, 122, '≤18.000 mm'), _text(45, 122, '≤19 mm'),
                     _shaft(150), _text(45, 152, '≤18.000 mm'), _text(45, 152, '≤18.000 mm', 9))
        report = _report(page)
        self.assertTrue(report['incomplete'])
        item, = report['items']
        self.assertEqual(item['text'], '≤18.000 mm')
        self.assertAlmostEqual(item['y'], 1 - 132 / 200)

    def test_no_partial_mixed_or_reversed_limits_even_on_a_shaft(self):
        for value in ('<20 mm', '>20 mm', '≤18±0.1', '≥20 +0.2/-0.1', '≤150°C', '≤8×Ø18', 'Ø≤0 mm',
                      'R≤3°', '下偏差 −5 μm', 'Ø40 mm −5 μm', 'Ø40 下偏差 5 μm', 'Ø40 下偏差 −5 μm',
                      'Ø40 上偏差 +0.1 上偏差 +0.2', 'Ø40 下偏差 +0.2 上偏差 +0.1', 'Ø40 下偏差 +0.1 /',
                      'Ø40 mm 下偏差 −5 μm 上偏差 +0.2 mm', '90° 下偏差 −5 um', '12 um ±0.1 mm',
                      '20 +0.2 -0.1', '20 -0.2\n+0.1', '20 +0.2\n0.1', '20\n-0.1', '20\n50',
                      '20 +0.2\n-0.1\n30', '备注 ≤18.000 mm', 'Ra 12.00 um ±0.10'):
            with self.subTest(value=value):
                self.assertEqual(dimension_candidates(_page(_shaft(120), _text(45, 122, value, 6))), [])
