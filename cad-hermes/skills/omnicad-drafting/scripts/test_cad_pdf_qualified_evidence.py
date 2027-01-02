"""Paired outline evidence for shaft fits and reference dimensions."""

from io import BytesIO
from pathlib import Path
import unittest
from unittest.mock import Mock, patch

from ezdxf.lldxf.const import DIM_ANGULAR, DIM_DIAMETER, DIM_LINEAR, DIM_RADIUS
from pypdf import PdfWriter
from pypdf.generic import DecodedStreamObject

from cad_pdf_evidence import matches_dimension, pdf_evidence


def candidates(texts, targets):
    writer = PdfWriter()
    page = writer.add_blank_page(width=200, height=100)
    stream = DecodedStreamObject()
    stream.set_data(b'10 10 5 5 re f')
    page.replace_contents(stream)
    data = BytesIO()
    writer.write(data)
    path = Mock(spec=Path)
    path.open.return_value = data
    items = [{'text': text, 'x': i / 10, 'y': .5} for i, text in enumerate(texts, 1)]
    with patch('cad_pdf_outline_dimensions.outline_source', return_value=(page, items)):
        return pdf_evidence(path, targets, report={})[0]


def dimension(kind, *labels):
    return {'type': kind, 'labels': [{'text': text, 'value': None} for text in labels]}


class QualifiedOutlineEvidenceTests(unittest.TestCase):
    def test_shaft_labels_keep_spelling_and_match_only_their_own_dimension(self):
        # UXH97M and yRxCLC use linear dimensions for the shaft diameters.
        readings = [
            ('Ø42 k6', 42, DIM_LINEAR), ('(190)', 190, DIM_LINEAR),
            ('Ø40 k6', 40, DIM_LINEAR), ('40', 40, DIM_LINEAR),
            ('(180)', 180, DIM_LINEAR), ('(R4.5005)', 4.5005, DIM_RADIUS),
        ]
        rows = candidates([text for text, _, _ in readings], [42, 190, 40, 180, 4.5005])
        self.assertEqual(len(rows), len(readings))
        for i, (text, value, kind) in enumerate(readings, 1):
            with self.subTest(text=text):
                matches = [row for row in rows if matches_dimension(row, dimension(kind, text))]
                self.assertEqual(matches, [{'page': 1, 'text': text, 'value': value,
                                            'originRatio': [i / 10, .5], 'outline': True}])

    def test_same_number_cannot_replace_fit_or_reference_in_either_direction(self):
        for text, value, kind, alternatives in [
            ('Ø40 k6', 40, DIM_LINEAR, ['40', 'Ø40', 'Ø40 h6', 'Ø40 K6', 'Ø40 k7', 'Ø4 0 k6']),
            ('(180)', 180, DIM_LINEAR, ['180', '(Ø180)', '(180.0)', '((180))']),
            ('(R4.5005)', 4.5005, DIM_RADIUS, ['R4.5005', '4.5005', '(4.5005)']),
        ]:
            for other in alternatives:
                for pdf, dwg in [(text, other), (other, text)]:
                    with self.subTest(pdf=pdf, dwg=dwg):
                        candidate = {'text': pdf, 'value': value, 'outline': True}
                        self.assertFalse(matches_dimension(candidate, dimension(kind, dwg)))

    def test_reference_requires_exactly_one_balanced_pair_even_if_both_sides_agree(self):
        invalid = ['((180))', '(180', '180)', '(180))', '(180)(180)', '((R4.5005))']
        self.assertEqual(candidates(invalid, [180, 4.5005]), [])
        for text in invalid:
            with self.subTest(text=text):
                kind = DIM_RADIUS if 'R' in text else DIM_LINEAR
                self.assertFalse(matches_dimension({'text': text, 'outline': True}, dimension(kind, text)))

    def test_same_text_still_requires_compatible_type_and_value(self):
        for text, value, wrong_kinds in [
            ('Ø42 k6', 42, [DIM_RADIUS, DIM_ANGULAR]),
            ('(190)', 190, [DIM_RADIUS, DIM_DIAMETER, DIM_ANGULAR]),
            ('(R4.5005)', 4.5005, [DIM_LINEAR, DIM_DIAMETER, DIM_ANGULAR]),
        ]:
            for kind in wrong_kinds:
                with self.subTest(text=text, kind=kind):
                    candidate = {'text': text, 'value': value, 'outline': True}
                    self.assertFalse(matches_dimension(candidate, dimension(kind, text)))
        wrong = {'text': 'Ø42 k6', 'value': 6, 'outline': True}
        self.assertFalse(matches_dimension(wrong, dimension(DIM_LINEAR, 'Ø42 k6')))

    def test_repeated_pdf_locations_survive_but_ambiguous_native_labels_do_not_match(self):
        rows = candidates(['Ø40 k6', 'Ø40 k6', '(190)'], [40])
        self.assertEqual([row['originRatio'] for row in rows], [[.1, .5], [.2, .5]])
        for row in rows:
            self.assertTrue(matches_dimension(row, dimension(DIM_LINEAR, 'Ø40 k6')))
            for labels in [(), ('Ø40', 'k6'), ('Ø40 k6', '40'), ('Ø40 k6', 'Ø40 k6')]:
                with self.subTest(labels=labels):
                    self.assertFalse(matches_dimension(row, dimension(DIM_LINEAR, *labels)))


if __name__ == '__main__':
    unittest.main()
