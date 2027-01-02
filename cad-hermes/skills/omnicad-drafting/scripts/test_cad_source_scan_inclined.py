"""Shallow dimension lines, false positives and original-page reading coordinates."""

import unittest
from io import BytesIO
from unittest.mock import patch

import numpy as np
from PIL import Image, ImageDraw

import test_cad_source_scan_linear as linear
from cad_source_scan_inclined import page_angle
from cad_source_scan_labels import scan_labels
from cad_source_scan_linear import scan_linear_regions


def tilt(page, angle):
    result = page.rotate(angle, Image.Resampling.BICUBIC, expand=True, fillcolor=255)
    result.thumbnail((2048, 2048), Image.Resampling.LANCZOS)
    return result


def short_overrun(thickness, overrun, angle, above=False):
    page = Image.new('L', (240, 96), 255)
    draw = ImageDraw.Draw(page)
    draw.text((120, 42), '140', fill=0, anchor='mb', font_size=18)
    draw.rectangle((20, 45, 220, 44 + thickness), fill=0)
    start, end = (5, 44 + thickness + overrun) if above else (45 - overrun, 86)
    for x in (20, 221 - thickness):
        draw.rectangle((x, start, x + thickness - 1, end), fill=0)
    return tilt(page, angle)


class InclinedLineTests(unittest.TestCase):
    def test_page_tilt_requires_independent_consistent_shafts_on_both_axes(self):
        lines = [(20, .025), (80, .026)]
        self.assertAlmostEqual(page_angle((lines, lines)), np.degrees(np.arctan(.0255)))
        for other in ([], [(20, .025)], [(20, .025), (21, .026)],
                      [(20, -.025), (80, -.026)], [(20, .025), (80, -.025)]):
            with self.subTest(other=other):
                self.assertEqual(page_angle((lines, other)), 0)

    def test_antialiased_edges_do_not_consume_a_two_pixel_overrun(self):
        for angle in (1, -1.5, 2, -2.5):
            for above in (False, True):
                with self.subTest(angle=angle, above=above):
                    page = short_overrun(1, 2, angle, above)
                    (left, top, right, bottom, turns), = linear.pixel_regions(page)
                    self.assertEqual(turns, 0)
                    self.assertAlmostEqual((left + right) / 2, page.width / 2, delta=2)
                    self.assertGreaterEqual(bottom - top, 12)
                    for thickness in (1, 2):
                        stub = short_overrun(thickness, 1, angle, above)
                        self.assertEqual(scan_linear_regions(stub), [])

    def test_recovered_box_follows_existing_ocr_slots(self):
        page = Image.new('L', (540, 120), 255)
        page.paste(short_overrun(1, 4, -2), (270, 0))
        existing, = scan_labels(page)['cells']
        page.paste(short_overrun(1, 2, 1.5))
        first, recovered = scan_labels(page)['cells']
        self.assertEqual(first, existing)
        self.assertLess(recovered['bounds']['right'], .5)

    def test_jpeg_and_quarter_turns_keep_original_letter_coordinates(self):
        source, box = linear.dimension()
        text = Image.new('L', source.size, 255)
        text.paste(source.crop(box), box)
        for angle in (1, -1.5, 2, -2.5):
            page = tilt(source, angle)
            expected = tilt(text, angle)
            jpeg = BytesIO()
            page.save(jpeg, 'JPEG', quality=82)
            with Image.open(jpeg) as image:
                for turns in range(4):
                    with self.subTest(angle=angle, turns=turns):
                        rotated = Image.fromarray(np.rot90(np.asarray(image), -turns))
                        target = Image.fromarray(np.rot90(np.asarray(expected), -turns))
                        bounds = target.point(lambda p: 255 if p < 190 else 0).getbbox()
                        before = rotated.tobytes()
                        region, = linear.pixel_regions(rotated)
                        self.assertEqual(region[4], turns)
                        np.testing.assert_allclose(region[:4], bounds, atol=1)
                        self.assertEqual(rotated.tobytes(), before)

    def test_level_and_differently_tilted_views_keep_each_occurrence(self):
        tile, box = linear.dimension('140')
        page = Image.new('L', (540, 110), 255)
        for index, angle in enumerate((0, -2, 1.5)):
            page.paste(tilt(tile, angle), (index * 180, 0))
        regions = linear.pixel_regions(page)
        self.assertEqual(regions[0], (*box, 0))
        self.assertCountEqual([x // 180 for x, *_ in regions], [0, 1, 2])
        self.assertEqual(len(scan_labels(page)['cells']), 3)

    def test_broken_lines_leaders_and_field_symbols_are_rejected(self):
        broken, _ = linear.dimension()
        ImageDraw.Draw(broken).line((54, 34, 60, 34), fill=255)
        cases = [('280', 0), ('140', 1), ('', 2), ('D', 2), ('DN', 2), ('L2', 2)]
        pages = [broken] + [linear.dimension(value, bars)[0] for value, bars in cases]
        for index, page in enumerate(pages):
            for angle in (-2.5, 1, 2):
                with self.subTest(index=index, angle=angle):
                    self.assertEqual(scan_linear_regions(tilt(page, angle)), [])

    def test_tilted_grid_intersections_do_not_count_as_extensions(self):
        page = Image.new('L', (500, 360), 255)
        draw = ImageDraw.Draw(page)
        draw.rectangle((5, 5, 495, 355), outline=0, width=2)
        for x in (45, 245, 445):
            draw.line((x, 30, x, 330), fill=0)
        for y in range(30, 331, 30):
            draw.line((45, y, 445, y), fill=0)
            for x, value in ((145, '160'), (345, '132')):
                draw.text((x, y - 3), value, anchor='mb', fill=0, font_size=16)
        for angle in (-2.4, -1.6, 1.6, 2.2):
            with self.subTest(angle=angle):
                self.assertEqual(scan_linear_regions(tilt(page, angle)), [])

    def test_steep_line_cannot_be_read_in_a_level_crop(self):
        page, _ = linear.dimension()
        for angle in (-4, 5, 15, 30):
            with self.subTest(angle=angle):
                self.assertEqual(scan_linear_regions(tilt(page, angle)), [])


class InclinedPreviewTests(unittest.TestCase):
    name = 'pdf-Q944F-40C DN80总装图-气泡草稿-P1.svg'

    def scan_preview(self):
        folder = linear.PREVIEWS.parent / '1202halv-扫描气泡示例-2q6gpq'
        with patch.object(linear, 'PREVIEWS', folder):
            return linear.LocalPreviewTests().preview(self.name)

    def test_assembly_small_readings_stay_at_their_original_positions(self):
        source = linear.LocalPreviewTests().preview(self.name)
        page = tilt(source, 2.5)
        regions = linear.pixel_regions(page)
        # 140, four diameters, three vertical dimensions and the overall length.
        expected = [(1062, 174), (414, 1040), (416, 1062), (418, 1096), (418, 1130),
                    (1272, 396), (1245, 398), (1224, 399), (174, 797)]
        centers = [((x + r) / 2, (y + b) / 2) for x, y, r, b, _ in regions]
        np.testing.assert_allclose(centers[:9], expected, atol=1)
        self.assertEqual(sum(turn == 1 for *_, turn in regions[:9]), 4)
        np.testing.assert_allclose(centers[9:], [(241, 959), (239, 1041), (216, 1007)], atol=1)
        self.assertEqual([turn for *_, turn in regions[9:]], [0, 1, 1])

    def test_ambiguous_diameter_is_not_sent_as_a_plain_number(self):
        page = tilt(self.scan_preview(), -2)
        with patch('cad_source_scan_linear._wide_tile', return_value=None):
            cells = scan_labels(page)['cells']
        # The blurred Ø132 near y=1036 previously became 9132 in Windows OCR.
        rows = [round(2048 * cell['bounds']['top']) for cell in cells if cell['bounds']['left'] < .3]
        self.assertFalse(any(1028 <= y <= 1036 for y in rows))
        # Ø160 and Ø200 keep their slots. The short overrun adds Ø80 at the end.
        diameters = [round(2048 * cell['bounds']['top']) for cell in cells if cell.get('diameter')]
        self.assertEqual(diameters, [1066, 1101, 1009])
        *original, recovered = scan_labels(page)['cells']
        self.assertEqual(original, cells)
        self.assertEqual(round(2048 * recovered['bounds']['top']), 1031)
        self.assertEqual(recovered['diameter'], {'index': 0, 'count': 4})

    def test_tilted_assembly_matches_distinct_original_centers(self):
        source = self.scan_preview()
        boxes = linear.pixel_regions(source)
        self.assertEqual(len(boxes), 12)
        centers = np.array([((l + r) / 2, (t + b) / 2) for l, t, r, b, _ in boxes])
        for angle in (-2.5, -2, -1.5, -1, 1, 1.5, 2, 2.5):
            with self.subTest(angle=angle):
                page = tilt(source, angle)
                radians = np.radians(angle)
                c, s = np.cos(radians), np.sin(radians)
                expanded = Image.new('1', source.size).rotate(angle, expand=True)
                rotated = (centers - np.array(source.size) / 2) @ np.array([[c, -s], [s, c]])
                expected = (rotated / expanded.size + .5) * page.size
                cells = scan_labels(page)['cells']
                indices = []
                for cell in cells:
                    bounds = cell['bounds']
                    point = [(bounds['left'] + bounds['right']) * page.width / 2,
                             (bounds['top'] + bounds['bottom']) * page.height / 2]
                    distances = np.linalg.norm(expected - point, axis=1)
                    self.assertLess(distances.min(), 1.5)
                    indices.append(int(distances.argmin()))
                self.assertEqual(len(indices), len(set(indices)))
                # Only the hole callout can remain unresolved at low contrast.
                self.assertTrue(set(range(12)) - set(indices) <= {1})
                if angle in (-1.5, -1, 1, 2):
                    self.assertEqual(len(cells), 12)


if __name__ == '__main__':
    unittest.main()
