"""F04 numeric evidence and PDF processing limits."""

from pathlib import Path
import unittest
from unittest.mock import patch

import cad_pdf_evidence as evidence


REFERENCE = (Path(__file__).resolve().parents[4] / '.codex' /
             'valve-references-20261227' / 'UC_001_07_04.pdf')


class PdfEvidenceTests(unittest.TestCase):
    @unittest.skipUnless(REFERENCE.is_file(), 'Local F04 reference PDF unavailable')
    def test_f04_readings(self):
        rows = evidence.pdf_candidates(REFERENCE, [6.5, 51.3, 12.5, 7, 51, 13])
        # Independently read text origins from the cropped page with MuPDF.
        positions = [(0.4645751, 0.1433859), (0.4551776, 0.3830545), (0.5752442, 0.8063828)]
        for row, (x, y) in zip(rows, positions):
            ox, oy = row.pop('originRatio')
            self.assertAlmostEqual(ox, x, places=6)
            self.assertAlmostEqual(oy, y, places=6)
        self.assertEqual(rows, [
            {'page': 1, 'text': '6.5', 'value': 6.5},
            {'page': 1, 'text': '51.3', 'value': 51.3},
            {'page': 1, 'text': '12.5', 'value': 12.5},
        ])

    def test_rotated_page_and_translated_text(self):
        page = evidence.PageObject.create_blank_page(width=200, height=100)
        page.rotate(90)
        cm = [2, 0, 0, 1, 20, 10]
        self.assertEqual(evidence._origin(page, cm, [1, 0, 0, 1, 15, 40]), [0.5, 0.25])
        self.assertIsNone(evidence._origin(page, cm, [1, 0, 0, 1, 150, 40]))

    def readings(self, *texts):
        with patch.object(evidence, 'PdfReader') as reader:
            pages = []
            for text in texts:
                page = unittest.mock.MagicMock()
                page.get_contents.return_value.get_data.return_value = b'abc'
                page.extract_text.return_value = text
                pages.append(page)
            reader.return_value.pages = pages
            return evidence.pdf_candidates(Path(__file__), [6.5, 6.5])

    def test_whole_lines_and_original_spelling(self):
        rows = self.readings('16.5\n6.51\nA6.5\n6.5 mm\n-6.5\n6.5000000000000001',
                             ' 6.50 \n6.5')
        self.assertEqual(rows, [
            {'page': 2, 'text': ' 6.50 ', 'value': 6.5},
            {'page': 2, 'text': '6.5', 'value': 6.5},
        ])

    def test_radius_and_diameter_prefixes_are_not_interchangeable(self):
        from ezdxf.lldxf.const import DIM_DIAMETER, DIM_RADIUS, DIM_LINEAR

        radius, diameter, plain = self.readings('R6.5\nØ 6.5\n6.5\n2xØ6.5\nR6.5±0.1')
        self.assertEqual(radius['text'], 'R6.5')
        self.assertEqual(diameter['text'], 'Ø 6.5')
        for kind in (DIM_RADIUS, DIM_DIAMETER, DIM_LINEAR):
            self.assertEqual(evidence.compatible_reading(radius, kind), kind == DIM_RADIUS)
            self.assertEqual(evidence.compatible_reading(diameter, kind), kind == DIM_DIAMETER)
            self.assertTrue(evidence.compatible_reading(plain, kind))

    def test_cap_across_pages(self):
        rows = self.readings('6.5\n' * 99, '6.50\n6.5')
        self.assertEqual(len(rows), 100)
        self.assertEqual(rows[-1], {'page': 2, 'text': '6.50', 'value': 6.5})

    def test_optional_outline_failure_and_budget_preserve_later_text(self):
        with (patch.object(evidence, 'PdfReader') as reader,
              patch.object(evidence, 'page_part_evidence', return_value=(None, set())),
              patch.object(evidence, 'MAX_OUTLINE_PAGES', 2),
              patch('cad_pdf_outline_dimensions.outline_source') as outline):
            page = unittest.mock.MagicMock()
            page.extract_text.return_value = ''
            page.get_contents.return_value.get_data.return_value = b'q Q'
            later = unittest.mock.MagicMock()
            later.extract_text.return_value = '6.5'
            reader.return_value.pages = [page, page, page, later]
            outline.side_effect = [ValueError('invalid geometry'), (page, [{'text': 'Ø6.5', 'x': .3, 'y': .7}])]
            report = {}
            rows, titles = evidence.pdf_evidence(Path(__file__), [6.5], report=report)
        self.assertEqual(outline.call_count, 2)
        self.assertEqual(titles.page_text, [False, False, False, True])
        self.assertEqual(len(report['pdfPageSizes']), 4)
        self.assertEqual([(row['page'], row['text']) for row in rows], [(4, '6.5'), (2, 'Ø6.5')])

    def test_outline_requires_single_matching_label_and_dimension_kind(self):
        from ezdxf.lldxf.const import DIM_ANGULAR_3P, DIM_LINEAR, DIM_RADIUS

        def matches(pdf, label, kind=DIM_LINEAR):
            return evidence.matches_dimension({'text': pdf, 'outline': True},
                                              {'labels': [{'text': label}], 'type': kind})

        self.assertTrue(matches('PCD Ø150', 'PCDØ150'))
        self.assertTrue(matches('4×Ø18', '4 × Ø18'))
        self.assertTrue(matches('2°', '2°', DIM_ANGULAR_3P))
        self.assertTrue(matches('R3', 'R3', DIM_RADIUS))
        for text in ['2×Ø18', 'Ø18', 'PCD Ø18', '18', '4×Ø18 H7', '4×Ø18±0.1']:
            self.assertFalse(matches('4×Ø18', text))
        self.assertFalse(matches('2°', '2°'))
        self.assertFalse(matches('R3', 'R3'))
        self.assertFalse(matches('12', '1 2'))
        self.assertFalse(evidence.matches_dimension({'text': '12', 'outline': True},
                                                    {'labels': [{'text': '12'}, {'text': 'A'}], 'type': DIM_LINEAR}))

    def test_resource_limits(self):
        for limit, maximum, message in [
            ('MAX_FILE_BYTES', 1, 'file'),
            ('MAX_PAGES', 1, 'pages'),
            ('MAX_CONTENT_BYTES', 5, 'decoded content'),
            ('MAX_TEXT_CHARS', 5, 'text'),
        ]:
            with self.subTest(limit=limit), patch.object(evidence, limit, maximum):
                with self.assertRaisesRegex(ValueError, message):
                    self.readings('6.5', '6.5')


if __name__ == '__main__':
    unittest.main()
