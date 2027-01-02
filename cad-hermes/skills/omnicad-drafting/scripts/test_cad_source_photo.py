"""Photo attachment identity, orientation, paper background and OCR preview limits."""

from hashlib import sha256
from io import BytesIO
from pathlib import Path
from random import Random
import struct
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from zlib import crc32

from PIL import Image, PngImagePlugin

import cad_source_photo as photo


def encoded(image: Image.Image, fmt: str = 'PNG', **options) -> bytes:
    output = BytesIO()
    image.save(output, format=fmt, **options)
    return output.getvalue()


def exif(orientation: int) -> Image.Exif:
    tags = Image.Exif()
    tags[274] = orientation
    return tags


class PhotoTests(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = Path(folder.name) / '图纸.PnG'

    def read(self, data: bytes, suffix: str = '.PnG') -> tuple[bytes, dict]:
        path = self.path.with_suffix(suffix)
        path.write_bytes(data)
        return photo.read_photo(path, sha256(data).hexdigest())

    def invalid(self, data: bytes, suffix: str = '.png'):
        with self.assertRaisesRegex(ValueError, '^Invalid photo$'):
            self.read(data, suffix)

    def test_exif_flips_and_quarter_turns_retain_original_dimensions(self):
        image = Image.frombytes('L', (3, 2), b'123456')
        expected = [b'123456', b'321654', b'654321', b'456123',
                    b'142536', b'415263', b'635241', b'362514']
        for orientation, pixels in enumerate(expected, start=1):
            with self.subTest(orientation=orientation):
                png, metadata = self.read(encoded(image, exif=exif(orientation)))
                self.assertEqual(metadata, {'originalWidth': 3, 'originalHeight': 2,
                                            'orientation': orientation, 'deskew': 0.0})
                with Image.open(BytesIO(png)) as result:
                    self.assertEqual(result.format, 'PNG')
                    self.assertEqual(result.size, (3, 2) if orientation <= 4 else (2, 3))
                    self.assertEqual(result.convert('L').tobytes(), pixels)
                    self.assertFalse(result.getexif())

    def test_orientation_and_resize_precede_deskew_and_expanded_result_is_bounded(self):
        original = Image.new('RGB', (4096, 256), 'red')
        original.paste('blue', (2048, 0, 4096, 256))
        data = encoded(original, 'JPEG', exif=exif(6))
        corrected = Image.new('RGB', (2304, 1152), 'green')
        with patch('cad_source_deskew.deskew_photo', return_value=(corrected, -1.375)) as deskew:
            png, metadata = self.read(data, '.JpEg')
        deskew.assert_called_once()
        page = deskew.call_args.args[0]
        self.assertEqual(page.size, (128, 2048))
        self.assertGreater(page.getpixel((64, 20))[0], 240)
        self.assertGreater(page.getpixel((64, 2000))[2], 240)
        self.assertEqual(metadata, {'originalWidth': 4096, 'originalHeight': 256,
                                    'orientation': 6, 'deskew': -1.375})
        with Image.open(BytesIO(png)) as result:
            self.assertEqual(result.size, (2048, 1024))
            self.assertEqual(result.getpixel((5, 5)), (0, 128, 0))

    def test_small_color_sheets_keep_decoded_pixels_and_drop_embedded_metadata(self):
        image = Image.new('RGB', (70, 40), 'white')
        image.paste((20, 102, 153), (1, 18, 60, 19))
        samples = [('.png', encoded(image, icc_profile=b'profile')),
                   ('.JPG', encoded(image, 'JPEG', progressive=True, comment=b'thumbnail\xff\xd9'))]
        for suffix, data in samples:
            with self.subTest(suffix=suffix), Image.open(BytesIO(data)) as original:
                png, metadata = self.read(data, suffix)
                self.assertEqual(metadata['orientation'], 1)
                self.assertEqual(metadata['deskew'], 0.0)
                with Image.open(BytesIO(png)) as result:
                    self.assertEqual(result.size, image.size)
                    self.assertEqual(result.mode, 'RGB')
                    self.assertEqual(result.tobytes(), original.tobytes())
                    self.assertNotIn('icc_profile', result.info)

    def test_alpha_and_palette_transparency_blend_with_white_paper(self):
        rgba = Image.new('RGBA', (3, 1))
        rgba.putdata([(0, 0, 0, 0), (0, 0, 255, 128), (255, 0, 0, 255)])
        palette = Image.frombytes('P', (3, 1), bytes([0, 1, 2]))
        palette.putpalette([0, 0, 0, 0, 0, 255, 255, 0, 0])
        for data in [encoded(rgba), encoded(palette, transparency=bytes([0, 128, 255]))]:
            png, _ = self.read(data)
            with Image.open(BytesIO(png)) as result:
                self.assertEqual(result.mode, 'RGB')
                self.assertNotIn('transparency', result.info)
                self.assertEqual(result.getpixel((0, 0)), (255, 255, 255))
                self.assertEqual(result.getpixel((1, 0)), (127, 127, 255))
                self.assertEqual(result.getpixel((2, 0)), (255, 0, 0))

    def test_gray_and_monochrome_sheets_keep_their_tones_without_color_expansion(self):
        for mode in ('1', 'L'):
            image = Image.new(mode, (63, 17), 'white')
            image.paste('black', (3, 4, 60, 5))
            with self.subTest(mode=mode):
                png, _ = self.read(encoded(image))
                with Image.open(BytesIO(png)) as result:
                    self.assertEqual(result.mode, 'L')
                    self.assertEqual(result.tobytes(), image.convert('L').tobytes())

    def test_sixteen_bit_gray_preserves_contrast_and_transparent_sample(self):
        image = Image.frombytes('I;16', (3, 1), struct.pack('<3H', 512, 32768, 0))
        png, _ = self.read(encoded(image, transparency=0))
        with Image.open(BytesIO(png)) as result:
            self.assertEqual(result.mode, 'L')
            self.assertEqual(result.tobytes(), bytes([2, 128, 255]))

    def test_only_the_hashed_bytes_are_decoded(self):
        data = encoded(Image.new('RGB', (9, 4), 'red'))
        with patch.object(Path, 'open', return_value=BytesIO(data)) as opened:
            png, _ = photo.read_photo(self.path, sha256(data).hexdigest())
        opened.assert_called_once_with('rb')
        with Image.open(BytesIO(png)) as result:
            self.assertEqual(result.getpixel((0, 0)), (255, 0, 0))
        self.path.write_bytes(data)
        with patch.object(Image, 'open') as decode:
            with self.assertRaisesRegex(ValueError, '^Invalid photo$'):
                photo.read_photo(self.path, sha256(data + b'changed').hexdigest())
            decode.assert_not_called()

    def test_missing_and_mismatched_attachments(self):
        with self.assertRaisesRegex(ValueError, '^Invalid photo$'):
            photo.read_photo(self.path, '0' * 64)
        image = Image.new('RGB', (9, 4))
        png = encoded(image)
        for suffix, data in [('.gif', png), ('', png), ('.jpg', png), ('.jpeg', encoded(image, 'GIF')),
                             ('.png', encoded(image, 'JPEG')), ('.png', b''), ('.jpg', b'bad')]:
            with self.subTest(suffix=suffix, size=len(data)):
                self.invalid(data, suffix)

    def test_truncation_corrupt_crc_and_extra_images_are_rejected(self):
        image = Image.new('RGB', (12, 5))
        png = encoded(image)
        jpeg = encoded(image, 'JPEG')
        corrupt = bytearray(png)
        corrupt[-13] ^= 1
        for data, suffix in [(png[:-1], '.png'), (bytes(corrupt), '.png'), (png + png, '.png'),
                             (jpeg[:-2], '.jpg'), (jpeg + jpeg, '.jpg')]:
            with self.subTest(suffix=suffix, size=len(data)):
                self.invalid(data, suffix)

    def test_animated_png_and_multi_picture_jpeg_are_rejected(self):
        image = Image.new('RGB', (16, 9))
        second = Image.new('RGB', image.size, 'white')
        for fmt, suffix in [('PNG', '.png'), ('MPO', '.jpg')]:
            with self.subTest(fmt=fmt):
                self.invalid(encoded(image, fmt, save_all=True, append_images=[second]), suffix)

    def test_invalid_orientation_is_rejected(self):
        for orientation in (0, 9):
            with self.subTest(orientation=orientation):
                self.invalid(encoded(Image.new('L', (7, 5)), exif=exif(orientation)))

    def test_input_byte_limit_accepts_exact_size_and_rejects_one_more_before_decoding(self):
        data = encoded(Image.new('L', (5, 7)))
        self.assertEqual(photo._MAX_FILE_BYTES, 32 * 1024 * 1024)
        with patch.object(photo, '_MAX_FILE_BYTES', len(data)):
            self.read(data)
            with patch.object(Image, 'open') as decode:
                self.invalid(data + b'x')
                decode.assert_not_called()

    def test_oversized_dimensions_are_rejected_before_loading_pixels(self):
        data = encoded(Image.new('L', (1, 1)))
        for width, height in [(16_385, 1), (5001, 10_000), (20_000, 20_000)]:
            header = data[12:16] + struct.pack('>II', width, height) + data[24:29]
            oversized = data[:12] + header + struct.pack('>I', crc32(header)) + data[33:]
            with self.subTest(size=(width, height)), patch.object(PngImagePlugin.PngImageFile, 'load') as load:
                self.invalid(oversized)
                load.assert_not_called()

    def test_maximum_edge_keeps_thin_sheet_visible(self):
        data = encoded(Image.new('RGB', (16_384, 1), 'white'))
        png, _ = self.read(data)
        with Image.open(BytesIO(png)) as result:
            self.assertEqual(result.size, (2048, 1))

    def test_large_color_png_falls_back_to_full_resolution_gray_within_ipc_budget(self):
        size = (2048, 2048)
        noisy = Image.frombytes('RGB', size, Random(17).randbytes(2048 * 2048 * 3))
        png, _ = self.read(encoded(noisy, compress_level=0))
        self.assertLessEqual(len(png), 4.25 * 1024 * 1024)
        with Image.open(BytesIO(png)) as result:
            self.assertEqual(result.size, size)
            self.assertEqual(result.mode, 'L')
            self.assertEqual(result.tobytes(), noisy.convert('L').tobytes())


if __name__ == '__main__':
    unittest.main()
