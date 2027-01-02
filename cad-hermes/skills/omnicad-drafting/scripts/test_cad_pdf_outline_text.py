"""Check outline runs independently of dimension selection or CAD sidecars."""

from io import BytesIO
import os
from pathlib import Path
import unittest
from unittest.mock import patch

import ezdxf
from matplotlib import get_data_path, rc_context
from pypdf import PageObject, PdfReader, PdfWriter
from pypdf.generic import (ArrayObject, DecodedStreamObject, DictionaryObject, FloatObject,
                           NameObject, RectangleObject, TextStringObject)

from cad_pdf import render_pdf
from cad_pdf_outline_text import outline_text


_FONT = Path(get_data_path()) / 'fonts' / 'ttf' / 'DejaVuSans.ttf'
_SAMPLES = Path(__file__).resolve().parents[3] / '.codex'


def plotted(text, angle=0, font=_FONT):
    doc = ezdxf.new()
    doc.styles.get('Standard').dxf.font = font.name
    doc.modelspace().add_text(text, height=3, rotation=angle, dxfattribs={
        'insert': (20, 20), 'width': 0.82,
    })
    output = BytesIO()
    with rc_context({'savefig.format': 'pdf'}):
        render_pdf(doc, output, (font, font), (0, 0, 100, 80))
    return PdfReader(output).pages[0]


def commands(page, data):
    stream = DecodedStreamObject()
    stream.set_data(data)
    page[NameObject('/Contents')] = stream


@patch.dict(os.environ, HALV_CAD_CHINESE_FONT=str(_FONT))
class OutlineTextTests(unittest.TestCase):
    def test_rotated_run_uses_uncropped_page_coordinates(self):
        page = PdfWriter().add_page(plotted('G7  6×Ø13.75', 31.5))
        label, = outline_text(page)
        self.assertEqual(set(label), {'text', 'angle', 'box'})
        self.assertEqual((label['text'], label['angle']), ('G7  6×Ø13.75', 31.5))
        self.assertIsInstance(label['box'], tuple)
        left, bottom, right, top = label['box']
        self.assertTrue(45 < left < 65 < right and 50 < bottom < 65 < top)
        page.cropbox = RectangleObject((25, 15, 250, 200))
        page.rotate(90)
        self.assertEqual(outline_text(page), [label])
        page.add_transformation((1, 0, 0, 1, 12, -7))
        shifted, = outline_text(page)
        for actual, expected in zip(shifted['box'], (left + 12, bottom - 7, right + 12, top - 7)):
            self.assertAlmostEqual(actual, expected, places=5)
        page.cropbox = RectangleObject((left + 13, 15, 250, 200))
        self.assertEqual(outline_text(page), [])

    def test_unrecognized_contour_invalidates_the_whole_fill(self):
        page = plotted('PCD Ø72.6')
        self.assertEqual([item['text'] for item in outline_text(page)], ['PCD Ø72.6'])
        data = page.get_contents().get_data()
        for extra in (b'30 10 m 32 10 l 31 12 l h f', b'S', b'n'):
            with self.subTest(extra=extra):
                commands(page, data.replace(b'\nf\n', b'\n' + extra + b'\n'))
                self.assertEqual(outline_text(page), [])

    def test_unsupported_font_and_blank_page(self):
        self.assertEqual(outline_text(plotted('Ø59.7', font=_FONT.with_name('DejaVuSerif.ttf'))), [])
        self.assertEqual(outline_text(PageObject.create_blank_page(width=10, height=10)), [])

    def test_unrecognized_format_does_not_load_fonts_for_oversized_paths(self):
        page = PageObject.create_blank_page(width=200, height=100)
        commands(page, b'10 10 m ' + b'20 20 l ' * 9000 + b'f')
        with patch('cad_pdf_outline_text._alphabets') as build:
            self.assertEqual(outline_text(page), [])
            build.assert_not_called()

    def test_invisible_fill_and_partial_clipping_restore_at_graphics_pop(self):
        page = plotted('A7')
        label, = outline_text(page)
        data = page.get_contents().get_data()
        page['/Resources']['/ExtGState'][NameObject('/Invisible')] = DictionaryObject({
            NameObject('/ca'): FloatObject(0),
        })
        for prefix in (b'0 0 60 100 re W n', b'0 0 60 100 re W* n'):
            commands(page, b'q ' + prefix + b'\n' + data + b'\nQ\n' + data)
            self.assertEqual(outline_text(page), [label])
        transparent = data.replace(b'\nf\n', b'\n/Invisible gs f\n')
        commands(page, b'q\n' + transparent + b'\nQ\n' + data)
        self.assertEqual(outline_text(page), [label])

    def test_hidden_layer_suppresses_nested_fill_only_and_combined_paints(self):
        writer = PdfWriter()
        page = writer.add_page(plotted('G8'))
        data = page.get_contents().get_data()
        group = writer._add_object(DictionaryObject({
            NameObject('/Type'): NameObject('/OCG'), NameObject('/Name'): TextStringObject('Test'),
        }))
        page['/Resources'][NameObject('/Properties')] = DictionaryObject({NameObject('/L'): group})
        defaults = DictionaryObject({NameObject('/OFF'): ArrayObject([group])})
        writer.root_object[NameObject('/OCProperties')] = DictionaryObject({
            NameObject('/OCGs'): ArrayObject([group]), NameObject('/D'): defaults,
        })
        for paint in (b'f', b'f*', b'B', b'B*'):
            with self.subTest(paint=paint):
                filled = data.replace(b'\nf\n', b'\n' + paint + b'\n')
                commands(page, b'/OC /L BDC /Span BMC\n' + filled + b'\nEMC EMC\n' + data)
                self.assertEqual([item['text'] for item in outline_text(page)], ['G8'])
        defaults[NameObject('/OFF')] = ArrayObject()
        self.assertEqual(len(outline_text(page)), 2)

    def test_resource_limits_reject_incomplete_matches(self):
        page = plotted('Ø89.125')
        self.assertEqual(len(outline_text(page)), 1)
        for limit in ('_MAX_BYTES', '_MAX_OPERATIONS', '_MAX_PATHS', '_MAX_FILLS', '_MAX_POINTS', '_MAX_RUN'):
            with self.subTest(limit=limit), patch('cad_pdf_outline_text.' + limit, 1):
                self.assertEqual(outline_text(page), [])


class AttachmentTests(unittest.TestCase):
    def labels(self, name, count):
        paths = list((_SAMPLES / ('HALV-CAD-' + name)).glob('*.pdf'))
        if not paths:
            self.skipTest('Local CAD attachment missing: ' + name)
        page = PdfReader(paths[0]).pages[0]
        self.assertFalse(page.extract_text().strip())
        labels = outline_text(page)
        self.assertEqual(len(labels), count)
        return [(item['text'], item['angle']) for item in labels]

    def test_flange_diameters_tolerance_and_datum_order(self):
        for name, tolerance, datums in (
            ('qe2Aje', 'Ø0.1', 'AB'), ('JKHJx7', 'Ø0.08', 'AB'), ('hRpdif', 'Ø0.08', 'BA'),
        ):
            with self.subTest(name=name):
                labels = self.labels(name, 17)
                self.assertIn(('24', 90), labels)
                self.assertEqual([text for text, _ in labels], [
                    'A', 'A', 'A-A', '正面', '背面', 'Ø200', 'Ø100', 'PCD', 'Ø150', '4×Ø18',
                    '24', tolerance, *datums, 'G1  4 孔', *datums,
                ])

    def test_three_hole_groups_keep_repeated_pitch_and_angled_text(self):
        labels = self.labels('iSSDIL', 35)
        for text in ('PCD', 'Ø150'):
            self.assertEqual(labels.count((text, 90)), 2)
            self.assertIn((text, 0), labels)
        for text in ('4×Ø18', '1×Ø8', '2×Ø12', '0.02', 'Ø0.05', 'A', 'B', 'C',
                     'G2 首孔 45°（+X 起算）逆时针排孔', '分度圆 Ø150，首孔 135°，逆时针均布'):
            self.assertIn((text, 0), labels)
        self.assertIn(('45°', 292.5), labels)
        self.assertIn(('135°', 337.5), labels)

    def test_stem_fit_reference_and_radius(self):
        for name, count, diameter, length in (
            ('UXH97M', 9, 'Ø42', '(190)'), ('yRxCLC', 29, 'Ø40', '(180)'),
        ):
            with self.subTest(name=name):
                labels = self.labels(name, count)
                self.assertIn((diameter, 90), labels)
                self.assertIn(('k6', 90), labels)
                self.assertIn((length, 0), labels)
                if name == 'yRxCLC':
                    self.assertIn(('(R4.5005)', 287.714), labels)
                    self.assertIn(('M8×1.25-6H 右旋', 0), labels)
                    self.assertIn(('轴段 2 · 轴向长圆键槽', 0), labels)

    def test_countersink_note_and_included_angle(self):
        labels = self.labels('QDP78y', 16)
        for text in ('5×Ø8', 'Ø12.8', '5×正面锥形沉孔 Ø12.8×82.5°', '82.5°'):
            self.assertIn((text, 0), labels)


if __name__ == '__main__':
    unittest.main()
