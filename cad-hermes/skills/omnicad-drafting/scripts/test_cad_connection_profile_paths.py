"""Exercise Form-only profile paths with vector PDF streams in memory."""

from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from pypdf import PdfReader, PdfWriter

from cad_connection_profile_paths import form_paths
from cad_valve_connection_match import match_connection_page
from cad_valve_connection_pdf import _pdf_section_paths, section_vector_evidence
from test_cad_pdf_outline_forms import _bytes, _form, _page, _resources
from test_cad_profile_visibility_guard import _geometry, _write_pdf


class FormPathTests(unittest.TestCase):
    def test_nested_page_preserves_section_indices_without_form_boxes(self):
        geometry = _geometry()
        with TemporaryDirectory() as folder:
            original = Path(folder) / 'original.pdf'
            nested = Path(folder) / 'nested.pdf'
            _write_pdf(original, reverse_order=True, implicit_close=True)
            reader = PdfReader(str(original))
            source = reader.pages[0]
            writer = PdfWriter()
            # Both boxes are inside the page. Opposite translations keep all
            # original coordinates while exposing any leaked clipping edges.
            inner = _form(writer, source.get_contents().get_data(), (90, 110, 340, 300),
                          (1, 0, 0, 1, 7, 11), source['/Resources'].clone(writer))
            outer = _form(writer, b'/Sheet Do', (80, 100, 375, 345),
                          (1, 0, 0, 1, -7, -11), _resources(Sheet=inner))
            page = _page(writer, b'/Wrapper Do', Wrapper=outer)
            page.mediabox = source.mediabox
            writer.write(nested)

            anchor = match_connection_page(nested, geometry)
            self.assertIsNotNone(anchor)
            baseline = section_vector_evidence(original, geometry, anchor)
            evidence = section_vector_evidence(nested, geometry, anchor)
            wrapped = PdfReader(str(nested))
            raw = _pdf_section_paths(wrapped.pages[0], wrapped)
            self.assertEqual(raw, _pdf_section_paths(source, reader))

        self.assertIsNotNone(baseline)
        self.assertIsNotNone(evidence)
        self.assertEqual(evidence['segments'], baseline['segments'])
        self.assertEqual(evidence['closedContours'], baseline['closedContours'])
        section, = (view for view in evidence['viewPartitions'] if view['id'] == 'section-view')
        self.assertEqual(section['status'], 'located')
        for key, indices, count in (('bindings', 'segmentIndices', 17),
                                    ('regionBindings', 'contourIndices', 2)):
            self.assertEqual(section[indices], list(range(count)))
            self.assertEqual(len(evidence[key]), count)
            for index, row in enumerate(evidence[key]):
                self.assertEqual(row['status'], 'matched')
                self.assertIs(row['needsConfirmation'], True)
                self.assertEqual(row['candidateIndices'], [index])
                self.assertEqual(row['evidenceFingerprint'], baseline[key][index]['evidenceFingerprint'])

    def test_nested_forms_compose_page_local_and_form_matrices_and_close_s(self):
        writer = PdfWriter()
        inner = _form(writer, b'1 2 m 11 2 l 11 8 l s', (0, 0, 20, 20), (1, 0, 0, 1, 5, 6))
        outer = _form(writer, b'q 1 0 0 1 3 4 cm /Part Do Q 2 3 m 4 3 l S',
                      (0, 0, 50, 50), (0, 1, -1, 0, 90, 10), _resources(Part=inner))
        _page(writer, b'1 2 m 3 4 l S q 2 0 0 2 10 5 cm /Part Do Q 5 6 m 7 8 l S', Part=outer)
        reader = PdfReader(BytesIO(_bytes(writer)))
        page = reader.pages[0]
        original = page.get_contents().get_data()
        expected = [[[166, 43], [166, 63], [154, 63], [166, 43]], [[184, 29], [184, 33]]]
        self.assertEqual(list(form_paths(page, reader)), expected)
        self.assertEqual(page.get_contents().get_data(), original)
        self.assertEqual(list(form_paths(page, reader)), expected)

    def test_repeated_form_ignores_identical_page_geometry_and_empty_clip_paths(self):
        writer = PdfWriter()
        line = b'1 2 m 9 2 l S '
        part = _form(writer, line)
        page = _page(writer, line + b'/A Do q 1 0 0 1 20 0 cm /A Do Q /A Do', A=part)
        self.assertEqual(list(form_paths(page, None)),
                         [[[1, 2], [9, 2]], [[21, 2], [29, 2]], [[1, 2], [9, 2]]])

    def test_compound_path_closes_only_last_subpath_and_never_closes_twice(self):
        writer = PdfWriter()
        part = _form(writer, b'1 1 m 2 1 l 4 4 m 5 4 l 5 5 l s 8 8 m 9 8 l 9 9 l h s 10 10 2 3 re S')
        page = _page(writer, b'/A Do', A=part)
        self.assertEqual(list(form_paths(page, None)), [
            [[1, 1], [2, 1]], [[4, 4], [5, 4], [5, 5], [4, 4]],
            [[8, 8], [9, 8], [9, 9], [8, 8]], [[10, 10], [12, 10], [12, 13], [10, 13], [10, 10]],
        ])

    def test_page_clip_form_box_and_paint_filter_out_unusable_paths(self):
        writer = PdfWriter()
        part = _form(writer, b'1 1 m 4 4 l S 5 5 m 15 5 l S 1 1 m 1 22 l S '
                     b'2 2 4 4 re f 2 3 m 4 3 l n 1 1 m 2 3 4 4 6 7 c S '
                     b'[2 2] 0 d 4 5 m 6 5 l S', (0, 0, 20, 20))
        page = _page(writer, b'q 0 0 10 50 re W n /A Do Q /A Do', A=part)
        self.assertEqual(list(form_paths(page, None)),
                         [[[1, 1], [4, 4]], [[1, 1], [4, 4]], [[5, 5], [15, 5]]])

    def test_no_invoked_form_returns_no_page_paths(self):
        writer = PdfWriter()
        part = _form(writer, b'2 3 m 4 5 l S')
        for page in (writer.add_blank_page(width=100, height=100),
                     _page(writer, b'1 2 m 3 4 l S'), _page(writer, b'1 2 m 3 4 l S', A=part)):
            self.assertEqual(list(form_paths(page, None)), [])

    def test_missing_recursive_and_unsupported_forms_discard_earlier_strokes(self):
        writer = PdfWriter()
        part = _form(writer, b'1 2 m 3 4 l S')
        for command in (b'/Missing Do', b'/B Do', b'1 0 0 0 0 0 cm', b'Q', b'BT ET'):
            with self.subTest(command=command):
                page = _page(writer, b'/A Do /B Do', A=part, B=_form(writer, command))
                self.assertEqual(list(form_paths(page, None)), [])

    def test_nested_and_repeated_invocations_share_expansion_limits(self):
        writer = PdfWriter()
        part = _form(writer, b'1 2 m 3 4 l S')
        outer = _form(writer, b'/A Do /A Do', resources=_resources(A=part))
        page = _page(writer, b'/B Do', B=outer)
        self.assertEqual(len(list(form_paths(page, None))), 2)
        for key, limit in (('_MAX_DEPTH', 1), ('_MAX_FORMS', 2), ('_MAX_BYTES', 30),
                           ('_MAX_OPERATIONS', 16), ('_MAX_PATHS', 4)):
            with self.subTest(key=key), patch('cad_pdf_outline_forms.' + key, limit):
                self.assertEqual(list(form_paths(page, None)), [])


if __name__ == '__main__':
    unittest.main()
