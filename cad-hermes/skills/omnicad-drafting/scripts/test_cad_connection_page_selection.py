"""Cross-page connection-end binding through the public precision reader."""

import math
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from pypdf import PdfReader, PdfWriter
from pypdf.generic import DecodedStreamObject, NameObject

from cad_dwg_precision import inspect_files
from test_cad_section import tool
from test_cad_valve_connection_view_matches import _connection_document


ORIGINAL = Path.home() / 'Desktop/1202halv/Q944F-40C_DN80_CAD/Q944F-40C_DN80.dwg'


def _circle(x, y, radius):
    commands = []
    for index in range(32):
        angle = math.tau * index / 32
        op = 'm' if index == 0 else 'l'
        commands.append(f'{x + radius * math.cos(angle):.6f} {y + radius * math.sin(angle):.6f} {op}')
    return ' '.join(commands) + ' h S'


def _fixture_pdf(path):
    writer = PdfWriter()
    # Both outlines have the same proportions. The larger one has the wrong hole count.
    for count, x, scale in ((6, 250, 1.5), (8, 170, 1)):
        page = writer.add_blank_page(width=600, height=480)
        paths = [_circle(x, 240, scale * radius) for radius in (100, 80, 66)]
        for index in range(count):
            angle = math.tau * index / count
            paths.append(_circle(x + scale * 80 * math.cos(angle), 240 + scale * 80 * math.sin(angle), scale * 9))
        stream = DecodedStreamObject()
        stream.set_data('\n'.join(paths).encode('ascii'))
        page[NameObject('/Contents')] = writer._add_object(stream)
    writer.write(str(path))


class ConnectionPageSelectionTests(unittest.TestCase):
    def check_pages(self, drawing, pdf, center):
        reader = PdfReader(str(pdf))
        self.assertEqual(len(reader.pages), 2)
        for pages, expected in (((1, 2), 2), ((2, 1), 1), ((1,), None), ((2, 2), None)):
            with self.subTest(pages=pages), TemporaryDirectory() as folder:
                reference = pdf
                if pages != (1, 2):
                    reference = Path(folder) / 'reference.pdf'
                    writer = PdfWriter()
                    for number in pages:
                        writer.add_page(reader.pages[number - 1])
                    writer.write(str(reference))
                report = inspect_files(drawing, reference)
                self.assertIsNone(report.get('pdfError'))
                geometry = report['connectionGeometry']
                self.assertEqual(geometry['connectionEnd']['holeCount'], 8)
                if expected is None:
                    self.assertNotIn('pageAnchor', geometry.keys())
                    self.assertNotIn('pdfSectionEvidence', geometry.keys())
                    continue
                anchor = geometry['pageAnchor']
                self.assertEqual(anchor['page'], expected)
                self.assertLess(math.dist(anchor['pdfCenter'], center), 0.2)
                self.assertEqual(geometry['pdfSectionEvidence']['page'], expected)

    def test_q944f_original_follows_only_the_unique_eight_hole_page(self):
        pdf = ORIGINAL.with_suffix('.pdf')
        reader = tool('dwgread')
        if not (reader and ORIGINAL.is_file() and pdf.is_file()):
            self.skipTest('Requires the original Q944F DWG/PDF pair and LibreDWG')
        with patch.dict(os.environ, HALV_CAD_DWGREAD=reader):
            self.check_pages(ORIGINAL, pdf, (156.90, 267.78))

    def test_matching_concentric_diameters_alone_do_not_identify_a_page(self):
        with TemporaryDirectory() as folder:
            drawing = Path(folder) / 'connection.dxf'
            _connection_document().saveas(drawing)
            pdf = drawing.with_suffix('.pdf')
            _fixture_pdf(pdf)
            self.check_pages(drawing, pdf, (170, 240))


if __name__ == '__main__':
    unittest.main()
