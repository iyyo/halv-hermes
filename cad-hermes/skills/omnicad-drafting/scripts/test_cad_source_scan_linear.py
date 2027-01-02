"""Raster dimension-line candidates and original 1202halv preview coordinates."""

from base64 import b64decode
from io import BytesIO
from pathlib import Path
import unittest
from xml.etree import ElementTree

import numpy as np
from PIL import Image, ImageDraw

from cad_source_scan_labels import scan_labels
from cad_source_scan_linear import scan_linear_regions


def pixel_regions(page):
    results = []
    for region in scan_linear_regions(page):
        bounds = tuple(round(region[key] * size) for key, size in zip(
            ('left', 'top', 'right', 'bottom'), page.size * 2, strict=True))
        results.append((*bounds, region['turns']))
    return results


def dimension(value='280', extensions=2):
    page = Image.new('L', (144, 80), 255)
    draw = ImageDraw.Draw(page)
    draw.text((72, 31), value, fill=0, anchor='mb', font_size=18)
    letters = page.point(lambda p: 255 if p < 190 else 0).getbbox()
    draw.line((12, 34, 132, 34), fill=0)
    for x in (12, 132)[:extensions]:
        draw.line((x, 30, x, 69), fill=0)
    return page, letters


class ScanLinearTests(unittest.TestCase):
    def test_tight_crop_and_inverse_rotation_on_all_four_sides(self):
        source, box = dimension()
        expected = np.asarray(source.crop(box))
        for turns in range(4):
            with self.subTest(turns=turns):
                page = Image.fromarray(np.rot90(np.asarray(source), -turns))
                before = page.tobytes()
                region, = pixel_regions(page)
                self.assertEqual(region[4], turns)
                crop = np.asarray(page.crop(region[:4]))
                np.testing.assert_array_equal(np.rot90(crop, turns), expected)
                self.assertEqual(page.tobytes(), before)

    def test_two_distinct_measurements_can_have_the_same_value(self):
        tile, box = dimension('140')
        page = Image.new('L', (288, 80), 255)
        page.paste(tile)
        page.paste(tile, (144, 0))
        x1, y1, x2, y2 = box
        self.assertCountEqual(pixel_regions(page), [
            (*box, 0), (x1 + 144, y1, x2 + 144, y2, 0),
        ])

    def test_rotated_prefix_spacing_keeps_original_bounds_and_digit_spacing(self):
        source, box = dimension('D1   68')
        x1, y1, x2, y2 = box
        # Faint shaft bleed in the space between the field and the value.
        ImageDraw.Draw(source).point(((x1 + x2) // 2, y2 - 1), fill=205)
        page = source.transpose(Image.Transpose.ROTATE_90)
        report = scan_labels(page)
        cell, = report['cells']
        self.assertEqual(cell['bounds'], {
            'left': y1 / page.width, 'right': y2 / page.width,
            'top': (page.height - x2) / page.height, 'bottom': (page.height - x1) / page.height,
        })
        with Image.open(BytesIO(b64decode(report['data']))) as canvas:
            pixels = np.asarray(canvas)
        columns = np.flatnonzero((pixels < 190).any(axis=0))
        gaps = np.diff(columns) - 1
        prefix, word, digits = gaps[gaps > 0]
        self.assertLess(digits, prefix)
        self.assertGreaterEqual(prefix, 10)
        self.assertGreater(word, prefix)
        split = gaps.argmax()
        self.assertTrue((pixels[:, columns[split] + 3:columns[split + 1] - 2] == 255).all())

    def test_arrow_tips_can_touch_the_bottom_row_but_a_clipped_stem_is_rejected(self):
        original, box = dimension('b  48')
        page = Image.new('L', original.size, 255)
        page.paste(original.crop(box), box)
        x1, y1, x2, bottom = box
        left, right = x1 - 6, x2 + 5
        draw = ImageDraw.Draw(page)
        draw.line((left, bottom, right, bottom), fill=0)
        for x in (left, right):
            draw.line((x, bottom - 4, x, 69), fill=0)
        draw.line((left + 1, bottom - 1, x1 + 1, bottom - 1), fill=160)
        draw.line((right - 1, bottom - 1, x2 - 3, bottom - 1), fill=160)
        self.assertEqual(pixel_regions(page), [(*box, 0)])
        draw.line((left + 3, y1, left + 3, bottom - 1), fill=0)
        self.assertEqual(pixel_regions(page), [])

    def test_underlines_leaders_and_unvalued_symbols(self):
        for value, count in [('21', 0), ('18', 1), ('D', 2), ('L2', 2), ('', 2)]:
            with self.subTest(value=value):
                page, _ = dimension(value, count)
                self.assertEqual(scan_linear_regions(page), [])

    def test_frame_and_repeated_table_rows(self):
        page = Image.new('L', (500, 360), 255)
        draw = ImageDraw.Draw(page)
        draw.rectangle((5, 5, 495, 355), outline=0, width=2)
        for x in (45, 245, 445):
            draw.line((x, 30, x, 330), fill=0)
        for y in range(30, 331, 30):
            draw.line((45, y, 445, y), fill=0)
            draw.text((145, y - 3), '160', anchor='mb', fill=0, font_size=16)
            draw.text((345, y - 3), '132', anchor='mb', fill=0, font_size=16)
        self.assertEqual(scan_linear_regions(page), [])

    def test_budget_and_unsupported_pages(self):
        tile, _ = dimension()
        page = Image.fromarray(np.tile(np.asarray(tile), (11, 12)))
        self.assertEqual(len(set(pixel_regions(page))), 128)
        for image in (Image.new('L', (500, 300), 255), Image.new('L', (20, 30)),
                      Image.new('L', (2049, 90)), tile.convert('RGB'), tile.crop((0, 0, 12, 8))):
            self.assertEqual(scan_linear_regions(image), [])


PREVIEWS = Path(__file__).resolve().parents[4] / '.codex' / '1202halv-孔位示例-8MLpcy'


class LocalPreviewTests(unittest.TestCase):
    def preview(self, name):
        path = PREVIEWS / name
        if not path.is_file():
            self.skipTest(f'Local preview unavailable: {name}')
        source = ElementTree.parse(path).find('.//{*}image')
        raw = b64decode(source.attrib['href'].split(',', 1)[1])
        with Image.open(BytesIO(raw)) as image:
            return image.convert('L')

    def test_portrait_assembly_keeps_only_twelve_readings(self):
        page = self.preview('pdf-Q944F-40C DN80总装图-气泡草稿-P1.svg')
        expected = [
            (1079, 160, 1096, 168, 0),  # 140
            (192, 930, 223, 938, 0),    # 8-Φ18
            (373, 1021, 392, 1029, 0),  # Φ80
            (370, 1044, 395, 1052, 0),  # Φ132
            (370, 1079, 395, 1087, 0),  # Φ160
            (370, 1115, 395, 1123, 0),  # Φ200
            (1289, 393, 1297, 410, 1),  # 200
            (1261, 393, 1269, 410, 1),  # 160
            (1240, 394, 1248, 410, 1),  # 132
            (197, 1015, 206, 1020, 1),  # 2
            (175, 976, 184, 987, 1),    # 24
            (142, 755, 150, 773, 1),    # 280
        ]
        self.assertCountEqual(pixel_regions(page), expected)
        resized = page.resize((1449, 2048), Image.Resampling.BICUBIC)
        actual = sorted(pixel_regions(resized))
        for found, target in zip(actual, sorted(expected), strict=True):
            self.assertEqual(found[4], target[4])
            np.testing.assert_allclose(found[:4], target[:4], atol=1)

    def test_flange_section_keeps_prefixes_and_omits_unruled_caption(self):
        page = self.preview('pdf-Q944F-40C_DN80-气泡草稿-P2.svg')
        self.assertCountEqual(pixel_regions(page), [
            (1854, 308, 1896, 325, 0),    # f 2
            (1762, 420, 1822, 437, 0),    # b 24
            (1376, 1156, 1446, 1172, 0),  # L 280
            (1938, 544, 1954, 624, 3),    # L2 140
        ])

    def test_symbol_only_drawing_with_dimension_table(self):
        for variant in ('', '_clean'):
            with self.subTest(variant=variant):
                page = self.preview(f'pdf-Q944F-40C_DN80{variant}-气泡草稿-P1.svg')
                self.assertEqual(scan_linear_regions(page), [])


if __name__ == '__main__':
    unittest.main()
