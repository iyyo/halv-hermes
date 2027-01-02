"""Regression checks for path-only PDFs and duplicated dimensions in actual CAD files."""
from hashlib import sha256
from io import BytesIO
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen
from pypdf import PageObject, PdfReader
from pypdf.generic import (ArrayObject, ByteStringObject, DecodedStreamObject, DictionaryObject,
                           NameObject, RectangleObject, TextStringObject)

from cad_pdf_dimension_candidates import dimension_candidates
from cad_source_balloons import _shx_dimensions, read_page
from cad_source_pdf_bounds import TextBounds
from cad_stroke_dimensions import stroke_dimensions
from cad_valve_table import point_origin_ratio

DRAWINGS = Path.home() / 'Desktop' / '1202halv'
STROKES = DRAWINGS / 'J41W-16P DN80.pdf'
PAIR = DRAWINGS / 'Q944F-40C_DN80_CAD' / 'Q944F-40C_DN80.pdf'
SAMPLE = DRAWINGS / 'Q944F-40C DN80小样图 (2).pdf'
ASSEMBLY = DRAWINGS / 'Q944F-40C DN80总装图.pdf'


def read(path, page=1):
    return read_page(path, sha256(path.read_bytes()).hexdigest(), page)


def font_fixture():
    """A rectangular glyph with ink, font advance and PDF advance of different widths."""
    pen = TTGlyphPen(None)
    pen.moveTo((100, 0))
    pen.lineTo((500, 0))
    pen.lineTo((500, 700))
    pen.lineTo((100, 700))
    pen.closePath()
    font = FontBuilder(1000, isTTF=True)
    font.setupGlyphOrder(['.notdef', 'one'])
    font.setupCharacterMap({49: 'one'})
    font.setupGlyf({'.notdef': TTGlyphPen(None).glyph(), 'one': pen.glyph()})
    font.setupHorizontalMetrics({'.notdef': (500, 0), 'one': (500, 100)})
    font.setupHorizontalHeader(ascent=800, descent=-200)
    font.setupPost()
    buffer = BytesIO()
    font.save(buffer)
    stream = DecodedStreamObject()
    stream.set_data(buffer.getvalue())
    face = DictionaryObject({
        '/Subtype': '/CIDFontType2', '/W': [1, [600]], '/FontDescriptor': DictionaryObject({'/FontFile2': stream}),
    })
    return {'/Encoding': '/Identity-H', '/DescendantFonts': [face]}


class BoundsTests(unittest.TestCase):
    def test_embedded_glyph_edges_include_ctm_crop_rotation_and_pdf_advance(self):
        font = font_fixture()
        for angle, expected in [(0, (.2525, .465, .2775, .5)), (90, (.5, .2525, .535, .2775)),
                                (180, (.7225, .5, .7475, .535)), (270, (.465, .7225, .5, .7475))]:
            with self.subTest(angle=angle):
                page = PageObject.create_blank_page(width=240, height=140)
                page.cropbox = RectangleObject([20, 20, 220, 120])
                page.rotate(angle)
                geometry = TextBounds(page)
                geometry.before(b'Tj', [ByteStringObject(b'\x00\x01\x00\x01')],
                                (.5, 0, 0, .5, 30, 20), (1, 0, 0, 1, 80, 100))
                geometry.visit('11', font, 10)
                x, y = point_origin_ratio(page, 70, 70)
                box = geometry.bounds({'text': '11', 'x': x, 'y': y})
                for key, edge in zip(('left', 'top', 'right', 'bottom'), expected):
                    self.assertAlmostEqual(box[key], edge)

    def test_split_symbols_use_print_order_and_never_borrow_another_cell(self):
        page = PageObject.create_blank_page(width=100, height=100)
        geometry = TextBounds(page)
        font = font_fixture()
        for x, value in [(10, '8'), (15, '-'), (25, '1'), (30, '8'), (20, '∅'), (45, '1')]:
            geometry.before(b'Tj', [ByteStringObject(b'\x00\x01')], (1, 0, 0, 1, 0, 0), (1, 0, 0, 1, x, 50))
            geometry.visit(value, font, 10)
        box = geometry.bounds({'text': '8-∅18', 'x': .1, 'y': .5})
        self.assertAlmostEqual(box['left'], .11)
        self.assertAlmostEqual(box['right'], .35)
        self.assertIsNone(geometry.bounds({'text': '81', 'x': .3, 'y': .5}))

    def test_unavailable_font_omits_uncertain_box(self):
        for font in (None, {'/Encoding': '/Identity-H'}, font_fixture()):
            if font and '/DescendantFonts' in font:
                font['/DescendantFonts'][0]['/FontDescriptor']['/FontFile2'].set_data(b'bad')
            geometry = TextBounds(PageObject.create_blank_page(width=100, height=100))
            geometry.before(b'Tj', [ByteStringObject(b'\x00\x01')], (1, 0, 0, 1, 0, 0), (1, 0, 0, 1, 20, 50))
            geometry.visit('1', font, 10)
            self.assertIsNone(geometry.bounds({'text': '1', 'x': .2, 'y': .5}))

    def assert_preview(self, path, expected, *, sideways, height=1448):
        result = read(path)
        self.assertEqual(result['sideways'], sideways)
        # Existing first-glyph origins are the lookup keys for saved drafts.
        source = dimension_candidates(PdfReader(path).pages[0])
        self.assertTrue(all('bounds' not in row for row in source))
        self.assertEqual([(item['x'], item['y']) for item in result['items']],
                         [(row['x'], row['y']) for row in source if row.get('field') != 'DN'])
        self.assert_ink(result['items'], expected, sideways, height, delta=1.5)

    def assert_ink(self, items, expected, sideways, height, *, delta):
        self.assertEqual(len(items), len(expected))
        for item in items:
            box = item['bounds']
            self.assertEqual(set(box), {'left', 'top', 'right', 'bottom'})
            left, top, right, bottom = (box[key] for key in ('left', 'top', 'right', 'bottom'))
            self.assertTrue(0 <= left < right <= 1 and 0 <= top < bottom <= 1)
            if sideways:
                left, top, right, bottom = top, 1 - right, bottom, 1 - left
            actual = left * 2047, top * height, right * 2047, bottom * height
            for edge, pixel in zip(actual, expected[item['text']]):
                self.assertAlmostEqual(edge, pixel, delta=delta, msg=item['text'])

    @unittest.skipUnless(STROKES.is_file(), 'Local path-only sheet unavailable')
    def test_stroke_ink_is_only_the_value_row_before_sideways_rotation(self):
        result = read(STROKES)
        legacy = stroke_dimensions(PdfReader(STROKES).pages[0])
        self.assertEqual(legacy, [{k: v for k, v in item.items() if k != 'bounds'} for item in result['items']])
        self.assert_ink(result['items'], {
            'L 310': (465, 1156, 499, 1172), 'D 200': (521, 1156, 557, 1172),
            'D1 160': (579, 1156, 612, 1172), 'D2 138': (635, 1156, 669, 1172),
            'b 20': (697, 1156, 720, 1172), 'f 3': (746, 1156, 757, 1172),
            'Z-d 8-18': (784, 1156, 834, 1172),
        }, result['sideways'], 1448, delta=1)

    @unittest.skipUnless(PAIR.is_file(), 'Local SHX sheet unavailable')
    def test_shx_ink_separates_four_labels_and_excludes_arrows_and_dimension_lines(self):
        result = read(PAIR, 2)
        self.assert_ink(result['items'], {
            'D 200': (78, 1127, 158, 1148), 'D1 / PCD 160': (217, 1127, 416, 1148),
            'D2 132': (474, 1127, 573, 1148), '8 x Ø18': (631, 1127, 749, 1148),
            'L 280': (1376, 1156, 1446, 1172), 'L2 140': (1938, 544, 1954, 624),
            'b 24': (1763, 420, 1821, 437), 'f 2': (1854, 308, 1896, 325),
        }, result['sideways'], 1446, delta=1)

    @unittest.skipUnless(SAMPLE.is_file() and PAIR.is_file(), 'Local Q944F samples unavailable')
    def test_value_ink_in_sideways_and_pdf_rotated_tables(self):
        # Independent pixel measurements on the original Windows PDF preview.
        values = {
            'L 280': (358, 1262, 390, 1278), 'L2 140': (442, 1262, 473, 1278),
            'D 200': (521, 1260, 553, 1276), 'D1 160': (605, 1262, 636, 1279),
            'D2 132': (688, 1261, 719, 1278), 'b 24': (773, 1261, 794, 1277),
            'f 2': (862, 1260, 871, 1276), 'Z-d 8-∅18': (936, 1261, 997, 1277),
        }
        self.assert_preview(SAMPLE, values, sideways=True)
        self.assert_preview(PAIR, values, sideways=False)

    @unittest.skipUnless(ASSEMBLY.is_file(), 'Local Q944F assembly unavailable')
    def test_assembly_parallel_and_vertical_readings_keep_separate_boxes(self):
        self.assert_preview(ASSEMBLY, {
            '200': (393, 151, 410, 159), '160': (393, 179, 410, 187), '132': (394, 200, 410, 208),
            '2': (1016, 1242, 1020, 1251), '24': (976, 1264, 987, 1273), '280': (755, 1298, 773, 1306),
            '140': (160, 352, 168, 369), '8-∅18': (930, 1225, 938, 1256),
            '∅80': (1021, 1056, 1029, 1075), '∅132': (1044, 1053, 1052, 1078),
            '∅160': (1079, 1053, 1087, 1078), '∅200': (1115, 1053, 1123, 1078),
        }, sideways=True)

    @unittest.skipUnless(PAIR.parent.is_dir(), 'Local Q944F exports unavailable')
    def test_exported_tables_include_the_slanted_hole_value(self):
        for suffix in ('clean', 'corrected', 'full', 'label-check', '尺寸校准'):
            path = PAIR.with_name(f'{PAIR.stem}_{suffix}.pdf')
            with self.subTest(path=path.name):
                self.assert_preview(path, {
                    'L 280': (360, 1254, 392, 1270), 'L2 140': (442, 1254, 473, 1270),
                    'D 200': (522, 1252, 555, 1269), 'D1 160': (604, 1254, 635, 1271),
                    'D2 132': (687, 1253, 718, 1269), 'b 24': (773, 1253, 794, 1268),
                    'f 2': (861, 1252, 870, 1269), 'Z-d 8-Ø18': (935, 1253, 990, 1269),
                }, sideways=False, height=1446)


class AttachmentTests(unittest.TestCase):
    def test_dxf_keeps_explicit_limits_beside_repeated_table_and_records_overrides(self):
        import ezdxf
        from test_cad_dxf_dimension_candidates import label, table

        doc = ezdxf.new(setup=True, units=4)
        model = doc.modelspace()
        table(model)
        label(model, 'D1 160±0.10 mm', 120, 40)
        label(model, '8-Ø18 +0.03/-0.01', 120, 50)
        dim = model.add_linear_dim((0, 100), (0, 70), (180, 70), text='250', dimstyle='Standard')
        dim.render()
        with TemporaryDirectory() as directory:
            path = Path(directory) / '公差与手改尺寸.dxf'
            doc.saveas(path)
            page = read(path)
        by_text = {row['text']: row for row in page['items']}
        for key in ['D1 160', 'Z-d 8-∅18', 'D1 160±0.10 mm', '8-Ø18 +0.03/-0.01', '250']:
            self.assertIn('bounds', by_text[key])
        self.assertEqual(page['overrides'], [{
            'handle': dim.dimension.dxf.handle, 'expected': 180, 'shown': 250,
            'x': by_text['250']['x'], 'y': by_text['250']['y'],
        }])

    def test_cad_shx_preserves_signed_deviations_and_rejects_partial_notes(self):
        page = PageObject.create_blank_page(width=400, height=240)
        labels = ['8-%%C18%%p0.02', '%%c40 +0.018/+0.002', '90%%d±0.5%%d', 'L 280±0.1 mm',
                  '20', '备注 Ø40±0.02', '80 +0.1/', '±0.15', '8-18', 'M12-6H', 'DN80']
        page[NameObject('/Annots')] = ArrayObject([DictionaryObject({
            NameObject('/Contents'): TextStringObject(text),
            NameObject('/T'): TextStringObject('AutoCAD SHX Text'),
            NameObject('/Subtype'): NameObject('/Square'),
            NameObject('/Rect'): RectangleObject([10, y, 150, y + 10]),
        }) for y, text in enumerate(labels, 10)])
        items = _shx_dimensions(page)
        self.assertEqual([item['text'] for item in items],
                         ['8-Ø18±0.02', 'Ø40 +0.018/+0.002', '90°±0.5°', 'L 280±0.1 mm'])
        self.assertTrue(all(item.get('bounds') for item in items))

    def test_only_cad_annotations_in_bounds_with_complete_dimension_labels(self):
        page = PageObject.create_blank_page(width=200, height=100)
        page.rotate(90)

        def annotation(text, x=60, author='AutoCAD SHX Text'):
            return DictionaryObject({
                NameObject('/Contents'): TextStringObject(text),
                NameObject('/T'): TextStringObject(author),
                NameObject('/Subtype'): NameObject('/Square'),
                NameObject('/Rect'): RectangleObject([x, 30, x - 20, 40]),
            })

        page[NameObject('/Annots')] = ArrayObject([
            annotation('L 280'), annotation('20'), annotation('D 200', author='reviewer'),
            annotation('D 200   BOM 10'), annotation('DN80'), annotation('b 24', x=500),
        ])
        item, = _shx_dimensions(page)
        bounds = item.pop('bounds')
        self.assertEqual(item, {'text': 'L 280', 'x': .35, 'y': .25})
        self.assertAlmostEqual(bounds['left'], .3)
        self.assertEqual((bounds['top'], bounds['right'], bounds['bottom']), (.2, .4, .3))

    def test_shared_shx_rect_requires_distinct_ink_gaps_and_preserves_old_origins(self):
        page = PageObject.create_blank_page(width=200, height=140)
        page.cropbox = RectangleObject([10, 20, 190, 120])
        page.rotate(90)
        page[NameObject('/Annots')] = ArrayObject([DictionaryObject({
            NameObject('/Contents'): TextStringObject('R1   R2'),
            NameObject('/T'): TextStringObject('AutoCAD SHX Text'),
            NameObject('/Subtype'): NameObject('/Square'),
            NameObject('/Rect'): RectangleObject([120, 40, 20, 60]),
        })])
        origins = _shx_dimensions(page)
        self.assertEqual([item['text'] for item in origins], ['R1', 'R2'])
        for item, fraction in zip(origins, (1/7, 6/7)):
            self.assertNotIn('bounds', item)
            self.assertAlmostEqual(item['x'], .3)
            self.assertAlmostEqual(item['y'], (10 + 100 * fraction) / 180)

        def ink(positions):
            stream = DecodedStreamObject()
            paths = ''.join(f'{x} 5 m {x + 2} 15 l S ' for x in positions)
            stream.set_data(f'q 2 0 0 1 20 40 cm 1 J 1 j 2 w {paths}Q'.encode())
            page[NameObject('/Contents')] = stream
            return _shx_dimensions(page)

        self.assertEqual(ink([2, 8, 28]), origins)
        self.assertEqual(ink([2, 8, 14, 20]), origins)
        items = ink([2, 8, 28, 34])
        for item, first in zip(items, (12, 64)):
            box = item.pop('bounds')
            self.assertAlmostEqual(box['left'], .24)
            self.assertAlmostEqual(box['right'], .36)
            self.assertAlmostEqual(box['top'], first / 180)
            self.assertAlmostEqual(box['bottom'], (first + 20) / 180)
        self.assertEqual(items, origins)

    @unittest.skipUnless(STROKES.is_file(), 'Local path-only sheet unavailable')
    def test_stroke_table_excludes_nominal_size_and_assembly_item_numbers(self):
        result = read(STROKES)
        self.assertTrue(result['sideways'])
        self.assertEqual([row['text'] for row in result['items']], [
            'L 310', 'D 200', 'D1 160', 'D2 138', 'b 20', 'f 3', 'Z-d 8-18'])
        page = PdfReader(STROKES).pages[0]
        original = result['items'][0]
        rotated = stroke_dimensions(page.rotate(90), include_bounds=True)[0]
        self.assertAlmostEqual(rotated['x'], 1 - original['y'])
        self.assertAlmostEqual(rotated['y'], original['x'])
        before = original['bounds']
        after = rotated['bounds']
        self.assertAlmostEqual(after['left'], 1 - before['bottom'])
        self.assertAlmostEqual(after['right'], 1 - before['top'])
        self.assertAlmostEqual(after['top'], before['left'])
        self.assertAlmostEqual(after['bottom'], before['right'])
        with self.assertRaises(ValueError):
            read_page(STROKES, 'a' * 64, 1)

    @unittest.skipUnless(PAIR.is_file(), 'Local SHX sheet unavailable')
    def test_both_pages_are_locatable_and_hole_group_is_single(self):
        self.assertEqual(len(read(PAIR)['items']), 8)
        items = read(PAIR, 2)['items']
        self.assertEqual([row['text'] for row in items],
                         ['D 200', 'D1 / PCD 160', 'D2 132', '8 x Ø18', 'L 280', 'L2 140', 'b 24', 'f 2'])
        self.assertTrue(all(0 < row['x'] < 1 and 0 < row['y'] < 1 for row in items))
        with self.assertRaises(ValueError):
            read(PAIR, 3)

    @unittest.skipUnless(PAIR.with_suffix('.dwg').is_file() and os.getenv('HALV_CAD_DWGREAD'), 'DWG reader unavailable')
    def test_prefer_native_dimensions_over_repeated_table_and_notes(self):
        result = read(PAIR.with_suffix('.dwg'))
        self.assertEqual([row['text'] for row in result['items']], [
            'L 280', 'L2 140', 'D 200', 'D1 160', 'D2 132', 'b 24', 'f 2', 'Z-d 8-∅18'])


if __name__ == '__main__':
    unittest.main()
