"""Check photo rotation, conservative fallbacks and local drawing previews."""

from base64 import b64decode
from io import BytesIO
from pathlib import Path
import unittest
from xml.etree import ElementTree

import numpy as np
from PIL import Image, ImageDraw

from cad_source_deskew import deskew_photo


PREVIEWS = Path(__file__).resolve().parents[4] / '.codex' / '1202halv-扫描气泡示例-2q6gpq'


def drawing(width: int = 720, height: int = 480) -> Image.Image:
    page = Image.new('L', (width, height), 245)
    draw = ImageDraw.Draw(page)
    for fraction in (.2, .25, .55, .6, .72, .82):
        x = round(fraction * width)
        draw.line((x, round(.22 * height), x, round(.68 * height)), 0, 2)
    for fraction in (.22, .4, .5, .68, .76):
        y = round(fraction * height)
        draw.line((round(.15 * width), y, round(.82 * width), y), 0, 2)
    draw.ellipse((round(.3 * width), round(.3 * height), round(.45 * width), round(.58 * height)),
                 outline=30, width=2)
    return page


def tilted(page: Image.Image, angle: float) -> Image.Image:
    photo = page.rotate(angle, Image.Resampling.BICUBIC, expand=True, fillcolor='white')
    photo.thumbnail((2048, 2048), Image.Resampling.LANCZOS)
    return photo


class DeskewPhotoTests(unittest.TestCase):
    def assert_kept(self, image: Image.Image) -> None:
        original = image.tobytes()
        result, angle = deskew_photo(image)
        self.assertIs(result, image)
        self.assertEqual(angle, 0.0)
        self.assertEqual(result.tobytes(), original)

    def test_level_and_unresolved_tilt(self):
        self.assert_kept(drawing(320, 213))
        self.assert_kept(drawing().convert('RGB'))
        self.assert_kept(tilted(drawing(), .05))
        self.assert_kept(tilted(drawing(), 14))

    def test_frameless_lines_return_to_both_axes(self):
        for angle in (.37, 2.35, -3.72, 7.3):
            with self.subTest(angle=angle):
                photo = tilted(drawing(), angle)
                original = photo.tobytes()
                result, applied = deskew_photo(photo)
                self.assertAlmostEqual(applied, -angle, delta=.06)
                self.assertEqual(photo.tobytes(), original)
                self.assertEqual(result.mode, 'L')
                ink = np.asarray(result) < 128
                self.assertGreater(ink.sum(axis=1).max(), 450)
                self.assertGreater(ink.sum(axis=0).max(), 200)
                self.assert_kept(result)

    def test_blank_noise_single_frame_and_one_direction(self):
        self.assert_kept(Image.new('L', (512, 384), 255))
        noise = np.random.default_rng(20).integers(125, 255, (480, 640), dtype=np.uint8)
        self.assert_kept(tilted(Image.fromarray(noise), 3.7))
        page = Image.new('L', (640, 480), 235)
        ImageDraw.Draw(page).rectangle((140, 110, 480, 390), outline=0, width=2)
        self.assert_kept(tilted(page, -3.7))
        ruled = Image.new('L', page.size, 255)
        for y in range(40, 450, 50):
            ImageDraw.Draw(ruled).line((10, y, 630, y), 0, 2)
        self.assert_kept(tilted(ruled, 4))

    def test_inconsistent_axes(self):
        page = Image.new('L', (640, 480), 255)
        draw = ImageDraw.Draw(page)
        for offset in range(40, 450, 60):
            draw.line((offset, 50, offset + 20, 420), 0, 2)
            draw.line((50, offset, 550, offset), 0, 2)
        self.assert_kept(tilted(page, -3.7))

    def test_max_size_keeps_coloured_marks_at_all_four_corners(self):
        photo = tilted(drawing(2048, 1350).convert('RGB'), -5.43)
        draw = ImageDraw.Draw(photo)
        for x in (0, photo.width - 10):
            for y in (0, photo.height - 10):
                draw.rectangle((x, y, x + 9, y + 9), fill='red')
        result, angle = deskew_photo(photo)
        self.assertAlmostEqual(angle, 5.43, delta=.05)
        self.assertEqual(result.mode, 'RGB')
        self.assertEqual(max(result.size), 2048)
        self.assertEqual(result.getpixel((0, 0)), (255, 255, 255))
        pixels = np.asarray(result)
        red = (pixels[:, :, 0] > 200) & (pixels[:, :, 1] < 50)
        for half in np.array_split(red, 2):
            for quadrant in np.array_split(half, 2, axis=1):
                self.assertGreater(np.count_nonzero(quadrant), 40)

    def test_local_assembly_and_flange_pngs(self):
        for name, angle in [('pdf-Q944F-40C DN80总装图-气泡草稿-P1.svg', 3.65),
                            ('pdf-Q944F-40C_DN80-气泡草稿-P2.svg', -2.37)]:
            with self.subTest(name=name):
                path = PREVIEWS / name
                if not path.is_file():
                    self.skipTest(f'Local preview unavailable: {name}')
                self.assertLess(path.stat().st_size, 2 * 1024 * 1024)
                source = ElementTree.parse(path).find('.//{*}image')
                header, data = source.attrib['href'].split(',', 1)
                self.assertEqual(header, 'data:image/png;base64')
                with Image.open(BytesIO(b64decode(data, validate=True))) as image:
                    self.assertLessEqual(max(image.size), 2048)
                    page = image.convert('L')
                self.assert_kept(page)
                result, applied = deskew_photo(tilted(page, angle))
                self.assertAlmostEqual(applied, -angle, delta=.04)
                self.assertLessEqual(max(result.size), 2048)


if __name__ == '__main__':
    unittest.main()
