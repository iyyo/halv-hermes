"""Page-level PDF scan selection, raster table evidence and workbook attribution."""

from base64 import b64decode, b64encode
from hashlib import sha256
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from xml.etree import ElementTree

from PIL import Image, ImageDraw, ImageOps
from pypdf import PdfReader, PdfWriter
from pypdf.generic import (ArrayObject, DecodedStreamObject, DictionaryObject, NameObject,
                           NumberObject, RectangleObject, TextStringObject)

from cad_source_balloons import preview_evidence, read_page
from cad_source_scan_table import scan_table
from cad_source_xlsx import workbook
from cad_stroke_dimensions import stroke_dimensions
from test_cad_pdf_dimension_candidates import _page, _shaft, _text
from test_cad_source_balloons import STROKES
from test_cad_source_scan_holes import PREVIEWS, centers, sheet
from test_cad_source_scan_linear import dimension
from test_cad_source_xlsx import DIGEST, parse, value
from test_cad_source_xlsx_locations import mark, request


def read(writer, page=1):
    with TemporaryDirectory() as directory:
        path = Path(directory) / '扫描页.pdf'
        writer.write(path)
        return read_page(path, sha256(path.read_bytes()).hexdigest(), page)


def stream(data):
    obj = DecodedStreamObject()
    obj.set_data(data)
    return obj


def image_layer(writer, page, image, *, forms=0, painted=True):
    """Place the raster behind existing page content, with Form-local resources."""
    obj = stream(image.tobytes())
    obj.update({
        NameObject('/Type'): NameObject('/XObject'), NameObject('/Subtype'): NameObject('/Image'),
        NameObject('/Width'): NumberObject(image.width), NameObject('/Height'): NumberObject(image.height),
        NameObject('/ColorSpace'): NameObject('/DeviceGray'),
        NameObject('/BitsPerComponent'): NumberObject(8),
    })
    for _ in range(forms):
        nested = DictionaryObject({NameObject('/Layer'): writer._add_object(obj)})
        obj = stream(b'/Layer Do')
        obj.update({
            NameObject('/Type'): NameObject('/XObject'), NameObject('/Subtype'): NameObject('/Form'),
            NameObject('/BBox'): RectangleObject([0, 0, 1, 1]),
            NameObject('/Resources'): DictionaryObject({NameObject('/XObject'): nested}),
        })
    objects = page['/Resources'].setdefault(NameObject('/XObject'), DictionaryObject())
    objects[NameObject('/Raster')] = writer._add_object(obj)
    old = page.get_contents()
    data = old.get_data() if old is not None else b''
    if painted:
        data = f'q {image.width} 0 0 {image.height} 0 0 cm /Raster Do Q\n'.encode() + data
    page[NameObject('/Contents')] = writer._add_object(stream(data))


def png(image):
    output = BytesIO()
    image.save(output, format='PNG')
    return b64encode(output.getvalue()).decode('ascii')


class ScanPageTests(unittest.TestCase):
    def test_full_bleed_lossless_raster_keeps_original_labels_and_table_before_rendering(self):
        for image, key in [(dimension()[0], 'labels'), (grid(), 'table')]:
            with self.subTest(key=key):
                writer = PdfWriter()
                page = writer.add_blank_page(width=image.width, height=image.height)
                image_layer(writer, page, image)
                objects = page['/Resources']['/XObject']
                objects[NameObject('/Raster')] = writer._add_object(objects['/Raster'].flate_encode())
                report = read(writer)
                self.assertEqual(report['method'], 'scan')
                self.assertIn(key, report)
                expected = report[key]
                preview_evidence(png(image.resize((2 * image.width, 2 * image.height))), report)
                self.assertEqual(report[key], expected)
                page.rotate(90)
                self.assertNotIn(key, read(writer))

    def test_oversized_or_clipped_bitmap_cannot_override_preview_coordinates(self):
        writer = PdfWriter()
        image = grid()
        page = writer.add_blank_page(width=image.width, height=image.height)
        image_layer(writer, page, image)
        objects = page['/Resources']['/XObject']
        raster = objects['/Raster'].flate_encode()
        objects[NameObject('/Raster')] = writer._add_object(raster)
        page.cropbox = RectangleObject([10, 5, image.width, image.height])
        self.assertNotIn('table', read(writer))
        page.cropbox = page.mediabox
        raster[NameObject('/Height')] = NumberObject(image.height - 1)
        self.assertNotIn('table', read(writer))

    def test_only_the_painted_image_page_in_a_mixed_document_uses_scan(self):
        writer = PdfWriter()
        writer.add_blank_page(width=500, height=380)
        drawing = sheet(centers(8))
        image_layer(writer, writer.add_blank_page(width=500, height=380), drawing)
        frame = writer.add_blank_page(width=500, height=380)
        frame[NameObject('/Contents')] = writer._add_object(stream(b'10 10 480 360 re S'))
        unused = writer.add_blank_page(width=500, height=380)
        image_layer(writer, unused, drawing, painted=False)
        for number in (1, 3, 4):
            with self.subTest(page=number):
                page = read(writer, number)
                self.assertNotEqual(page['method'], 'scan')
                self.assertEqual(page['items'], [])
                preview_evidence(png(drawing), page)
                self.assertNotIn('holeRings', page)
        page = read(writer, 2)
        self.assertEqual((page['method'], page['pages'], page['items']), ('scan', 4, []))
        self.assertFalse(page['sideways'])
        preview_evidence(png(drawing), page)
        self.assertEqual([len(group) for group in page['holeRings']], [8])
        self.assertEqual(len(page['ink']), 256 * 256)
        self.assertIn('1', page['ink'])

    def test_inline_image_and_nested_form_resources(self):
        writer = PdfWriter()
        inline = writer.add_blank_page(width=200, height=100)
        data = b'q 200 0 0 100 0 0 cm BI /W 2 /H 2 /BPC 8 /CS /G ID \x00\xff\xff\x00 EI Q'
        inline[NameObject('/Contents')] = writer._add_object(stream(data))
        nested = writer.add_blank_page(width=500, height=380)
        image_layer(writer, nested, sheet(centers(6)), forms=2)
        for number in (1, 2):
            with self.subTest(page=number):
                self.assertEqual(read(writer, number)['method'], 'scan')

    def test_white_preview_has_no_automatic_evidence(self):
        page = {'method': 'scan'}
        preview_evidence(png(Image.new('L', (500, 380), 255)), page)
        self.assertEqual(page['ink'], '0' * (256 * 256))
        self.assertNotIn('table', page)
        self.assertNotIn('holeRings', page)

    def test_title_alone_allows_scan_but_a_dimension_takes_priority(self):
        writer = PdfWriter()
        title = writer.add_page(_page(_text(60, 80, 'ASSEMBLY')))
        dimension = writer.add_page(_page(_shaft(100), _text(80, 102, 'R6.50')))
        for page in (title, dimension):
            image_layer(writer, page, sheet(centers(8)))
        self.assertEqual(read(writer, 1)['method'], 'scan')
        report = read(writer, 2)
        self.assertEqual(report['method'], 'text')
        self.assertEqual([item['text'] for item in report['items']], ['R6.50'])
        preview_evidence(png(grid()), report)
        self.assertNotIn('table', report)

    def test_shx_dimension_takes_priority_over_a_painted_image(self):
        writer = PdfWriter()
        page = writer.add_blank_page(width=500, height=380)
        image_layer(writer, page, sheet(centers(8)))
        page[NameObject('/Annots')] = ArrayObject([DictionaryObject({
            NameObject('/Subtype'): NameObject('/Square'),
            NameObject('/T'): TextStringObject('AutoCAD SHX Text'),
            NameObject('/Contents'): TextStringObject('8-%%C18'),
            NameObject('/Rect'): RectangleObject([50, 90, 100, 100]),
        })])
        report = read(writer)
        self.assertEqual(report['method'], 'text')
        item, = report['items']
        self.assertEqual(item['text'], '8-Ø18')
        self.assertAlmostEqual(item['x'], .15)
        self.assertAlmostEqual(item['y'], .75)

    @unittest.skipUnless(STROKES.is_file(), 'Local J41W outlined table unavailable')
    def test_outlined_dimensions_survive_a_raster_background(self):
        writer = PdfWriter()
        page = writer.add_page(PdfReader(STROKES).pages[0])
        image_layer(writer, page, sheet(centers(6)))
        report = read(writer)
        self.assertEqual(report['method'], 'stroke')
        self.assertTrue(report['sideways'])
        self.assertEqual([item['text'] for item in report['items']],
                         ['L 310', 'D 200', 'D1 160', 'D2 138', 'b 20', 'f 3', 'Z-d 8-18'])

    @unittest.skipUnless(STROKES.is_file(), 'Local J41W outlined table unavailable')
    def test_non_dimension_title_keeps_outlined_dimensions_ahead_of_scan(self):
        writer = PdfWriter()
        page = writer.add_page(PdfReader(STROKES).pages[0])
        image_layer(writer, page, sheet(centers(8)))
        page.merge_page(_page(_text(30, 170, 'ASSEMBLY')))
        expected = stroke_dimensions(page, include_bounds=True)
        self.assertEqual(len(expected), 7)
        report = read(writer)
        self.assertEqual(report['method'], 'stroke')
        self.assertEqual(report['items'], expected)
        self.assertTrue(report['sideways'])


def grid(columns=8):
    """Two rows of L and 7 strokes with known ink bounds, independent of fonts."""
    image = Image.new('L', (600, 140), 255)
    draw = ImageDraw.Draw(image)
    for y in (20, 56, 92):
        draw.line((30, y, 30 + columns * 60, y), fill=0)
    for column in range(columns + 1):
        x = 30 + column * 60
        draw.line((x, 20, x, 92), fill=0)
        if column < columns:
            draw.line([(x + 12, 30), (x + 12, 43), (x + 19, 43)], fill=0)
            draw.line([(x + 15, 65), (x + 26, 65), (x + 19, 78)], fill=0)
    return image


class ScanTableTests(unittest.TestCase):
    def test_normal_and_sideways_grid_keep_value_bounds_and_separate_ocr_spans(self):
        for columns, sideways in [(8, False), (9, True)]:
            with self.subTest(columns=columns):
                image = grid(columns)
                if sideways:
                    image = image.transpose(Image.Transpose.ROTATE_270)
                report = {'method': 'scan', 'sideways': False}
                preview_evidence(png(image), report)
                table = report['table']
                self.assertIs(table['sideways'], sideways)
                self.assertFalse(report['sideways'])
                self.assertEqual(len(table['cells']), columns)
                with Image.open(BytesIO(b64decode(table['data']))) as canvas:
                    self.assertEqual(canvas.format, 'PNG')
                    ink = ImageOps.invert(canvas)
                for i, cell in enumerate(table['cells']):
                    left = 45 + 60 * i
                    self.assertEqual(cell['bounds'], {
                        'left': left / 600, 'top': 65 / 140, 'right': (left + 12) / 600, 'bottom': 79 / 140,
                    })
                for key, top in [('header', 25), ('value', 98)]:
                    previous = 0
                    for cell in table['cells']:
                        start, end = (round(p * ink.width) for p in cell[key])
                        self.assertTrue(previous < start < end <= ink.width)
                        self.assertIsNone(ink.crop((previous, top, start, top + 28)).getbbox())
                        self.assertIsNotNone(ink.crop((start, top, end, top + 28)).getbbox())
                        previous = end
                self.assertIsNone(ink.crop((0, 53, ink.width, 98)).getbbox())

    def test_missing_cell_open_grid_unsupported_columns_and_multiple_tables(self):
        missing = grid()
        ImageDraw.Draw(missing).rectangle((40, 61, 70, 83), fill=255)
        opened = grid()
        ImageDraw.Draw(opened).line((30, 21, 30, 91), fill=255)
        double = Image.new('L', (600, 300), 255)
        double.paste(grid())
        double.paste(grid(), (0, 150))
        for image in (missing, opened, grid(7), grid(10), double):
            self.assertIsNone(scan_table(image))

    @unittest.skipUnless(PREVIEWS.is_dir(), 'Local 1202halv previews unavailable')
    def test_original_preview_table_positions_and_existing_hole_evidence(self):
        for name, count, sideways, bounds in [
            ('J41W-16P DN80', 8, True, (784, 1156, 834, 1172)),
            ('Q944F-40C_DN80', 9, False, (936, 1261, 997, 1277)),
        ]:
            with self.subTest(sheet=name):
                node = ElementTree.parse(PREVIEWS / f'pdf-{name}-气泡草稿-P1.svg').find('.//{*}image')
                background = node.attrib['href'].split(',', 1)[1]
                existing = [[{'x': x / 500, 'y': y / 380} for x, y in centers(8)]]
                report = {'method': 'scan', 'holeRings': existing}
                preview_evidence(background, report)
                self.assertEqual(report['holeRings'], existing)
                table = report['table']
                self.assertEqual((len(table['cells']), table['sideways']), (count, sideways))
                last = table['cells'][-1]['bounds']
                actual = (last['left'] * 2047, last['top'] * 1448,
                          last['right'] * 2047, last['bottom'] * 1448)
                for pixel, expected in zip(actual, bounds, strict=True):
                    self.assertAlmostEqual(pixel, expected, delta=1)


class ScanWorkbookTests(unittest.TestCase):
    def test_both_sheets_name_the_scan_and_keep_ocr_manual_and_corrected_readings(self):
        corrected = mark('01', 1, locations=[{'x': .23, 'y': .81}])
        corrected.update(original='1 x Ø1B', text='1 x Ø18')
        manual = {'number': '02', 'id': 'P2-02', 'text': 'L 280', 'original': None,
                  'checked': False, 'references': []}
        raw = workbook(DIGEST, {**request(corrected, manual), 'scanned': True})
        _, _, main = parse(raw)
        _, _, detail = parse(raw, 2)
        for cells in (main, detail):
            self.assertIn('扫描页', value(cells['A1']))
            self.assertEqual([value(cells[k]) for k in ('B2', 'G2', 'B3')], ['法兰.pdf', '2', DIGEST])
        self.assertEqual(value(main['D4']), 'OCR 读数或手动补标')
        self.assertEqual([value(main[k]) for k in ('C5', 'D5', 'E5')], ['1 x Ø18', '1 x Ø1B', '已核对读数'])
        self.assertEqual([value(main[k]) for k in ('C6', 'D6', 'E6')], ['L 280', '手动补标', '待核对'])
        self.assertEqual([value(detail[k]) for k in ('D4', 'N5', 'O5')], ['测点', '0.23', '0.81'])

    def test_standard_exports_and_invalid_scan_flags(self):
        data = request(mark('01', 1))
        for options in ({}, {'scanned': False}):
            _, _, cells = parse(workbook(DIGEST, {**data, **options}))
            self.assertNotIn('扫描页', value(cells['A1']))
            self.assertEqual(value(cells['D4']), '原文或手动补标')
        for flag in (1, 'false', None):
            with self.assertRaisesRegex(ValueError, '扫描页标记'):
                workbook(DIGEST, {**data, 'scanned': flag})


if __name__ == '__main__':
    unittest.main()
