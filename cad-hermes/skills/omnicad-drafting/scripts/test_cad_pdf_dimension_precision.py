"""Keep source PDF readings tied to their own dimension line or table cell."""

import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

from pypdf import PdfWriter

from cad_pdf_dimension_candidates import dimension_candidates
from test_cad_pdf_dimension_candidates import (
    _embed_test_font,
    _grid,
    _page,
    _shaft,
    _text,
)
from test_cad_source_balloons import read


def _items(page):
    with TemporaryDirectory() as folder:
        path = Path(folder) / 'drawing.pdf'
        writer = PdfWriter()
        writer.add_page(page)
        writer.write(str(path))
        return read(path)['items']


class TableBoundaryTests(unittest.TestCase):
    def test_title_block_stops_all_dimension_columns(self):
        grid = _grid(['DN', 'D', 'L'], ['80', '200', '310'])
        row = '20 20 50 20 re S 70 20 50 20 re S 120 20 50 20 re S'
        for marker in ('图号', '日 期', '数量', 'DWG NO.'):
            with self.subTest(marker=marker):
                page = _page(*grid, row, _text(30, 26, marker), _text(80, 26, '304'), _text(130, 26, '2027'))
                self.assertEqual([item['text'] for item in _items(page)], ['D 200', 'L 310'])

    def test_blank_bom_column_is_not_a_break_in_the_grid(self):
        grid = _grid(['序号', '', 'DN', 'D', 'L'], ['2', '304', '8', '3', '10'])
        self.assertEqual(dimension_candidates(_page(*grid, _shaft(44))), [])
        split = _grid(['DN', '', 'D', 'L'], ['80', '304', '200', '310'])
        self.assertEqual(dimension_candidates(_page(*split)), [])

    def test_independent_table_at_same_height_keeps_dimensions(self):
        grid = _grid(['序号', '', 'DN', 'D', 'L'], ['2', '', '80', '200', '310'])
        page = _page(*grid[:4], *grid[8:])
        self.assertEqual([item['text'] for item in _items(page)], ['D 200', 'L 310'])

    def test_crossing_shaft_cannot_turn_bom_or_title_cells_into_dimensions(self):
        for headers, values in [(['序号', '材料', '数量'], ['2', '304', '8']),
                                (['图号', '日期', '比例'], ['42', '2027', '1'])]:
            with self.subTest(headers=headers):
                page = _page(*_grid(headers, values), _shaft(44), _shaft(150), _text(55, 152, '304'))
                item, = _items(page)
                self.assertEqual(item['text'], '304')
                self.assertAlmostEqual(item['y'], 1 - 132 / 200)

    def test_bottom_bom_heading_and_title_values_on_the_same_row(self):
        bom = _grid(['2', '304', '8'], ['序号', '材料', '数量'])
        title = _grid(['图号', '42', '2027'], ['', '', ''])
        for grid in (bom, title):
            self.assertEqual(dimension_candidates(_page(*grid, _shaft(64))), [])


class DimensionTextTests(unittest.TestCase):
    def test_adjacent_equal_values_need_separate_dimension_lines(self):
        second = ('135 120 m 225 120 l S 135 119 m 130 120 l 135 121 l h f '
                  '225 119 m 230 120 l 225 121 l h f')
        page = _page(_shaft(120), second, _text(134, 122, '24'), _text(120, 122, '24'),
                     _text(120, 122, '24'), rotation=90)
        _embed_test_font(page, '24')
        left, right = _items(page)
        self.assertEqual([left['text'], right['text']], ['24', '24'])
        self.assertAlmostEqual(left['y'], 110 / 280)
        self.assertAlmostEqual(right['y'], 124 / 280)
        self.assertLess(left['bounds']['bottom'], right['bounds']['top'])
        same = _page(_shaft(120), _text(60, 122, '24'), _text(74, 122, '24'))
        self.assertEqual(dimension_candidates(same), [])
        extension = _page(_shaft(120), '130 120 m 160 120 l S', _text(120, 122, '24'), _text(134, 122, '24'))
        self.assertEqual(dimension_candidates(extension), [])
        mixed = _page(_shaft(120), second, _text(118, 122, '200'), _text(135, 122, '∅200'))
        self.assertEqual([item['text'] for item in _items(mixed)], ['200', '∅200'])

    def test_smaller_inline_limits_keep_glyph_bounds_and_original_precision(self):
        for parts in [('±0.020',), ('±', '0.020', 'mm'), ('+0.018', '/+0.002')]:
            with self.subTest(parts=parts):
                commands = [_text(50, 122, 'Ø40')]
                x = 65
                for part in parts:
                    commands.append(_text(x, 122, part, 6))
                    x += 3 * len(part)
                page = _page(_shaft(120), *reversed(commands), rotation=90)
                value = 'Ø40' + ''.join(parts)
                _embed_test_font(page, value)
                item, = _items(page)
                self.assertEqual(item['text'], value)
                self.assertAlmostEqual(item['bounds']['top'], 41 / 280)
                self.assertAlmostEqual(item['bounds']['bottom'], (x - .6 - 10) / 280)

    def test_explicit_micron_offsets_retain_units_in_label_and_table(self):
        value = 'Ø40 mm +18 μm/+2 µm'
        grid = _grid(['DN', 'D', 'L'], ['80', value, '310'], size=4)
        page = _page(*grid, _shaft(120), _text(45, 122, value, 7))
        self.assertEqual([item['text'] for item in _items(page)], [value, 'D ' + value, 'L 310'])

    def test_stacked_deviations_use_vertical_order_and_both_ink_boxes(self):
        for lower, base in [(122, [_text(50, 124, 'Ø40')]), (123, [_text(50, 124, 'Ø'), _text(55, 124, '40')])]:
            with self.subTest(lower=lower):
                page = _page(_shaft(120), _text(66, lower, '+0.002', 6), *base,
                             _text(66, lower + 6, '+0.018', 6), rotation=90)
                _embed_test_font(page, 'Ø40+0.018+0.002')
                item, = _items(page)
                self.assertEqual(item['text'], 'Ø40 +0.018/+0.002')
                self.assertAlmostEqual(item['x'], 104 / 200)
                self.assertAlmostEqual(item['y'], 40 / 280)
                self.assertAlmostEqual(item['bounds']['left'], (lower - 20) / 200)
                self.assertAlmostEqual(item['bounds']['right'], (lower + 6 + 4.2 - 20) / 200)
                self.assertAlmostEqual(item['bounds']['bottom'], (66 + 18 - .6 - 10) / 280)

    def test_no_inferred_pair_from_offset_reversed_or_ambiguous_stacks(self):
        upper = _text(66, 128, '+0.018', 6)
        lower = _text(66, 122, '+0.002', 6)
        for commands, expected in [
            ([_text(76, 128, '+0.018', 6), lower], ['Ø40']),
            ([_text(66, 128, '+0.002', 6), _text(66, 122, '+0.018', 6)], ['Ø40']),
            ([upper, lower, _text(66, 122, '-0.002', 6)], ['Ø40']),
            ([upper, lower, _text(55, 124, '40')], ['Ø40', '40']),
            ([upper, lower, _text(84, 122, '/-0.002', 6)], ['Ø40']),
            ([upper, lower, '65.5 120 m 65.5 140 l S'], ['Ø40']),
        ]:
            with self.subTest(commands=commands):
                page = _page(_shaft(120), _text(50, 124, 'Ø40'), *commands)
                self.assertEqual([item['text'] for item in dimension_candidates(page)], expected)

    def test_stack_stays_in_the_original_table_column(self):
        grid = _grid(['DN', 'D', 'L'], ['80', '200', '310'])
        page = _page(*grid, _text(96, 50, '+0.2', 6), _text(96, 44, '-0.1', 6))
        self.assertEqual([item['text'] for item in _items(page)], ['D 200 +0.2/-0.1', 'L 310'])
        # A rule splits the pair, leaving multiple readings in the D cell.
        page = _page(*grid, '70 49 m 120 49 l S', _text(96, 50, '+0.2', 6), _text(96, 44, '-0.1', 6))
        self.assertEqual([item['text'] for item in _items(page)], ['L 310'])
        grid = _grid(['DN', 'D', 'L'], ['80', '12345678', ''])
        page = _page(*grid, _text(121, 50, '+0.2', 6), _text(121, 44, '-0.1', 6))
        self.assertEqual(_items(page), [])

    def test_incomplete_or_conflicting_deviations_are_not_readings(self):
        for value in ('40-0.02', '40 - 0.02', 'R6±0.5°', 'SR10±0.1°', 'Ø40 mm +18 μm/+2 mm',
                      'Ø40 mm +2 μm/+18 μm', '90°±2 μm'):
            with self.subTest(value=value):
                self.assertEqual(dimension_candidates(_page(_shaft(120), _text(45, 122, value))), [])
        page = _page(_shaft(120), _text(50, 122, 'Ø40'), _text(65, 122, '+0.018', 6))
        self.assertEqual(dimension_candidates(page), [])
