"""Raster-only hole candidates, including the original 1202halv previews."""

from base64 import b64decode
from io import BytesIO
from math import cos, dist, sin, tau
from pathlib import Path
import unittest
from xml.etree import ElementTree

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

from cad_source_scan_holes import scan_hole_rings


def centers(count, cx=250, cy=190, pitch=120):
    angles = [.22 + i * tau / count for i in range(count)]
    return [(round(cx + pitch * cos(a)), round(cy + pitch * sin(a))) for a in angles]


def box(point, radius, vertical=None):
    x, y = point
    height = radius if vertical is None else vertical
    return x - radius, y - height, x + radius, y + height


def sheet(points, radius=14, width=2):
    image = Image.new('L', (500, 380), 255)
    draw = ImageDraw.Draw(image)
    for point in points:
        draw.ellipse(box(point, radius), outline=0, width=width)
    return image


class ScanHoleTests(unittest.TestCase):
    def test_clockwise_pixel_centers_on_non_square_page(self):
        for count, width in [(4, 1), (6, 2), (8, 3), (12, 2)]:
            with self.subTest(count=count):
                points = centers(count)
                image = sheet(points, width=width)
                before = image.tobytes()
                ring, = scan_hole_rings(image)
                self.assertEqual(image.tobytes(), before)
                for point, (x, y) in zip(ring, points, strict=True):
                    self.assertEqual(set(point), {'x', 'y'})
                    self.assertAlmostEqual(point['x'] * image.width, x + .5, delta=.25)
                    self.assertAlmostEqual(point['y'] * image.height, y + .5, delta=.25)

    def test_pitch_line_through_all_holes_and_mild_blur(self):
        image = sheet(centers(8), radius=21)
        ImageDraw.Draw(image).ellipse(box((250, 190), 120), outline=0, width=2)
        for page in (image, image.filter(ImageFilter.GaussianBlur(.6))):
            ring, = scan_hole_rings(page)
            self.assertEqual(len(ring), 8)

    def test_independent_views_keep_only_the_complete_ring(self):
        first = centers(6, 125, 190, 90)
        second = centers(8, 375, 190, 90)
        self.assertCountEqual([len(g) for g in scan_hole_rings(sheet(first + second))], [6, 8])
        ring, = scan_hole_rings(sheet(first + second[1:]))
        self.assertEqual(len(ring), 6)
        self.assertTrue(all(p['x'] < .5 for p in ring))

    def test_missing_clipped_or_displaced_seat_rejects_the_group(self):
        points = centers(8)
        x, y = points[0]
        for page in (sheet(points[1:]), sheet([(x + 5, y), *points[1:]]),
                     sheet(points).crop((0, 0, x + 8, 380))):
            self.assertEqual(scan_hole_rings(page), [])

    def test_broken_alternating_seats_do_not_form_a_smaller_group(self):
        points = centers(8)
        for damaged in (points[:1], points[1::2]):
            image = sheet(points)
            for x, y in damaged:
                ImageDraw.Draw(image).rectangle((x - 4, y - 16, x + 4, y + 16), fill=255)
            self.assertEqual(scan_hole_rings(image), [])

    def test_non_circular_outlines_and_filled_disks(self):
        for kind in ('ellipse', 'thick square', 'hexagon', 'disk'):
            with self.subTest(kind=kind):
                image = sheet([])
                draw = ImageDraw.Draw(image)
                for x, y in centers(8):
                    if kind == 'ellipse':
                        draw.ellipse(box((x, y), 16, 12), outline=0, width=2)
                    elif kind == 'thick square':
                        draw.rectangle(box((x, y), 9), outline=0, width=4)
                    elif kind == 'hexagon':
                        draw.regular_polygon((x, y, 10), 6, outline=0, width=3)
                    else:
                        draw.ellipse(box((x, y), 14), fill=0)
                self.assertEqual(scan_hole_rings(image), [])

    def test_serial_numbers_and_one_labelled_seat(self):
        points = centers(8)
        for labels in (points, points[:1], points[1::2]):
            image = sheet(points)
            for number, point in enumerate(labels, 1):
                ImageDraw.Draw(image).text(point, str(number), fill=0, anchor='mm', font_size=15)
            self.assertEqual(scan_hole_rings(image), [])
        grid = [(x, y) for x in range(60, 451, 60) for y in range(60, 331, 60)]
        self.assertEqual(scan_hole_rings(sheet(grid)), [])

    def test_empty_oversize_and_dense_pages_do_not_yield_a_partial_result(self):
        valid = sheet(centers(8))
        oversized = Image.new('L', (2049, 380), 255)
        oversized.paste(valid)
        dense = Image.fromarray(np.tile(np.array([0, 255], dtype=np.uint8), (600, 500)))
        dense.paste(valid)
        for image in (sheet([]), Image.new('L', (10, 30)), oversized, dense):
            self.assertEqual(scan_hole_rings(image), [])


PREVIEWS = Path(__file__).resolve().parents[4] / '.codex' / '1202halv-孔位示例-8MLpcy'


@unittest.skipUnless(PREVIEWS.is_dir(), 'Local 1202halv previews unavailable')
class LocalPreviewTests(unittest.TestCase):
    def assert_preview(self, name, expected):
        source = ElementTree.parse(PREVIEWS / name).find('.//{*}image')
        raw = b64decode(source.attrib['href'].split(',', 1)[1])
        with Image.open(BytesIO(raw)) as image:
            page = image.convert('L')
        ring, = scan_hole_rings(page)
        # Reference centers are the original PDF vector paths in preview pixels.
        self.assertEqual(len(ring), len(expected))
        for point, target in zip(ring, expected, strict=True):
            actual = point['x'] * page.width, point['y'] * page.height
            self.assertLess(dist(actual, target), .5)

    def test_flange_face_has_eight_centers(self):
        self.assert_preview('pdf-Q944F-40C_DN80-气泡草稿-P2.svg', [
            (605.20, 887.97), (474.21, 1018.91), (288.67, 1018.91), (157.68, 887.97),
            (157.68, 702.49), (288.67, 571.55), (474.21, 571.55), (605.20, 702.49),
        ])

    def test_first_sheet_and_portrait_assembly_show_only_six_centers(self):
        self.assert_preview('pdf-Q944F-40C_DN80-气泡草稿-P1.svg', [
            (567.79, 635.94), (512.94, 731.10), (402.94, 731.10),
            (348.08, 635.94), (402.94, 540.49), (512.94, 540.49),
        ])
        self.assert_preview('pdf-Q944F-40C DN80总装图-气泡草稿-P1.svg', [
            (1081.19, 483.17), (986.03, 538.03), (890.58, 483.17),
            (890.58, 373.18), (986.03, 318.03), (1081.19, 373.18),
        ])


if __name__ == '__main__':
    unittest.main()
