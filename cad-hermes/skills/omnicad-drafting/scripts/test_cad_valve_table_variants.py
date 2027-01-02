"""Check the printed table and balloon locations on the Q944F companion PDFs."""

from hashlib import sha256
from pathlib import Path
import unittest

from pypdf import PdfReader

from cad_pdf_evidence import pdf_evidence
from cad_source_balloons import read_page
from cad_valve_table import ValveTableScan, page_text_tokens, valve_dimension_table


FOLDER = Path.home() / 'Desktop/1202halv/Q944F-40C_DN80_CAD'
ORIGINAL = FOLDER / 'Q944F-40C_DN80.pdf'
DRAWINGS = tuple(FOLDER / f'Q944F-40C_DN80_{suffix}.dwg' for suffix in ('clean', 'full', '尺寸校准'))
TITLE = '主要外形尺寸、连接尺寸（mm）'
WIDTH, HEIGHT = 842, 595

# Raw text-show origins in PDF points, independently checked against the printed columns.
# L2 and 140 occur after the hole callout in the content stream.
CELLS = {
    'DN': ('80', 116.28, 73.56),
    'L': ('280', 147.72, 72.48),
    'L2': ('140', 180.84, 72.48),
    'D': ('200', 214.44, 73.08),
    'D1': ('160', 247.56, 72.24),
    'D2': ('132', 281.64, 72.60),
    'b': ('24', 317.52, 72.96),
    'f': ('2', 353.76, 73.08),
    'Z-d': ('8-Ø18', 384.36, 72.60),
}

# Poppler at 216 dpi, measured from the upper left of each full page.
BALLOON_INK = {
    'L': (444, 1547, 484, 1567),
    'L2': (546, 1547, 583, 1567),
    'D': (644, 1545, 684, 1565),
    'D1': (746, 1548, 784, 1568),
    'D2': (848, 1547, 886, 1567),
    'b': (954, 1546, 980, 1566),
    'f': (1062, 1545, 1074, 1565),
    'Z-d': (1154, 1546, 1222, 1567),
}
EXPORT_INK = {'DN': (350, 1544, 376, 1564), **BALLOON_INK}

# The original renders at -90 degrees and paints the diameter sign separately.
ORIGINAL_INK = {
    'DN': (347, 1552, 372, 1572),
    'L': (442, 1555, 481, 1575),
    'L2': (546, 1555, 583, 1575),
    'D': (643, 1554, 683, 1574),
    'D1': (746, 1556, 784, 1576),
    'D2': (849, 1555, 887, 1575),
    'b': (954, 1554, 980, 1574),
    'f': (1063, 1554, 1075, 1574),
    'Z-d': (1155, 1554, 1230, 1574),
}


@unittest.skipUnless(FOLDER.is_dir(), 'Local 1202halv companion drawings unavailable')
class ValveTableVariantsTest(unittest.TestCase):
    def test_value_bbox_ratios_follow_all_four_display_rotations(self):
        pdfs = [ORIGINAL, *(drawing.with_suffix('.pdf') for drawing in DRAWINGS)]
        for pdf in pdfs:
            with self.subTest(pdf=pdf.name):
                if not pdf.is_file():
                    self.skipTest(f'Local {pdf.name} unavailable')
                with pdf.open('rb') as source:
                    page = PdfReader(source).pages[0]
                    ink = ORIGINAL_INK if pdf == ORIGINAL else EXPORT_INK
                    native = page.rotation
                    width, height = (841.89, 595.276) if pdf == ORIGINAL else (WIDTH, HEIGHT)
                    for angle in (0, 90, 180, 270):
                        with self.subTest(rotation=angle):
                            page.rotation = angle
                            _, tokens = page_text_tokens(page, 1)
                            scan = ValveTableScan()
                            scan.visit(page, 1, list(tokens.values()))
                            self.assertIsNotNone(scan.table)
                            rows = {row['name']: row for row in scan.table['fields']}
                            rows['Z-d'] = scan.table['holePattern']
                            self.assertEqual(list(rows), list(ink))
                            turns = (angle - native) % 360 // 90
                            for name, box in ink.items():
                                self.assert_ink_box(rows[name]['bboxRatio'], box, width, height, turns, name)

    def assert_ink_box(self, ratios, box, width, height, turns, name):
        # Rotate the independently rendered ink edges in pixel space, then compare
        # left, top, width and height with a two-pixel allowance for rasterization.
        width, height = width * 3, height * 3
        left, top, right, bottom = box
        for _ in range(turns):
            left, top, right, bottom = height - bottom, left, height - top, right
            width, height = height, width
        expected = (left, top, right - left, bottom - top)
        for key, ratio, size, pixels in zip(('left', 'top', 'width', 'height'), ratios,
                                            (width, height, width, height), expected, strict=True):
            self.assertAlmostEqual(ratio * size, pixels, delta=2, msg=f'{name} {key}')

    def assert_origin(self, name, origin):
        _, x, y = CELLS[name]
        self.assertAlmostEqual(origin[0] * WIDTH, x, delta=0.01, msg=name)
        self.assertAlmostEqual((1 - origin[1]) * HEIGHT, y, delta=0.01, msg=name)

    def test_printed_rows_are_complete_in_page_space(self):
        for drawing in DRAWINGS:
            pdf = drawing.with_suffix('.pdf')
            with self.subTest(pdf=pdf.name), pdf.open('rb') as source:
                self.assertTrue(drawing.is_file(), drawing.name)
                page, = PdfReader(source).pages
                self.assertEqual(tuple(page.cropbox), (0, 0, WIDTH, HEIGHT))
                self.assertEqual(page.rotation, 0)
                _, tokens = page_text_tokens(page, 1)
                table = [t for t in tokens.values() if 100 < t['x'] < 420 and 67 < t['y'] < 120]
                table.sort(key=lambda t: t['x'])
                self.assertEqual([t['text'] for t in table if t['y'] > 104], [TITLE])
                self.assertEqual([t['text'] for t in table if 85 < t['y'] <= 104],
                                 ['DN', 'L', 'L2', 'D', 'D1', 'D2', 'b', 'f', 'Z-Ød'])
                values = [t for t in table if t['y'] <= 85]
                for name, token in zip(CELLS, values, strict=True):
                    self.assertEqual(token['text'], CELLS[name][0])
                    self.assert_origin(name, token['originRatio'])

    def test_table_and_precision_evidence_include_dn_and_separate_hole_pattern(self):
        for drawing in DRAWINGS:
            pdf = drawing.with_suffix('.pdf')
            with self.subTest(pdf=pdf.name):
                table = valve_dimension_table(pdf)
                self.assertIsNotNone(table, pdf.name)
                self.assertEqual((table['page'], table['title'], table['units']), (1, TITLE, 'mm'))
                self.assertCountEqual([row['name'] for row in table['fields']], CELLS.keys() - {'Z-d'})
                for row in table['fields']:
                    name = row['name']
                    text = CELLS[name][0]
                    self.assertEqual((row['text'], row['value']), (text, int(text)))
                    self.assert_origin(name, row['originRatio'])
                hole = table['holePattern']
                self.assertEqual((hole['text'], hole['count'], hole['diameter']), ('8-Ø18', 8, 18))
                self.assert_origin('Z-d', hole['originRatio'])

                # The precision entry also needs the table when there are no native dimensions.
                report = {}
                pdf_evidence(pdf, [], report=report)
                self.assertEqual(report.get('tableEvidence'), table)

    def test_eight_balloon_readings_exclude_dn_and_locate_the_printed_values(self):
        for drawing in DRAWINGS:
            pdf = drawing.with_suffix('.pdf')
            with self.subTest(pdf=pdf.name):
                result = read_page(pdf, sha256(pdf.read_bytes()).hexdigest(), 1)
                self.assertEqual((result['method'], result['pages'], result['sideways']), ('text', 1, False))
                items = result['items']
                self.assertEqual([item['text'] for item in items],
                                 [f'{name} {CELLS[name][0]}' for name in BALLOON_INK])
                for item, (name, expected) in zip(items, BALLOON_INK.items(), strict=True):
                    self.assert_origin(name, (item['x'], item['y']))
                    bounds = item['bounds']
                    for key, size, pixel in zip(('left', 'top', 'right', 'bottom'),
                                                (WIDTH, HEIGHT, WIDTH, HEIGHT), expected, strict=True):
                        self.assertAlmostEqual(bounds[key] * size * 3, pixel, delta=1.5, msg=f'{name} {key}')


if __name__ == '__main__':
    unittest.main()
