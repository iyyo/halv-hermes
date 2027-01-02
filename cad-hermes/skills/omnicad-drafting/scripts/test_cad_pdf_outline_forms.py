"""Render and read self-contained nested PDF fixtures in memory."""

from io import BytesIO
from hashlib import sha256
import os
from pathlib import Path
from shutil import which
import subprocess
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from PIL import Image, ImageChops
from pypdf import PdfReader, PdfWriter
from pypdf.generic import (ArrayObject, DecodedStreamObject, DictionaryObject, FloatObject,
                           NameObject, RectangleObject)

from cad_pdf_outline_dimensions import outline_dimensions
from cad_pdf_evidence import pdf_evidence
from cad_pdf_outline_forms import flattened_page
from cad_pdf_outline_text import outline_text
from cad_source_balloons import read_page
from test_cad_pdf_outline_text import _FONT, plotted


def _stream(data):
    stream = DecodedStreamObject()
    stream.set_data(data)
    return stream


def _resources(**objects):
    names = DictionaryObject({NameObject('/' + name): obj for name, obj in objects.items()})
    return DictionaryObject({NameObject('/XObject'): names})


def _form(writer, data, box=(0, 0, 160, 100), matrix=(1, 0, 0, 1, 0, 0), resources=None):
    obj = _stream(data)
    obj.update({
        NameObject('/Type'): NameObject('/XObject'), NameObject('/Subtype'): NameObject('/Form'),
        NameObject('/BBox'): RectangleObject(box), NameObject('/Matrix'): ArrayObject(map(FloatObject, matrix)),
    })
    if resources is not None:
        obj[NameObject('/Resources')] = resources
    return writer._add_object(obj)


def _page(writer, data, **objects):
    page = writer.add_blank_page(width=240, height=200)
    page[NameObject('/Resources')] = _resources(**objects)
    page[NameObject('/Contents')] = writer._add_object(_stream(data))
    return page


def _bytes(writer):
    buf = BytesIO()
    writer.write(buf)
    return buf.getvalue()


def _render(page):
    writer = PdfWriter()
    writer.add_page(page)
    result = subprocess.run(['pdftoppm', '-singlefile', '-r', '144', '-'], input=_bytes(writer),
                            capture_output=True, check=True, timeout=20)
    return Image.open(BytesIO(result.stdout)).convert('RGB')


def _nested(label, box):
    writer = PdfWriter()
    shaft = (b'\n0 g 0 G 20 54 m 25 53 l 25 55 l h f 120 54 m 115 53 l 115 55 l h f '
             b'25 54 m 115 54 l S')
    # Matplotlib leaves the background's transparent stroke active after the text.
    data = b'q\n' + label.get_contents().get_data() + b'\nQ\n' + shaft
    inner = _form(writer, data, box, (1, 0, 0, 1, 5, 6), label['/Resources'].clone(writer))
    outer = _form(writer, b'q 1 0 0 1 8 3 cm /Part Do Q', (0, 0, 150, 90),
                  (0, 1, -1, 0, 140, 0), _resources(Part=inner))
    _page(writer, b'q 1 0 0 1 20 10 cm /Part Do Q', Part=outer)
    return PdfReader(BytesIO(_bytes(writer))).pages[0]


class FormTests(unittest.TestCase):
    @patch.dict(os.environ, HALV_CAD_CHINESE_FONT=str(_FONT))
    def test_attachment_reads_only_visible_dimensions_inside_forms(self):
        label = plotted('37.5')
        with TemporaryDirectory() as folder:
            path = Path(folder) / 'nested.pdf'
            for right, expected in [(140, ['37.5']), (2, [])]:
                writer = PdfWriter()
                writer.add_page(_nested(label, (0, 0, right, 100)))
                raw = _bytes(writer)
                path.write_bytes(raw)
                report = read_page(path, sha256(raw).hexdigest(), 1)
                self.assertEqual([item['text'] for item in report['items']], expected)
                candidates, title = pdf_evidence(path, [37.5], report={})
                self.assertEqual(title.page_text, [False])
                self.assertEqual([item['text'] for item in candidates], expected)
                if expected:
                    item, = report['items']
                    self.assertEqual(candidates, [{'text': '37.5', 'value': 37.5, 'page': 1,
                                                   'originRatio': [item['x'], item['y']], 'outline': True}])
                self.assertEqual(pdf_evidence(path, [375], report={})[0], [])

    def test_unused_resources_and_non_form_paints_keep_page_identity(self):
        writer = PdfWriter()
        page = writer.add_blank_page(width=100, height=100)
        self.assertIs(flattened_page(page), page)
        unused = _form(writer, b'/Missing Do')
        image = _stream(b'\x00')
        image[NameObject('/Subtype')] = NameObject('/Image')
        for data in (b'0 0 5 6 re f', b'/Photo Do'):
            page = _page(writer, data, Hidden=unused, Photo=writer._add_object(image))
            self.assertIs(flattened_page(page), page)

    def test_each_invocation_has_its_own_transform_and_graphics_state(self):
        writer = PdfWriter()
        leaf = _form(writer, b'2 3 m 12 3 l S')
        outer = _form(writer, b'/Leaf Do', matrix=(2, 0, 0, 2, 4, 3))
        page = _page(writer, b'/Part Do q 1 0 0 1 30 0 cm /Part Do Q 10 20 m 60 20 l S',
                     Part=outer, Leaf=leaf)
        original = _bytes(writer)
        flat = flattened_page(page)
        self.assertIsNot(flat, page)
        self.assertEqual(_bytes(writer), original)
        self.assertEqual(outer.get_object().get_data(), b'/Leaf Do')
        self.assertNotIn('/XObject', flat['/Resources'])
        self.assertNotIn(b'Do', [op for _, op in flat.get_contents().operations])
        from cad_pdf_outline_frames import outline_geometry
        lines = outline_geometry(flat, flat.get_contents().operations, {})[2]
        self.assertEqual([(tuple(a), tuple(b)) for a, b in lines], [
            ((8, 9), (28, 9)), ((38, 9), (58, 9)), ((10, 20), (60, 20)),
        ])

    @patch.dict(os.environ, HALV_CAD_CHINESE_FONT=str(_FONT))
    def test_real_outline_dimensions_under_nested_rotation_and_clipping(self):
        label = plotted('37.5')
        item, = outline_text(label)
        left, bottom, right, top = item['box']
        page = _nested(label, (0, 0, 140, 100))
        flat = flattened_page(page)
        run, = outline_text(flat)
        self.assertEqual((run['text'], run['angle']), ('37.5', 90))
        for actual, expected in zip(run['box'], (151 - top, 23 + left, 151 - bottom, 23 + right)):
            self.assertAlmostEqual(actual, expected, places=5)
        result, = outline_dimensions(flat, flat.get_contents(), {})
        self.assertEqual(result['text'], '37.5')
        self.assertAlmostEqual(result['x'], (151 - (bottom + top) / 2) / 240)
        self.assertAlmostEqual(result['y'], 1 - (23 + (left + right) / 2) / 200)
        clipped = flattened_page(_nested(label, (0, 0, (left + right) / 2, 100)))
        self.assertEqual(outline_text(clipped), [])
        self.assertEqual(outline_dimensions(clipped, clipped.get_contents(), {}), [])

    @unittest.skipUnless(which('pdftoppm'), 'Poppler required for independent raster comparison')
    def test_rendered_pixels_match_for_nested_box_and_parent_clip(self):
        writer = PdfWriter()
        inner = _form(writer, b'1 0 0 rg -10 -10 100 100 re f', (5, 8, 35, 45), (2, 0, 0, 1, 3, 4))
        outer = _form(writer, b'5 5 80 75 re W* n /Tile Do', (0, 0, 65, 60),
                      (0, 1, -1, 0, 90, 10), _resources(Tile=inner))
        page = _page(writer, b'q 50 10 100 100 re W n /Tile Do Q 0 0 1 rg 10 10 5 5 re f', Tile=outer)
        original = _render(page)
        painted = _render(flattened_page(page))
        self.assertIsNone(ImageChops.difference(original, painted).getbbox())
        self.assertEqual(painted.getpixel((120, 300)), (255, 0, 0))
        self.assertEqual(painted.getpixel((90, 300)), (255, 255, 255))
        self.assertEqual(painted.getpixel((120, 240)), (255, 255, 255))
        self.assertEqual(painted.getpixel((24, 376)), (0, 0, 255))

    def test_scoped_graphics_state_names_never_overwrite_each_other(self):
        writer = PdfWriter()
        forms = {}
        for name, width in [('Left', 2), ('Right', 4)]:
            style = DictionaryObject({NameObject('/LW'): FloatObject(width)})
            states = DictionaryObject({NameObject('/GS'): style})
            resources = DictionaryObject({NameObject('/ExtGState'): states})
            forms[name] = _form(writer, b'/GS gs 2 2 m 5 5 l S', resources=resources)
        flat = flattened_page(_page(writer, b'/Left Do /Right Do', **forms))
        states = flat['/Resources']['/ExtGState']
        widths = [states[args[0]]['/LW'] for args, op in flat.get_contents().operations if op == b'gs']
        self.assertEqual(widths, [2, 4])

    def test_recursive_missing_and_over_budget_forms_return_no_partial_evidence(self):
        writer = PdfWriter()
        leaf = _form(writer, b'1 1 2 3 re f')
        cycle = _form(writer, b'/B Do')
        child = _form(writer, b'/A Do')
        self.assertIsNone(flattened_page(_page(writer, b'/A Do', A=cycle, B=child)))
        self.assertIsNone(flattened_page(_page(writer, b'/A Do /Missing Do', A=leaf)))
        page = _page(writer, b'/A Do /A Do', A=leaf)
        for key, limit in (('_MAX_DEPTH', 0), ('_MAX_FORMS', 1), ('_MAX_BYTES', 30),
                           ('_MAX_OPERATIONS', 10), ('_MAX_PATHS', 3)):
            with self.subTest(key=key), patch('cad_pdf_outline_forms.' + key, limit):
                self.assertIsNone(flattened_page(page))

    def test_rejects_uncertain_visibility_transforms_and_external_references(self):
        writer = PdfWriter()
        for key in ('/Group', '/OC', '/Ref', '/F'):
            obj = _form(writer, b'1 2 3 4 re f')
            obj.get_object()[NameObject(key)] = DictionaryObject()
            self.assertIsNone(flattened_page(_page(writer, b'/X Do', X=obj)))
        for data in (b'Q', b'q', b'/OC /Hidden BDC /X Do EMC', b'1 2 m 4 6 l 5 3 l h W n'):
            obj = _form(writer, data)
            self.assertIsNone(flattened_page(_page(writer, b'/X Do', X=obj)))
        obj = _form(writer, b'10 10 10 10 re f')
        for matrix in (b'1 0 0 0 0 0 cm', b'1 .3 0 1 0 0 cm'):
            self.assertIsNone(flattened_page(_page(writer, matrix + b' /X Do', X=obj)))

    def test_inherited_invisibility_and_soft_masks_fail_closed(self):
        writer = PdfWriter()
        for key, value, paint in (('/ca', FloatObject(0), b'f'), ('/CA', FloatObject(0), b'S'),
                                  ('/SMask', DictionaryObject(), b'f')):
            leaf = _form(writer, b'5 5 10 10 re ' + paint)
            page = _page(writer, b'q /Hidden gs /X Do Q', X=leaf)
            style = DictionaryObject({NameObject(key): value})
            page['/Resources'][NameObject('/ExtGState')] = DictionaryObject({NameObject('/Hidden'): style})
            self.assertIsNone(flattened_page(page))


if __name__ == '__main__':
    unittest.main()
