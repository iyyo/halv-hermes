"""Prepare small horizontal and rotated dimension labels for a single local OCR pass."""

import zlib
from base64 import b64encode
from io import BytesIO

import numpy as np
from PIL import Image

from cad_source_photo_labels import PhotoLabels, callout_tile
from cad_source_scan_linear import TEXT_THRESHOLD, scan_label_regions

_WIDTH = 2048
_HEIGHT = 24
_ROW = 76
_GAP = 30
_DARKEN = [round(255 * (level / 255) ** 2.25) for level in range(256)]


def native_raster(page, contents) -> Image.Image | None:
    """Avoid a second resampling of tiny text on unrotated, single-image PDF pages."""
    if page.rotation or page.annotations:
        return None
    operations = contents.operations
    if len(operations) == 4 and operations[0][1] == b'q' and operations[-1][1] == b'Q':
        operations = operations[1:-1]
    if [op for _, op in operations] != [b'cm', b'Do']:
        return None
    (matrix, _), (keys, _) = operations
    left, bottom, right, top = map(float, page.cropbox)
    if list(map(float, matrix)) != [right - left, 0, 0, top - bottom, left, bottom]:
        return None
    objects = page['/Resources']['/XObject']
    if len(keys) != 1 or keys[0] not in objects:
        return None
    raster = objects[keys[0]]
    if raster.get('/Subtype') != '/Image' or raster.get('/BitsPerComponent') != 8:
        return None
    if any(key in raster for key in ('/Decode', '/Mask', '/SMask', '/DecodeParms', '/OC', '/ImageMask')):
        return None
    mode = {'/DeviceGray': 'L', '/DeviceRGB': 'RGB'}.get(str(raster.get('/ColorSpace')))
    width, height = int(raster.get('/Width', 0)), int(raster.get('/Height', 0))
    if not mode or min(width, height) < 20 or max(width, height) > 2048:
        return None
    if raster.get('/Filter') != '/FlateDecode':
        return None
    # Bound decompression by the declared pixel count before allocating a bitmap.
    limit = width * height * len(mode)
    stream = zlib.decompressobj()
    try:
        data = stream.decompress(raster._data, limit + 1)
    except zlib.error:
        return None
    if not stream.eof or len(data) != limit:
        return None
    return Image.frombytes(mode, (width, height), data).convert('L')


def _space_prefix(pixels: np.ndarray) -> np.ndarray:
    """Clear the word gap and separate a tight two-glyph prefix in the OCR strip."""
    height = pixels.shape[0]
    blank = (pixels >= TEXT_THRESHOLD).all(axis=0)
    gaps = np.flatnonzero(np.diff(np.pad(blank, 1))).reshape(-1, 2)
    for index, (start, end) in enumerate(gaps[:2]):
        if end - start < .75 * height:
            continue
        pixels = pixels.copy()
        pixels[:, start:end] = 255
        if index == 1:
            left, right = gaps[0]
            padding = round(height / 2) - (right - left)
            if padding > 0:
                pixels = np.insert(pixels, [left] * padding, 255, axis=1)
        break
    return pixels


def scan_labels(image: Image.Image, projection=None) -> dict | None:
    """Keep the original bounds separate from the word positions in the OCR strip."""
    tiles = []
    left, top = _GAP, 24
    for region, projected in scan_label_regions(image, deskew=projection is None):
        bounds = {key: region[key] for key in ('left', 'top', 'right', 'bottom')}
        box = tuple(round(value * size) for value, size in zip(bounds.values(), image.size * 2))
        crop = np.rot90(np.asarray(image.crop(box)), region['turns'])
        if crop.shape[0] >= 12:
            crop = _space_prefix(crop)
        label = Image.fromarray(crop)
        aspect = label.width / label.height
        # Separate closely spaced prefixes such as L2 on long dimension lines.
        width = round(_HEIGHT * aspect * (1.1 if aspect > 4.5 else 1))
        diameter = None
        if projected is not None:
            tile, diameter = projected
        elif label.height < 12 and projection is not None:
            tile, diameter = projection.tile(box, region['turns'], _HEIGHT)
        elif label.height < 12 and (recovered := PhotoLabels.scan_tile(crop, _HEIGHT)):
            tile, diameter = recovered
        elif callout := callout_tile(crop, _HEIGHT):
            tile, diameter = callout
        else:
            tile = label.resize((width, _HEIGHT), Image.Resampling.BICUBIC)
            # Thin antialiased strokes at small scale can leave open loops in 8 and 0.
            if label.height < 12:
                tile = tile.point(_DARKEN)
        if left + tile.width + _GAP > _WIDTH:
            left = _GAP
            top += _ROW
        tiles.append((tile, left, top, bounds, diameter))
        left += tile.width + _GAP
    if not tiles:
        return None
    canvas = Image.new('L', (_WIDTH, top + _HEIGHT + 24), 255)
    cells = []
    for tile, x, y, bounds, diameter in tiles:
        canvas.paste(tile, (x, y))
        slot = {'left': x / _WIDTH, 'right': (x + tile.width) / _WIDTH,
                'top': y / canvas.height, 'bottom': (y + _HEIGHT) / canvas.height}
        cell = {'slot': slot, 'bounds': bounds}
        if diameter:
            cell['diameter'] = diameter
        cells.append(cell)
    output = BytesIO()
    canvas.save(output, format='PNG')
    return {'data': b64encode(output.getvalue()).decode('ascii'), 'cells': cells}
