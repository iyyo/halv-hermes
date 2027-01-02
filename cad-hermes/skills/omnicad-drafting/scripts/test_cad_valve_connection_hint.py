"""Cross-page section hints are navigation aids, independent of section bindings."""

from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from pypdf import PdfReader, PdfWriter
from pypdf.generic import DecodedStreamObject

from cad_dwg_precision import inspect_files
from cad_valve_connection import connection_geometry
from cad_valve_connection_match import attach_connection_pdf
from test_cad_connection_page_selection import _fixture_pdf
from test_cad_valve_connection_view_matches import _connection_document


class ConnectionHintTests(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.drawing = Path(folder.name) / 'valve.dxf'
        self.doc = _connection_document()
        self.doc.saveas(self.drawing)
        self.pdf = self.drawing.with_suffix('.pdf')
        _fixture_pdf(self.pdf)
        self.reader = PdfReader(self.pdf)

    def pages(self, *order):
        writer = PdfWriter()
        for name in order:
            page = writer.add_page(self.reader.pages[1 if name == 'end' else 0])
            if name == 'section':
                hatch = ''.join(f'{x} 120 m {x + 20} 140 l S\n' for x in range(460, 500, 5))
                stream = DecodedStreamObject()
                stream.set_data(page.get_contents().get_data() + b'\n' + hatch.encode('ascii'))
                page.replace_contents(stream)
        output = self.pdf.with_name('reordered.pdf')
        writer.write(output)
        return output

    def test_hint_follows_hatch_page_without_changing_section_evidence(self):
        for order in [('section', 'end'), ('end', 'section')]:
            with self.subTest(order=order):
                geometry = inspect_files(self.drawing, self.pages(*order))['connectionGeometry']
                end = order.index('end') + 1
                self.assertEqual(geometry['pageAnchor']['page'], end)
                section = geometry['pdfSectionEvidence']
                self.assertEqual(section['page'], end)
                self.assertTrue(all(row['status'] == 'unmatched' for row in section['bindings']))
                hint = geometry['sectionHint']
                self.assertEqual(hint['page'], order.index('section') + 1)
                self.assertEqual(hint['strokeCount'], 8)
                expected = [460 / 600, 340 / 480, 515 / 600, 360 / 480]
                for edge, value in zip(hint['boundsRatio'], expected, strict=True):
                    self.assertAlmostEqual(edge, value)

    def test_deleted_or_ambiguous_hatch_clears_only_hint_on_reattachment(self):
        geometry = connection_geometry(self.doc)
        for order in [('end',), ('section', 'end', 'section')]:
            with self.subTest(order=order):
                attach_connection_pdf(self.pages('section', 'end'), geometry)
                self.assertIn('sectionHint', geometry)
                attach_connection_pdf(self.pages(*order), geometry)
                self.assertNotIn('sectionHint', geometry)
                self.assertEqual(geometry['pageAnchor']['page'], order.index('end') + 1)
                self.assertEqual(geometry['pdfSectionEvidence']['page'], order.index('end') + 1)

    def test_located_section_takes_precedence_even_with_unmatched_lines(self):
        geometry = connection_geometry(self.doc)
        located = {'page': 2, 'viewPartitions': [{'id': 'section-view', 'status': 'located'}],
                   'bindings': [{'status': 'unmatched'}]}
        with patch('cad_valve_connection_match.section_vector_evidence', return_value=located), \
                patch('cad_connection_section_hint.section_hint') as lookup:
            attach_connection_pdf(self.pdf, geometry)
        lookup.assert_not_called()
        self.assertIs(geometry['pdfSectionEvidence'], located)
        self.assertNotIn('sectionHint', geometry)

    def test_hint_failure_keeps_unresolved_section_and_unique_end(self):
        with patch('cad_connection_section_hint.section_hint', side_effect=ValueError) as lookup:
            geometry = inspect_files(self.drawing, self.pdf)['connectionGeometry']
        lookup.assert_called_once()
        self.assertEqual(geometry['pageAnchor']['page'], 2)
        self.assertEqual(geometry['pdfSectionEvidence']['page'], 2)
        self.assertNotIn('sectionHint', geometry)

    def test_same_page_hint_cannot_replace_end_navigation(self):
        hint = {'page': 2, 'boundsRatio': [.4, .2, .8, .6], 'strokeCount': 12}
        with patch('cad_connection_section_hint.section_hint', return_value=hint):
            geometry = inspect_files(self.drawing, self.pdf)['connectionGeometry']
        self.assertEqual(geometry['pageAnchor']['page'], 2)
        self.assertNotIn('sectionHint', geometry)

    def test_missing_or_duplicated_end_does_not_trigger_hint_lookup(self):
        for order in [('section',), ('section', 'end', 'end')]:
            with self.subTest(order=order), patch('cad_connection_section_hint.section_hint') as lookup:
                geometry = inspect_files(self.drawing, self.pages(*order))['connectionGeometry']
                lookup.assert_not_called()
                self.assertNotIn('pageAnchor', geometry)
                self.assertNotIn('pdfSectionEvidence', geometry)
                self.assertNotIn('sectionHint', geometry)


if __name__ == '__main__':
    unittest.main()
