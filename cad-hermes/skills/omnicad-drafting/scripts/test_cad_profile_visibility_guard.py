"""An aligned but invisible side profile must not be recovered by weak partitioning."""

from itertools import pairwise
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from pypdf import PdfReader, PdfWriter
from pypdf.generic import DecodedStreamObject, DictionaryObject, FloatObject, NameObject

from cad_connection_profile import aligned_profile
from cad_valve_connection import GEOMETRY_LAYER, connection_geometry
from cad_valve_connection_match import attach_connection_pdf
from cad_valve_connection_pdf import _pdf_section_paths
from test_cad_valve_connection_match import _drawing, _view


# The left shoulder is only 8 units from the end circle. Both shoulders and
# the top line fall inside the old partitioner's connected drawing body.
LEFT = [(100, 30), (102, 30), (102, 33), (114, 33),
        (114, 13), (102, 13), (102, 16), (100, 16)]
RIGHT = [(252 - x, y) for x, y in LEFT]
TOP = [(100, 43), (152, 43)]


def _geometry():
    doc = _drawing()
    model = doc.modelspace()
    top, = model.query('LINE')
    top.dxf.start, top.dxf.end = TOP
    for vertices in (LEFT, RIGHT):
        for start, end in pairwise(vertices + vertices[:1]):
            model.add_line(start, end, dxfattribs={'layer': GEOMETRY_LAYER})
    return connection_geometry(doc)


def _path(points):
    # At scale 1 the end centre (17, 23) maps to PDF point (180, 200).
    return ' '.join(f'{x + 163} {y + 177} {"l" if i else "m"}' for i, (x, y) in enumerate(points))


def _write_pdf(pdf, *, hide_top=False, clip_left=False, paint_right=True,
               reverse_order=False, implicit_close=False, crop_right=None, extra=''):
    left = _path(LEFT) + (' s' if implicit_close else ' h S')
    right = _path(RIGHT) + (' h S' if paint_right else ' h n')
    top = _path(TOP) + ' S'
    if hide_top:
        top = f'q /Hidden gs {top} Q'
    if clip_left:
        left = f'q 0 0 10 10 re W n {left} Q'
    writer = PdfWriter()
    page = writer.add_blank_page(width=800, height=480)
    if crop_right is not None:
        page.cropbox.right = crop_right
    page['/Resources'][NameObject('/ExtGState')] = DictionaryObject({
        NameObject('/Hidden'): DictionaryObject({NameObject('/CA'): FloatObject(0)}),
    })
    stream = DecodedStreamObject()
    profiles = (right, top, left) if reverse_order else (left, right, top)
    stream.set_data('\n'.join((_view(scale=1), *profiles, extra)).encode('ascii'))
    page.replace_contents(stream)
    writer.write(pdf)


class ProfileVisibilityGuardTests(unittest.TestCase):
    def _review(self, *, with_bounds=True, aligned_expected=True, **paint):
        geometry = _geometry()
        if not with_bounds:
            del geometry['sectionView']['bounds']
        with TemporaryDirectory() as folder:
            pdf = Path(folder) / 'compact.pdf'
            _write_pdf(pdf, **paint)
            attach_connection_pdf(pdf, geometry)
            anchor = geometry['pageAnchor']
            self.assertEqual(anchor['method'], 'vector-hole-pattern')
            # Prove the rejected cases reached the visibility check with the
            # same complete geometry as the fully painted control.
            with pdf.open('rb') as source:
                reader = PdfReader(source)
                lines, contours = _pdf_section_paths(reader.pages[0], reader)
                aligned = aligned_profile(lines, contours, anchor, geometry)
            if aligned_expected:
                self.assertIsNotNone(aligned)
                self.assertEqual(tuple(map(len, aligned)), (17, 2))
            else:
                self.assertIsNone(aligned)

        evidence = geometry['pdfSectionEvidence']
        self.assertEqual(len(evidence['bindings']), 17)
        self.assertEqual(len(evidence['regionBindings']), 2)
        section, = (view for view in evidence['viewPartitions'] if view['id'] == 'section-view')
        return evidence, section

    def test_visible_profile_locates_all_edges_and_both_rings(self):
        evidence, section = self._review()
        self.assertEqual(section['status'], 'located')
        self.assertEqual(section['coordinateTransform'], [1, 0, 0, 1, 163, 177])
        self.assertIn('previewBounds', evidence)
        for rows, indices in ((evidence['bindings'], section['segmentIndices']),
                              (evidence['regionBindings'], section['contourIndices'])):
            for row in rows:
                self.assertEqual(row['status'], 'matched')
                self.assertEqual(len(row['candidateIndices']), 1)
            self.assertCountEqual([row['candidateIndices'][0] for row in rows], indices)
            self.assertEqual(len(set(indices)), len(rows))

    def _assert_rejected(self, **options):
        evidence, section = self._review(**options)
        self.assertEqual(section['status'], 'unresolved')
        self.assertNotIn('coordinateTransform', section)
        self.assertEqual(section['segmentIndices'], [])
        self.assertEqual(section['contourIndices'], [])
        self.assertNotIn('previewBounds', evidence)
        self.assertNotIn('previewBounds', section)
        for row in evidence['bindings'] + evidence['regionBindings']:
            self.assertEqual(row['status'], 'unmatched')
            self.assertEqual(row['candidateIndices'], [])
            self.assertEqual(row.get('candidates', []), [])
            self.assertNotIn('previewBounds', row)

    def test_transparent_top_line_blocks_fallback(self):
        self._assert_rejected(hide_top=True)

    def test_clipped_left_ring_blocks_fallback(self):
        self._assert_rejected(clip_left=True)

    def test_unpainted_right_ring_blocks_fallback(self):
        self._assert_rejected(paint_right=False)

    def test_transparent_top_line_without_model_bounds_blocks_anchor_fallback(self):
        self._assert_rejected(hide_top=True, with_bounds=False)

    def test_reordered_implicit_and_near_crop_edges_preserve_cad_order(self):
        evidence, section = self._review(reverse_order=True, implicit_close=True, crop_right=325)
        self.assertEqual(section['status'], 'located')
        self.assertEqual(section['segmentIndices'], list(range(17)))
        self.assertEqual(section['contourIndices'], [0, 1])
        for row in evidence['bindings'] + evidence['regionBindings']:
            self.assertEqual(row['status'], 'matched')
            self.assertIn('previewBounds', row)

    def test_competing_top_line_cannot_fall_back_to_bounds(self):
        self._assert_rejected(extra='263 220.1 m 315 220.1 l S', aligned_expected=False)


if __name__ == '__main__':
    unittest.main()
