"""Overprints in ruled, multi-row vector PDF dimension tables."""

import unittest
from io import BytesIO

from pypdf import PdfWriter

from cad_pdf_dimension_candidates import dimension_candidates
from test_cad_pdf_dimension_candidates import (
    _embed_test_font,
    _grid,
    _page,
    _shaft,
    _text,
)
from test_cad_source_pdf_parts import read


def _rows():
    commands = _grid(['DN', 'D', 'L', 'Z-Ød'], ['80', '200', '310', '8-Ø18'])
    for x, value in [(20, '100'), (70, '220'), (120, '310'), (170, '8-Ø18')]:
        commands.extend([f'{x} 20 50 20 re S', _text(x + 10, 26, value)])
    return commands


def _report(page):
    data = BytesIO()
    writer = PdfWriter()
    writer.add_page(page)
    writer.write(data)
    return read(data.getvalue(), 1)


class PdfTableOverlays(unittest.TestCase):
    def test_equivalent_copies_keep_one_printed_value_per_cell_in_both_rows(self):
        page = _page(_text(80, 46, 'D 200'), *_rows(), _text(80, 46, '200.00', 8),
                     _text(130, 26, '310', 9), _text(180, 46, '8 x ∅18'), rotation=90)
        report = _report(page)
        self.assertFalse(report['incomplete'])
        self.assertEqual(report['items'], _report(_page(*_rows(), rotation=90))['items'])
        self.assertEqual(len(dimension_candidates(page)), 8)

    def test_later_alias_does_not_replace_the_original_printed_bounds(self):
        baseline = _page(*_rows(), rotation=90)
        page = _page(*_rows(), _text(80, 46, 'D 200'), _text(130, 26, '310.00'),
                     _text(180, 46, '8 x Ø18'), rotation=90)
        for drawing in (baseline, page):
            _embed_test_font(drawing, 'DNLZ-Ød0123456789 .x')
        expected = _report(baseline)['items']
        self.assertTrue(all('bounds' in row for row in expected))
        self.assertEqual(_report(page)['items'], expected)

    def test_shaft_cannot_reclaim_conflicts_or_hide_other_cells(self):
        page = _page(*_rows(), _text(80, 46, '240'), _text(180, 26, '6-Ø18'), _shaft(44),
                     _shaft(140), _text(80, 142, '240'))
        _embed_test_font(page, 'DNLZ-Ød0123456789')
        report = _report(page)
        self.assertTrue(report['incomplete'])
        self.assertCountEqual([row['text'] for row in report['items']],
                              ['240', 'D 220', 'L 310', 'L 310', 'Z-d 8-Ø18'])
        self.assertTrue(all('bounds' in row for row in report['items']))
        rows = [row for row in report['items'] if row['text'] == 'L 310']
        self.assertEqual({row['y'] for row in rows}, {1 - 26 / 200, 1 - 6 / 200})
        free, = [row for row in report['items'] if row['text'] == '240']
        self.assertAlmostEqual(free['y'], 1 - 122 / 200)

    def test_distinct_anchors_fields_and_units_are_not_copies(self):
        for x, text in [(80.75, '200'), (95, '200'), (105, '240'), (80, 'D1 200'),
                        (80, '200 mm'), (80, '200°')]:
            with self.subTest(x=x, text=text):
                report = _report(_page(*_rows(), _text(x, 46, text)))
                self.assertTrue(report['incomplete'])
                self.assertCountEqual([item['text'] for item in report['items']],
                                      ['D 220', 'L 310', 'L 310', 'Z-d 8-Ø18', 'Z-d 8-Ø18'])

    def test_only_identical_limits_agree_and_lower_conflict_keeps_upper_value(self):
        commands = _rows()
        commands[7] = _text(80, 46, '200±0.020', 5)
        for value in ('200±0.020', '200±0.2', '200'):
            with self.subTest(value=value):
                report = _report(_page(*commands, _text(80, 46, value, 4)))
                same = value == '200±0.020'
                self.assertEqual(report['incomplete'], not same)
                self.assertEqual([row['text'] for row in report['items'] if row['text'].startswith('D ')],
                                 ['D 200±0.020', 'D 220'] if same else ['D 220'])
        report = _report(_page(*commands, _text(80, 26, '225')))
        self.assertTrue(report['incomplete'])
        self.assertIn('D 200±0.020', [row['text'] for row in report['items']])
        self.assertEqual(len(report['items']), 5)

    def test_explicit_reposition_in_one_text_object_differs_from_continuous_digits(self):
        for move, first, second, conflict in [('1 0 0 1 80 46 Tm', '200', '200', False),
                                              ('0 0 Td', '200', '210', True), ('', '2', '00', False)]:
            for show in ('<{}> Tj', '[<{}>] TJ'):
                with self.subTest(move=move, show=show):
                    commands = _rows()
                    extra = show.format(second.encode('utf-16-be').hex())
                    commands[7] = _text(80, 46, first).removesuffix(' ET') + f' {move} {extra} ET'
                    report = _report(_page(*commands))
                    self.assertEqual(report['incomplete'], conflict)
                    self.assertEqual([row['text'] for row in report['items'] if row['text'].startswith('D ')],
                                     ['D 220'] if conflict else ['D 200', 'D 220'])

    def test_valid_rotated_table_does_not_clear_a_conflict(self):
        grid = _grid(['DN', 'D', 'L'], ['80', '250', '410'])
        page = _page(*_rows(), _text(80, 46, '250'), 'q 0 1 -1 0 310 10 cm', *grid, 'Q')
        report = _report(page)
        self.assertTrue(report['incomplete'])
        self.assertCountEqual([row['text'] for row in report['items']],
                              ['D 220', 'L 310', 'L 310', 'Z-d 8-Ø18', 'Z-d 8-Ø18', 'D 250', 'L 410'])
