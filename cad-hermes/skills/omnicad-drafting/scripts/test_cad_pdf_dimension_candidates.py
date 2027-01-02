"""Printed dimension evidence in text-bearing CAD PDFs."""

from hashlib import sha256
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen
from pypdf import PageObject, PdfReader, PdfWriter
from pypdf.generic import ArrayObject, DecodedStreamObject, DictionaryObject, NameObject, NumberObject

from cad_pdf_dimension_candidates import dimension_candidates
from cad_pdf_evidence import pdf_candidates
from cad_source_balloons import read_page


DRAWINGS = Path.home() / 'Desktop' / '1202halv'
SAMPLE = DRAWINGS / 'Q944F-40C DN80小样图 (2).pdf'
ASSEMBLY = DRAWINGS / 'Q944F-40C DN80总装图.pdf'
VARIANTS = DRAWINGS / 'Q944F-40C_DN80_CAD'
TABLE = {'DN': '80', 'L': '280', 'L2': '140', 'D': '200', 'D1': '160',
         'D2': '132', 'b': '24', 'f': '2', 'Z-d': '8-∅18'}


def _page(*commands: str, rotation: int = 0) -> PageObject:
    writer = PdfWriter()
    page = writer.add_blank_page(width=300, height=240)
    page.cropbox.lower_left = (10, 20)
    page.cropbox.upper_right = (290, 220)
    page.rotate(rotation)
    font = DictionaryObject({
        NameObject('/Type'): NameObject('/Font'), NameObject('/Subtype'): NameObject('/Type0'),
        NameObject('/Encoding'): NameObject('/UniGB-UCS2-H'), NameObject('/BaseFont'): NameObject('/STSong-Light'),
    })
    page['/Resources'][NameObject('/Font')] = DictionaryObject({NameObject('/F1'): writer._add_object(font)})
    stream = DecodedStreamObject()
    stream.set_data('\n'.join(commands).encode('ascii'))
    page[NameObject('/Contents')] = writer._add_object(stream)
    data = BytesIO()
    writer.write(data)
    return PdfReader(data).pages[0]


def _text(x, y, value, size=10):
    return f'BT /F1 {size} Tf 1 0 0 1 {x} {y} Tm <{value.encode("utf-16-be").hex()}> Tj ET'


def _shaft(y, right_tip=130):
    return (f'35 {y} m 125 {y} l S\n'
            f'35 {y-1} m 30 {y} l 35 {y+1} l h f\n'
            f'125 {y-1} m {right_tip} {y} l 125 {y+1} l h f')


def _grid(headers, values, size=10):
    return [
        command
        for i, (header, value) in enumerate(zip(headers, values, strict=True))
        for command in (f'{20 + 50*i} 60 50 20 re S', f'{20 + 50*i} 40 50 20 re S',
                        _text(30 + 50*i, 66, header), _text(30 + 50*i, 46, value, size))
    ]


def _embed_test_font(page, text):
    """Give every printed glyph known ink edges and a half-em advance."""
    pen = TTGlyphPen(None)
    pen.moveTo((100, 0))
    for point in ((400, 0), (400, 700), (100, 700)):
        pen.lineTo(point)
    pen.closePath()
    ink, blank = pen.glyph(), TTGlyphPen(None).glyph()
    names = ['.notdef'] + [f'g{i}' for i in range(1, max(map(ord, text)) + 1)]
    builder = FontBuilder(1000, isTTF=True)
    builder.setupGlyphOrder(names)
    builder.setupCharacterMap({ord(c): names[ord(c)] for c in text})
    printed = {ord(c) for c in text if not c.isspace()}
    builder.setupGlyf({name: ink if i in printed else blank for i, name in enumerate(names)})
    builder.setupHorizontalMetrics({name: (500, 100) for name in names})
    builder.setupHorizontalHeader(ascent=800, descent=-200)
    builder.setupPost()
    buffer = BytesIO()
    builder.save(buffer)
    stream = DecodedStreamObject()
    stream.set_data(buffer.getvalue())
    font = page['/Resources']['/Font']['/F1']
    font[NameObject('/Encoding')] = NameObject('/Identity-H')
    font[NameObject('/DescendantFonts')] = ArrayObject([DictionaryObject({
        NameObject('/Subtype'): NameObject('/CIDFontType2'), NameObject('/DW'): NumberObject(500),
        NameObject('/FontDescriptor'): DictionaryObject({NameObject('/FontFile2'): stream}),
    })])


class DimensionCandidateTests(unittest.TestCase):
    def test_first_glyph_follows_ctm_crop_and_display_rotation(self):
        for angle, expected in [(0, (0.25, 0.6)), (90, (0.4, 0.25)),
                                (180, (0.75, 0.4)), (270, (0.6, 0.75))]:
            with self.subTest(rotation=angle):
                page = _page('q 0.5 0 0 0.5 40 45 cm', _shaft(108), _text(80, 110, 'R6.50'),
                             'Q', rotation=angle)
                item, = dimension_candidates(page)
                self.assertEqual(set(item), {'text', 'x', 'y'})
                self.assertEqual(item['text'], 'R6.50')
                self.assertAlmostEqual(item['x'], expected[0])
                self.assertAlmostEqual(item['y'], expected[1])

    def test_separate_runs_reassemble_by_position_and_preserve_repeated_values(self):
        page = _page(_shaft(100), _shaft(150), _text(80, 102, '18'), _text(65, 102, '8-'),
                     _text(75, 102, '∅'), _text(65, 152, '8-∅18'), _text(65, 152, '8-∅18'))
        items = dimension_candidates(page)
        self.assertEqual([item['text'] for item in items], ['8-∅18', '8-∅18'])
        self.assertEqual({item['x'] for item in items}, {55 / 280})
        self.assertEqual({item['y'] for item in items}, {1 - 82 / 200, 1 - 132 / 200})

    def test_no_geometry_missing_head_and_callout_shelf_do_not_support_dimensions(self):
        for geometry in ('', '35 100 m 125 100 l S', _shaft(100, right_tip=120),
                         '25 130 m 50 100 l 110 100 l S 22 132 m 25 130 l 23 128 l h f',
                         _shaft(100).replace(' l S', ' l n')):
            with self.subTest(geometry=geometry):
                page = _page(geometry, _text(75, 102, '12'), _text(196, 102, 'Ø45'))
                self.assertEqual(dimension_candidates(page), [])

    def test_invisible_outside_crop_or_not_a_reading(self):
        page = _page(_shaft(100), 'q 3 Tr', _text(75, 102, '14'), 'Q',
                     _shaft(10), _text(80, 12, '16'), _shaft(140), _text(80, 142, 'PN16'),
                     _shaft(170), _text(75, 172, 'J41W-16P'))
        self.assertEqual(dimension_candidates(page), [])

    def test_table_preserves_original_values_and_maps_by_column(self):
        grid = _grid(['DN', 'D1', 'L', 'Z-Ød'], ['100', '160', '310.00', '4-Ø16'])
        items = dimension_candidates(_page(*grid, _text(50, 110, '304')))
        self.assertEqual([(item['field'], item['text']) for item in items], [
            ('DN', '100'), ('D1', '160'), ('L', '310.00'), ('Z-d', '4-Ø16')])

    def test_ambiguous_or_unruled_table_and_parts_list(self):
        grid = _grid(['DN', 'L', 'D'], ['80', '300', '200'])
        unruled = [cmd for cmd in grid if not cmd.endswith('re S')]
        self.assertEqual(dimension_candidates(_page(*unruled, _shaft(170))), [])
        parts = _grid(['序号', '名称及规格', '材料', '数量'], ['1', 'M14X50', '304', '8'])
        self.assertEqual(dimension_candidates(_page(*parts)), [])
        items = dimension_candidates(_page(*grid, _text(105, 46, '450')))
        self.assertNotIn('L', [row['field'] for row in items])

    def test_mixed_bom_headers_or_duplicate_fields_do_not_identify_a_dimension_table(self):
        for headers in (['序号', 'DN', 'D', 'L', '数量'], ['DN', 'D', 'L', 'D', 'b']):
            with self.subTest(headers=headers):
                grid = _grid(headers, ['1', '80', '200', '310', '8'])
                self.assertEqual(dimension_candidates(_page(*grid)), [])

    def test_multiple_rows_keep_equal_dimensions_in_distinct_cells(self):
        grid = _grid(['DN', 'D', 'L'], ['80', '200', '310'])
        for x, text in [(20, '100'), (70, '220'), (120, '310')]:
            grid.extend([f'{x} 20 50 20 re S', _text(x + 10, 26, text)])
        items = dimension_candidates(_page(*grid))
        self.assertEqual(len(items), 6)
        lengths = [item for item in items if item['field'] == 'L']
        self.assertEqual([item['text'] for item in lengths], ['310', '310'])
        self.assertNotEqual(lengths[0]['y'], lengths[1]['y'])

    def test_outside_arrows_accept_rounding_at_the_base_but_require_the_extension(self):
        shaft = ('60 100 m 62 100 l S 55 99.1 m 60 100 l 55 101 l h f '
                 '67 99.1 m 62 100 l 67 101 l h f')
        page = _page(shaft, _text(70, 102, '2'))
        self.assertEqual(dimension_candidates(page), [])
        page = _page(shaft, '67 100 m 76 100 l S', _text(70, 102, '2'))
        item, = dimension_candidates(page)
        self.assertEqual(item['text'], '2')

    def test_empty_and_path_only_pages(self):
        self.assertEqual(dimension_candidates(PageObject.create_blank_page(width=100, height=80)), [])
        self.assertEqual(dimension_candidates(_page(_shaft(100))), [])


class DimensionLimitTests(unittest.TestCase):
    def read(self, page):
        with TemporaryDirectory() as folder:
            path = Path(folder) / 'dimensions.pdf'
            writer = PdfWriter()
            writer.add_page(page)
            writer.write(str(path))
            result = read_page(path, sha256(path.read_bytes()).hexdigest(), 1)
            self.assertEqual(result['method'], 'text')
            self.assertEqual(pdf_candidates(path, [0.020, 0.018, 0.002, 0.03, 0.01, 0.5]), [])
            return result['items']

    def test_shaft_keeps_existing_unprefixed_groups_and_compound_dimensions_verbatim(self):
        for value in ('8-18', '8 - 18', '8-18.5 mm', '8-18±0.02', '2×45°', 'M12×1.5±0.1', '4-R6'):
            with self.subTest(value=value):
                item, = self.read(_page(_shaft(100), _text(45, 102, value)))
                self.assertEqual(item, {'text': value, 'x': 35 / 280, 'y': 1 - 82 / 200})
        self.assertEqual(self.read(_page(_text(45, 102, '8-18'))), [])

    def test_numeric_fragments_keep_digit_plotting_but_do_not_form_a_new_length(self):
        for first, second, expected in [('8-1', '8', ['8-18']), ('Ø4', '0±0.020', ['Ø40±0.020']),
                                        ('40', '0.02', []), ('25', '30', []), ('Ø40', '.02', [])]:
            left = _text(45, 102, first)
            right = _text(45 + len(first) * 5, 102, second)
            for commands in (left + ' ' + right, left.removesuffix(' ET') + right.removeprefix('BT /F1 10 Tf')):
                with self.subTest(commands=commands):
                    items = self.read(_page(_shaft(100), commands))
                    self.assertEqual([row['text'] for row in items], expected)

    def test_printed_limits_keep_the_whole_label_and_rotated_glyph_box(self):
        for value in ('Ø40±0.020 mm', 'Ø40 +0.018/+0.002', '8-Ø18 +0.03/-0.01', '90°±0.5°'):
            with self.subTest(value=value):
                page = _page(_shaft(100), _text(45, 102, value), rotation=90)
                _embed_test_font(page, value)
                item, = self.read(page)
                self.assertEqual(item['text'], value)
                self.assertAlmostEqual(item['x'], 82 / 200)
                self.assertAlmostEqual(item['y'], 35 / 280)
                box = item['bounds']
                self.assertAlmostEqual(box['left'], 82 / 200)
                self.assertAlmostEqual(box['right'], 89 / 200)
                self.assertAlmostEqual(box['top'], 36 / 280)
                self.assertAlmostEqual(box['bottom'], (34 + 5 * len(value)) / 280)

    def test_only_adjacent_signed_fragments_on_the_supported_baseline_join(self):
        page = _page(_shaft(100), _text(60, 102, '+0.018'), _text(45, 102, 'Ø40'),
                     _text(90, 102, '/+0.002'), _text(140, 110, '−0.01'),
                     _shaft(150), _text(40, 152, '90° +0.2° / −0.10°'),
                     _shaft(185), _text(40, 187, 'Ø40 -0.005/-0.020 mm'))
        self.assertCountEqual([row['text'] for row in self.read(page)],
                              ['Ø40+0.018/+0.002', '90° +0.2° / −0.10°', 'Ø40 -0.005/-0.020 mm'])

    def test_ruled_table_preserves_fields_and_cell_limits(self):
        values = ['80', '40±0.020 mm', '280 +0.2/−0.1', '8-Ø18 +0.03/-0.01']
        grid = _grid(['DN', 'D', 'L', 'Z-Ød'], values, size=4)
        items = self.read(_page(*grid))
        self.assertEqual([row['text'] for row in items],
                         ['D 40±0.020 mm', 'L 280 +0.2/−0.1', 'Z-d 8-Ø18 +0.03/-0.01'])
        for i, item in enumerate(items):
            self.assertAlmostEqual(item['x'], (70 + i * 50) / 280)
            self.assertAlmostEqual(item['y'], 1 - 26 / 200)

    def test_table_value_ink_excludes_the_heading_and_includes_the_last_deviation(self):
        headers = ['DN', 'D', 'Z-d']
        values = ['80', 'Ø40±0.020 mm', '8-18 +0.03/-0.01']
        page = _page(*_grid(headers, values, size=4))
        _embed_test_font(page, ''.join(headers + values))
        diameter, holes = self.read(page)
        self.assertEqual(diameter['text'], 'D Ø40±0.020 mm')
        self.assertEqual(holes['text'], 'Z-d 8-18 +0.03/-0.01')
        for item, x, value in ((diameter, 80, values[1]), (holes, 130, values[2])):
            self.assertAlmostEqual(item['bounds']['left'], (x + .4 - 10) / 280)
            self.assertAlmostEqual(item['bounds']['right'], (x + 2 * len(value) - .4 - 10) / 280)

    def test_no_limits_from_notes_bom_unrelated_cells_or_missing_heads(self):
        values = ['Ø40±0.02', '40 +0.018/+0.002', '8-Ø18 +0.03/-0.01', '90°±0.5°']
        parts = _grid(['序号', 'D', 'L', 'Z-d'], values, size=4)
        page = _page(*parts, _shaft(100, right_tip=120), _text(45, 102, values[1]),
                     _shaft(150), _text(45, 152, '备注 Ø40±0.020 mm'), _text(50, 180, values[0]))
        self.assertEqual(self.read(page), [])
        grid = _grid(['D', 'L', 'Z-d'], ['12345678', '', '8-18 +0.03/0.01'])
        grid.append(_text(71, 46, '±0.02'))
        self.assertEqual(self.read(_page(*grid)), [])

    def test_incomplete_ambiguous_and_conflicting_limits_are_not_dimensions(self):
        for value in ('Ø40 H7', 'GB/T 1804-m', '40 0.02', '40 -0.1', '40 +0.02', '40 +0.02/0',
                      '40 +0.02 -0.01', '40 0.02/-0.01', '40 -0.02/+0.01', 'Ø40±0.5°',
                      '90°±0.5 mm', '8-18 +0.03/-0.01', 'Ø40±0.02 304', '40±0.02±0.1'):
            with self.subTest(value=value):
                self.assertEqual(self.read(_page(_shaft(100), _text(45, 102, value))), [])
        page = _page(_shaft(150), _text(50, 152, 'Ø40'), _text(65, 152, '0.018/+0.002'))
        self.assertEqual(self.read(page), [])


class LocalValveDrawingTests(unittest.TestCase):
    def assert_table(self, items, expected):
        self.assertEqual(len(items), len(expected))
        self.assertEqual({item['field']: item['text'] for item in items}, expected)
        self.assertTrue(all(0 <= item[k] <= 1 for item in items for k in ('x', 'y')))

    @unittest.skipUnless(SAMPLE.is_file(), 'Local Q944F sample unavailable')
    def test_sample_table_and_separately_painted_diameter_symbol(self):
        with SAMPLE.open('rb') as source:
            items = dimension_candidates(PdfReader(source).pages[0])
        self.assert_table(items, TABLE)
        hole, = (item for item in items if item['field'] == 'Z-d')
        self.assertAlmostEqual(hole['x'], 70.32 / 595.276)
        self.assertAlmostEqual(hole['y'], 1 - 457.29 / 841.89)

    @unittest.skipUnless(ASSEMBLY.is_file(), 'Local Q944F assembly unavailable')
    def test_assembly_excludes_leaders_materials_quantities_and_title(self):
        with ASSEMBLY.open('rb') as source:
            items = dimension_candidates(PdfReader(source).pages[0])
        self.assertCountEqual([row['text'] for row in items], [
            '200', '160', '132', '140', '280', '∅200', '∅160', '∅132', '∅80', '24', '2', '8-∅18'])
        self.assertTrue(all('field' not in row for row in items))
        small, = (row for row in items if row['text'] == '2')
        self.assertAlmostEqual(small['x'], 81.24 / 595.276)
        self.assertAlmostEqual(small['y'], 1 - 424.41 / 841.89)

    @unittest.skipUnless(VARIANTS.is_dir(), 'Local Q944F exports unavailable')
    def test_all_exports_retain_the_printed_symbol_and_rotation(self):
        for suffix in ('', '_clean', '_corrected', '_full', '_label-check', '_尺寸校准'):
            path = VARIANTS / f'Q944F-40C_DN80{suffix}.pdf'
            with self.subTest(path=path.name), path.open('rb') as source:
                pages = PdfReader(source).pages
                items = dimension_candidates(pages[0])
                if suffix:
                    self.assert_table(items, {**TABLE, 'Z-d': '8-Ø18'})
                else:
                    self.assert_table(items, TABLE)
                    hole, = (row for row in items if row['field'] == 'Z-d')
                    self.assertAlmostEqual(hole['x'], 1 - 457.29 / 841.89)
                    self.assertAlmostEqual(hole['y'], 1 - 70.32 / 595.276)
                    self.assertEqual(dimension_candidates(pages[1]), [])


if __name__ == '__main__':
    unittest.main()
