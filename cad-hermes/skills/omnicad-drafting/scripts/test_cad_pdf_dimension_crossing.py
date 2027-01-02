"""Check extension-to-ink contact using plotted outlines and a real F01 sheet."""

from contextlib import redirect_stdout
from io import StringIO
import json
import os
from pathlib import Path
import runpy
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from pypdf import PdfReader, PdfWriter
from pypdf.generic import RectangleObject

import cad_pdf_dimension_crossing as crossing
from cad_pdf_outline_text import outline_text
from test_cad_pdf_outline_text import _FONT, commands, plotted


_SAMPLES = Path(__file__).resolve().parents[3] / '.codex' / 'HALV-CAD-K5EJMD'
_F01 = _SAMPLES / '法兰端视图-4孔-A-A全剖.pdf'


def _read(*pages):
    with TemporaryDirectory() as directory:
        path = Path(directory) / '副本.pdf'
        writer = PdfWriter()
        for page in pages:
            writer.add_page(page)
        writer.write(path)
        return crossing.dimension_crossings(path)


def _cli(path):
    output = StringIO()
    with patch.object(sys, 'argv', [crossing.__file__, str(path)]), redirect_stdout(output):
        runpy.run_path(crossing.__file__, run_name='__main__')
    return output.getvalue()


def _sheet(fraction=.08, *, paint='S', shorten=False, offset=0, shaft=True):
    page = plotted('8×Ø16')
    label, = outline_text(page)
    left, bottom, right, top = label['box']
    height = top - bottom
    x = left + (right - left) * fraction
    y = bottom - .6 * height
    extension = x + offset
    high = bottom - .1 * height if shorten else top + height
    parts = [f'{extension} {y - height} m {extension} {high} l {paint}']
    if shaft:
        far = right + height
        start, end = x + .45 * height, far - .45 * height
        parts.append(f'{start} {y} m {end} {y} l S')
        for tip, base in ((x, start), (far, end)):
            parts.append(f'{tip} {y} m {base} {y - 1} l {base} {y + 1} l h f')
    data = page.get_contents().get_data()
    # The renderer restores its transparent background stroke after the glyph.
    commands(page, data + b'\n/A2 gs 0 G 0 g\n' + '\n'.join(parts).encode())
    return page


@patch.dict(os.environ, HALV_CAD_CHINESE_FONT=str(_FONT))
class DimensionCrossingTests(unittest.TestCase):
    def test_rotated_crop_and_page_number(self):
        page = _sheet()
        label, = outline_text(page)
        left, bottom, right, top = label['box']
        page.cropbox = RectangleObject((15, 10, 215, 160))
        page.rotate(90)
        row, = _read(_sheet(shorten=True), page)
        self.assertEqual(set(row), {'page', 'text', 'bboxRatio'})
        self.assertEqual((row['page'], row['text']), (2, '8×Ø16'))
        expected = [(bottom - 10) / 150, (left - 15) / 200,
                    (top - bottom) / 150, (right - left) / 200]
        for value, target in zip(row['bboxRatio'], expected, strict=True):
            self.assertAlmostEqual(value, target)

    def test_gap_tangent_unpainted_short_and_unrelated_lines(self):
        for options in ({'fraction': .18}, {'fraction': .001}, {'paint': 'n'},
                        {'paint': '[1 2] 0 d S [] 0 d'}, {'shorten': True}, {'offset': 1}):
            with self.subTest(options=options):
                self.assertEqual(_read(_sheet(**options)), [])

    def test_unsupported_or_unconfirmed_dimension(self):
        self.assertIsNone(_read(_sheet(shaft=False)))
        self.assertIsNone(_read(_sheet(paint='1 G S 0 G')))
        self.assertIsNone(_read(plotted('NOTE')))
        self.assertEqual(_cli(_SAMPLES / 'absent.pdf'), 'null\n')


@unittest.skipUnless(_F01.is_file(), 'Local F01 PDF unavailable')
class F01CrossingTests(unittest.TestCase):
    def test_cli_preserves_original_text_and_coalesces_both_sides(self):
        raw = _cli(_F01)
        row, = json.loads(raw)
        self.assertEqual(raw, json.dumps([row]) + '\n')
        self.assertEqual((row['text'], row['page']), ('4×Ø18', 1))
        expected = [.6067754, .9024628, .0303158, .0098644]
        for value, target in zip(row['bboxRatio'], expected, strict=True):
            self.assertAlmostEqual(value, target, places=6)

    def test_left_four_and_right_eight_independently(self):
        page = PdfReader(_F01).pages[0]
        original = page.get_contents().get_data()
        left, right = b'511.146278', b'535.857504'
        for removed in ((left,), (right,), (left, right)):
            with self.subTest(removed=removed):
                data = original
                for x in removed:
                    stroke = x + b' 70.418441 m\n' + x + b' 45.707215 l\n\nS'
                    self.assertEqual(data.count(stroke), 1)
                    data = data.replace(stroke, stroke[:-1] + b'n')
                commands(page, data)
                rows = _read(page)
                self.assertEqual([row['text'] for row in rows], ['4×Ø18'] if len(removed) == 1 else [])


if __name__ == '__main__':
    unittest.main()
