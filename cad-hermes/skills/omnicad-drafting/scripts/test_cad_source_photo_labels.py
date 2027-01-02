"""Regression coverage for small symbols on compressed and deskewed drawings."""

from base64 import b64decode
from hashlib import sha256
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from xml.etree import ElementTree

import numpy as np
from PIL import Image, ImageDraw

from cad_source_balloons import read_page
from cad_source_photo_labels import _diameter, PhotoLabels
from cad_source_scan_labels import scan_labels


def symbol(shape):
    image = Image.new('L', (30, 32), 255)
    draw = ImageDraw.Draw(image)
    if shape == '8':
        draw.ellipse((4, 0, 25, 16), outline=0, width=3)
        draw.ellipse((3, 14, 26, 31), outline=0, width=3)
    elif shape == '4':
        draw.line([(21, 30), (21, 1), (1, 20), (28, 20)], fill=0, width=3)
    else:
        draw.ellipse((3, 5, 26, 26), outline=0, width=3)
        if shape == 'Ø':
            draw.line((6, 31, 23, 0), fill=0, width=3)
    return 1 - np.asarray(image) / 255


def tiny_reading(text):
    ink = np.hstack([symbol(value) for value in text])
    label = Image.fromarray((255 - 255 * ink).astype('uint8'))
    return label.resize((8 * len(text), 9), Image.Resampling.LANCZOS)


class TestPhotoLabels(unittest.TestCase):
    def test_compressed_dimension_requires_one_leading_slashed_circle(self):
        for text in ('Ø84', '848', '080', 'ØØ8'):
            page = Image.new('L', (144, 80), 255)
            page.paste(tiny_reading(text), (60, 22))
            draw = ImageDraw.Draw(page)
            draw.line((12, 34, 132, 34), fill=0)
            for x in (12, 132):
                draw.line((x, 30, x, 69), fill=0)
            encoded = BytesIO()
            page.save(encoded, format='JPEG', quality=28)
            with self.subTest(text=text), Image.open(encoded) as compressed:
                cell, = scan_labels(compressed)['cells']
                if text == 'Ø84':
                    self.assertEqual(cell['diameter'], {'index': 0, 'count': 3})
                else:
                    self.assertNotIn('diameter', cell)

    def test_faint_edge_speckles_do_not_shrink_digits_or_remove_a_prefix(self):
        digits = np.asarray(tiny_reading('848'))
        above = np.pad(digits, ((2, 0), (0, 0)), constant_values=255)
        above[0, 4] = 175
        below = np.pad(digits, ((0, 1), (0, 0)), constant_values=255)
        below[-1, 12:14] = 165
        first, diameter = PhotoLabels.scan_tile(above, 24)
        second, _ = PhotoLabels.scan_tile(below, 24)
        self.assertIsNone(diameter)
        np.testing.assert_array_equal(np.asarray(first), np.asarray(second))
        prefix = np.pad(above, ((0, 0), (5, 0)), constant_values=255)
        prefix[6, :3] = 175
        self.assertIsNone(PhotoLabels.scan_tile(prefix, 24))

    def test_slash_has_two_diagonal_enclosures(self):
        for value in ['0', '4', '8']:
            self.assertIsNone(_diameter([symbol(value), symbol('8')]))
        self.assertEqual(_diameter([symbol('Ø'), symbol('8')]), {'index': 0, 'count': 2})
        self.assertIsNone(_diameter([symbol('Ø'), symbol('8'), symbol('Ø'), symbol('4')]))

    def test_back_projection_keeps_frame_center_for_odd_page(self):
        raw = Image.new('L', (4095, 2761), 255)
        small = raw.copy()
        small.thumbnail((2048, 2048))
        for angle in [-4.5, 3.0]:
            corrected = small.rotate(angle, expand=True)
            corrected.thumbnail((2048, 2048))
            source = PhotoLabels(raw, small, corrected, angle)
            self.assertEqual(source._point(corrected.width / 2, corrected.height / 2), (2047.5, 1380.5))

    def test_tilted_assembly_keeps_diameter_evidence_and_bounds(self):
        path = Path(__file__).resolve().parents[4] / '.codex/1202halv-孔位示例-8MLpcy/pdf-Q944F-40C DN80总装图-气泡草稿-P1.svg'
        if not path.exists():
            self.skipTest('Local assembly sample unavailable')
        image = ElementTree.parse(path).find('./{*}image')
        data = b64decode(image.attrib['href'].split(',', 1)[1])
        with TemporaryDirectory() as folder, Image.open(BytesIO(data)) as page:
            photo = Path(folder) / '总装.jpg'
            tilted = page.convert('L').rotate(2.5, Image.Resampling.BICUBIC, expand=True, fillcolor=255)
            tilted.save(photo, quality=93)
            digest = sha256(photo.read_bytes()).hexdigest()
            result = read_page(photo, digest, 1)
            with self.assertRaises(ValueError):
                read_page(photo, digest, 2)
        self.assertAlmostEqual(result['photo']['deskew'], -2.5, delta=.06)
        cells = result['labels']['cells']
        self.assertEqual(len(cells), 12)
        self.assertCountEqual([c['diameter']['index'] for c in cells if 'diameter' in c], [0, 0, 0, 0, 2])
        for cell in cells:
            box = cell['bounds']
            self.assertTrue(0 <= box['left'] < box['right'] <= 1)
            self.assertTrue(0 <= box['top'] < box['bottom'] <= 1)
