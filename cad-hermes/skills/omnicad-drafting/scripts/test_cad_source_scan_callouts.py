"""Mechanical callouts in independent views on the same raster page."""

from base64 import b64decode
from io import BytesIO
import unittest

import numpy as np
from PIL import Image, ImageDraw

from cad_source_scan_labels import scan_labels
from cad_source_scan_linear import _value_shape
from test_cad_source_photo_labels import symbol


def glyph(char: str) -> Image.Image:
    if char in 'Ø80':
        return Image.fromarray((255 - 255 * symbol(char)).astype('uint8'))
    image = Image.new('L', (30, 32), 255)
    draw = ImageDraw.Draw(image)
    if char == 'Φ':
        draw.ellipse((2, 5, 27, 26), outline=0, width=3)
        draw.line((15, 0, 15, 31), fill=0, width=3)
    elif char == 'φ':
        draw.ellipse((2, 0, 27, 22), outline=0, width=3)
        draw.line((15, 0, 15, 31), fill=0, width=3)
        draw.line((13, 0, 13, 3), fill=255)
    elif char == 'ϕ':
        draw.ellipse((6, 8, 23, 23), outline=0, width=2)
        draw.line((15, 0, 15, 31), fill=0, width=2)
    elif char == '×':
        draw.line((5, 6, 24, 25), fill=0, width=3)
        draw.line((5, 25, 24, 6), fill=0, width=3)
    elif char == '-':
        draw.line((6, 16, 23, 16), fill=0, width=3)
    elif char == '1':
        draw.line([(7, 7), (15, 0), (15, 31)], fill=0, width=3)
    else:
        raise ValueError(char)
    return image


def view(text: str) -> Image.Image:
    page = Image.new('L', (240, 90), 255)
    for i, char in enumerate(text):
        page.paste(glyph(char), (120 - 15 * len(text) + i * 30, 10))
    draw = ImageDraw.Draw(page)
    draw.line((6, 45, 234, 45), fill=0)
    for x in (6, 234):
        draw.line((x, 41, x, 80), fill=0)
    return page


class ScanCalloutTests(unittest.TestCase):
    def test_count_separator_and_value_survive_symbol_extraction(self):
        for text, index in [('8×Ø18', 2), ('8-Ø18', 2), ('18×Φ18', 3), ('Φ18', 0),
                            ('8×φ18', 2), ('φ18', 0), ('8×ϕ18', 2), ('ϕ18', 0)]:
            with self.subTest(text=text):
                result = scan_labels(view(text))
                cell, = result['cells']
                self.assertEqual(cell['diameter'], {'index': index, 'count': len(text)})
                with Image.open(BytesIO(b64decode(result['data']))) as strip:
                    ink = (np.asarray(strip) < 190).any(axis=0)
                self.assertEqual(np.count_nonzero(np.diff(np.pad(ink, 1))), 2 * (len(text) - 1))

    def test_two_views_keep_independent_bounds_and_slots(self):
        page = Image.new('L', (360, 240), 255)
        page.paste(view('8×Ø18'), (0, 0))
        page.paste(view('8×Φ18').transpose(Image.Transpose.ROTATE_90), (260, 0))
        before = page.tobytes()
        left, right = sorted(scan_labels(page)['cells'], key=lambda cell: cell['bounds']['left'])
        self.assertLess(left['bounds']['right'], right['bounds']['left'])
        self.assertNotEqual(left['slot'], right['slot'])
        for cell in (left, right):
            self.assertEqual(cell['diameter'], {'index': 2, 'count': 5})
        self.assertEqual(page.tobytes(), before)

    def test_no_diameter_inferred_from_digits_or_multiple_symbols(self):
        for text in ('8×018', '8×18', '8018', 'ØØ18', 'Ø18×Ø18'):
            with self.subTest(text=text):
                cell, = scan_labels(view(text))['cells']
                self.assertNotIn('diameter', cell)

    def test_faint_count_cannot_be_dropped_before_a_strong_diameter(self):
        pixels = np.array(view('8×Ø18'))
        pixels[10:42, 45:105] = np.maximum(pixels[10:42, 45:105], 160)
        cell, = scan_labels(Image.fromarray(pixels))['cells']
        self.assertNotIn('diameter', cell)

    def test_trailing_four_has_a_crossbar_beyond_its_stem(self):
        prefix = np.asarray(view('8×Ø1').crop((60, 10, 180, 42)).resize((45, 12))) < 190
        four = Image.new('L', (8, 12), 255)
        draw = ImageDraw.Draw(four)
        draw.line([(5, 11), (5, 0), (0, 8), (7, 8)], fill=0)
        self.assertTrue(_value_shape(np.hstack((prefix, np.asarray(four) < 190))))
        letter = Image.new('L', (8, 12), 255)
        draw = ImageDraw.Draw(letter)
        draw.ellipse((0, 4, 7, 11), outline=0, width=2)
        draw.line((7, 0, 7, 11), fill=0)
        self.assertFalse(_value_shape(np.hstack((prefix, np.asarray(letter) < 190))))
