"""Test outline geometry independently of the fonts installed on this computer."""

from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from pypdf import PdfWriter
from pypdf.generic import DecodedStreamObject, NameObject, RectangleObject

from cad_source_balloons import read_page


_SHAFT = b"""
20 50 m 25 49 l 25 51 l h f
180 50 m 175 49 l 175 51 l h f
25 50 m 175 50 l S
"""
_FRAME = b"""
30 20 70 10 re S
40 20 m 40 30 l 80 20 m 80 30 l 90 20 m 90 30 l S
37.5 25 m 37.5 26.38 36.38 27.5 35 27.5 c
33.62 27.5 32.5 26.38 32.5 25 c 32.5 23.62 33.62 22.5 35 22.5 c
36.38 22.5 37.5 23.62 37.5 25 c h S
31 25 m 39 25 l S
35 21 m 35 29 l S
"""
_FLATNESS = b"""
30 20 40 10 re S
40 20 m 40 30 l S
31 23 m 37 23 l 39 27 l 33 27 l h S
"""


def label(text, box, angle=0):
    return {'text': text, 'box': box, 'angle': angle}


def sheet(geometry, labels, rotation=0):
    writer = PdfWriter()
    page = writer.add_blank_page(width=220, height=120)
    page.cropbox = RectangleObject([10, 10, 210, 110])
    page.rotate(rotation)
    stream = DecodedStreamObject()
    stream.set_data(b'11 11 1 1 re f\n' + geometry)
    page[NameObject('/Contents')] = writer._add_object(stream)
    with TemporaryDirectory() as directory, patch('cad_pdf_outline_text.outline_text', return_value=labels):
        path = Path(directory) / 'drawing.pdf'
        writer.write(path)
        return read_page(path, sha256(path.read_bytes()).hexdigest(), 1)


class OutlineDimensions(unittest.TestCase):
    def test_prefix_and_diameter_share_rotated_crop_bounds(self):
        labels = [label('Ø150', (98, 51, 118, 57)), label('PCD', (80, 51, 95, 57)),
                  label('4', (79, 80, 83, 86)), label('45°', (80, 51, 91, 57))]
        result = sheet(_SHAFT, labels, 90)
        self.assertFalse(result['incomplete'])
        item, = result['items']
        self.assertEqual('PCD Ø150', item['text'])
        self.assertAlmostEqual(.44, item['x'])
        self.assertAlmostEqual(.445, item['y'])
        self.assertAlmostEqual(.35, item['bounds']['top'])
        self.assertAlmostEqual(.54, item['bounds']['bottom'])

    def test_two_vertical_pitches_are_distinct(self):
        geometry = b'q 0 .5 -.5 0 75 10 cm\n' + _SHAFT + b'Q\n'
        labels = [label('PCD', (46, 50, 49, 59), 90), label('Ø150', (46, 60, 49, 70), 90)]
        result = sheet(geometry + geometry.replace(b'75 10 cm', b'95 10 cm'),
                       labels + [label('PCD', (66, 50, 69, 59), 90), label('Ø150', (66, 60, 69, 70), 90)])
        a, b = result['items']
        self.assertEqual(('PCD Ø150', 'PCD Ø150'), (a['text'], b['text']))
        self.assertAlmostEqual(.1, abs(a['x'] - b['x']))

    def test_fit_and_reference_keep_original_text(self):
        for labels, expected in [
            ([label('Ø40', (87, 51, 102, 57)), label('k6', (104, 51, 113, 57))], 'Ø40 k6'),
            ([label('(180)', (87, 51, 113, 57))], '(180)'),
        ]:
            item, = sheet(_SHAFT, labels)['items']
            self.assertEqual(expected, item['text'])

    def test_ambiguous_readings_and_unpaired_lines_are_not_dimensions(self):
        labels = [label('Ø20', (90, 51, 110, 57)), label('Ø30', (90, 51, 110, 57))]
        result = sheet(_SHAFT, labels)
        self.assertTrue(result['incomplete'])
        self.assertEqual([], result['items'])
        self.assertEqual([], sheet(b'25 50 m 175 50 l S', labels[:1])['items'])

    def test_oversized_reading_is_flagged_before_reaching_desktop(self):
        result = sheet(_SHAFT, [label('Ø' + '8' * 160, (90, 51, 110, 57))])
        self.assertTrue(result['incomplete'])
        self.assertEqual([], result['items'])

    def test_datum_order_comes_from_cells_and_box_covers_symbol(self):
        labels = [label('A', (93, 22, 97, 28)), label('Ø0.08', (50, 22, 70, 28)),
                  label('B', (83, 22, 87, 28))]
        item, = sheet(_FRAME, labels)['items']
        self.assertEqual('位置度 Ø0.08 B A', item['text'])
        self.assertAlmostEqual(.25, item['x'])
        self.assertAlmostEqual(.1, item['bounds']['left'])
        self.assertAlmostEqual(.45, item['bounds']['right'])
        for geometry, values in [(_FRAME, labels[1:]), (_FRAME.replace(b'35 21 m 35 29 l S', b''), labels),
                                 (_FRAME, [*labels[:2], label('A', (83, 22, 87, 28))])]:
            result = sheet(geometry, values)
            self.assertEqual([], result['items'])
            self.assertTrue(result['incomplete'])

    def test_flatness_requires_symbol_and_separate_cell(self):
        labels = [label('0.02', (48, 22, 62, 28))]
        item, = sheet(_FLATNESS, labels)['items']
        self.assertEqual('平面度 0.02', item['text'])
        self.assertEqual([], sheet(_FLATNESS.split(b'31 23')[0], labels)['items'])

    def test_radius_requires_aligned_arrow_and_stem(self):
        geometry = b'20 50 m 25 49 l 25 51 l h f 25 50 m 65 50 l S'
        values = [label('(R4.5)', (70, 47, 99, 53)), label('R7', (70, 70, 85, 76))]
        item, = sheet(geometry, values)['items']
        self.assertEqual('(R4.5)', item['text'])
        self.assertEqual([], sheet(geometry.split(b'h f')[0] + b'h f', values)['items'])
