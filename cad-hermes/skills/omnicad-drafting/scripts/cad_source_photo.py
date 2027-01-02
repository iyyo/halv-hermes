"""Normalize a verified drawing photo for the displayed sheet and local OCR."""

from hashlib import sha256
from io import BytesIO
from pathlib import Path
import struct

from PIL import ExifTags, Image, ImageOps


_FORMATS = {'.jpg': 'JPEG', '.jpeg': 'JPEG', '.png': 'PNG'}
_MAX_FILE_BYTES = 32 * 1024 * 1024
_MAX_PIXELS = 50_000_000
_MAX_EDGE = 16_384
_PREVIEW = (2048, 2048)
_MAX_PNG_BYTES = int(4.25 * 1024 * 1024)
_PNG_END = b'\x00\x00\x00\x00IEND\xaeB\x60\x82'


def _on_white(image: Image.Image) -> Image.Image:
    if image.mode == 'I;16':
        # Direct RGB conversion clips every gray level above 255 to white.
        import numpy as np

        pixels = np.asarray(image)
        gray = (pixels >> 8).astype('uint8')
        if 'transparency' in image.info:
            gray[pixels == image.info['transparency']] = 255
        return Image.fromarray(gray)
    if image.has_transparency_data:
        rgba = image if image.mode == 'RGBA' else image.convert('RGBA')
        paper = Image.new('RGB', image.size, 'white')
        paper.paste(rgba, mask=rgba)
        return paper
    if image.mode in ('RGB', 'L'):
        return image
    if image.mode == '1':
        return image.convert('L')
    return image.convert('RGB')


def _decode(data: bytes, expected: str) -> tuple[Image.Image, dict]:
    stream = BytesIO(data)
    with Image.open(stream, formats=[expected]) as header:
        if header.format != expected or getattr(header, 'n_frames', 1) != 1:
            raise ValueError('Expected one matching image')
        width, height = header.size
        if max(width, height) > _MAX_EDGE or width * height > _MAX_PIXELS:
            raise ValueError('Oversized photo')
        if expected == 'PNG':
            header.verify()
            # Pillow checks the data chunks and stops before the IEND checksum.
            if stream.tell() != len(data) - 4 or not data.endswith(_PNG_END):
                raise ValueError('Invalid PNG end')
        # Start after the JPEG headers, which may contain a separate EXIF thumbnail.
        elif data.find(b'\xff\xd9', stream.tell()) != len(data) - 2:
            raise ValueError('Invalid JPEG end')

    with Image.open(stream, formats=[expected]) as source:
        source.load()
        orientation = source.getexif().get(ExifTags.Base.Orientation, 1)
        if not isinstance(orientation, int) or not 1 <= orientation <= 8:
            raise ValueError('Invalid EXIF orientation')
        ImageOps.exif_transpose(source, in_place=True)
        image = _on_white(source)
        image.info.clear()
    return image, {'originalWidth': width, 'originalHeight': height, 'orientation': orientation}


def _png(image: Image.Image) -> bytes:
    output = BytesIO()
    image.save(output, format='PNG')
    return output.getvalue()


def read_photo(path: Path, digest: str, report: dict | None = None) -> tuple[bytes, dict]:
    """Return a PNG and the original dimensions, EXIF orientation and applied correction in degrees."""
    expected = _FORMATS.get(path.suffix.lower())
    if not expected:
        raise ValueError('Invalid photo')
    try:
        with path.open('rb') as stream:
            data = stream.read(_MAX_FILE_BYTES + 1)
        if len(data) > _MAX_FILE_BYTES or sha256(data).hexdigest() != digest:
            raise ValueError('Invalid photo attachment')
        image, metadata = _decode(data, expected)
    except (OSError, ValueError, SyntaxError, EOFError, struct.error, LookupError,
            TypeError, OverflowError, Image.DecompressionBombError) as error:
        raise ValueError('Invalid photo') from error

    from cad_source_deskew import deskew_photo

    original = image.convert('L') if report is not None else None
    image.thumbnail(_PREVIEW, Image.Resampling.LANCZOS)
    corrected, angle = deskew_photo(image)
    if not -90 <= angle <= 90:
        raise ValueError('Invalid photo')
    corrected.thumbnail(_PREVIEW, Image.Resampling.LANCZOS)
    if angle and original is not None and report is not None:
        from cad_source_photo_labels import PhotoLabels
        from cad_source_scan_labels import scan_labels
        projection = PhotoLabels(original, image, corrected, angle)
        if labels := scan_labels(corrected.convert('L'), projection):
            report['labels'] = labels
    png = _png(corrected)
    if len(png) > _MAX_PNG_BYTES:
        # Preserve OCR resolution while leaving space for the table and labels in the IPC reply.
        png = _png(corrected.convert('L'))
    if len(png) > _MAX_PNG_BYTES:
        raise ValueError('Invalid photo')
    return png, {**metadata, 'deskew': float(angle)}
