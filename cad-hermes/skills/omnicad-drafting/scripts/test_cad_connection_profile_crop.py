"""Q944F 14BF regression using a synthetic eight-hole end and two side contours."""

from itertools import pairwise
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from pypdf import PdfWriter
from pypdf.generic import DecodedStreamObject, RectangleObject

from cad_valve_connection import GEOMETRY_LAYER, connection_geometry
from cad_valve_connection_match import attach_connection_pdf
from test_cad_valve_connection_match import _drawing, _view


# The synthetic end maps (17, 23) to (180, 200) at scale 1. Keep the original
# isolated stroke's PDF coordinates and the plotter's 0.12 pt spacing.
TOP = ((498, 442.08), (662.4, 442.08))
LEFT = [(406, 350), (409, 350), (409, 392), (438, 392),
        (438, 143), (409, 143), (409, 186), (406, 186)]
RIGHT = [(1160 - x, y) for x, y in LEFT]


def _geometry():
    def model_point(point):
        x, y = point
        return x - 163, y - 177

    model = _drawing()
    space = model.modelspace()
    top, = space.query('LINE')
    top.dxf.start, top.dxf.end = map(model_point, TOP)
    for loop in (LEFT, RIGHT):
        for a, b in pairwise(loop + loop[:1]):
            space.add_line(model_point(a), model_point(b), dxfattribs={'layer': GEOMETRY_LAYER})
    return connection_geometry(model), top.dxf.handle


def _review(crop_top, *, competing=False, rotation=0):
    geometry, handle = _geometry()
    writer = PdfWriter()
    writer.add_blank_page(width=842, height=595)
    page = writer.add_blank_page(width=842, height=595)
    page.cropbox = RectangleObject((20, 100, 770, crop_top))
    page.rotate(rotation)
    paths = [_view(scale=1)]
    for loop in (RIGHT, LEFT):
        paths.append(' '.join(f'{x} {y} {"l" if i else "m"}' for i, (x, y) in enumerate(loop)) + ' s')
    paths.append('498 442.08 m 662.4 442.08 l S')
    if competing:
        paths.append('498 442.20 m 662.4 442.20 l S')
    stream = DecodedStreamObject()
    stream.set_data('\n'.join(paths).encode('ascii'))
    page.replace_contents(stream)
    with TemporaryDirectory() as folder:
        pdf = Path(folder) / 'cropped.pdf'
        writer.write(pdf)
        attach_connection_pdf(pdf, geometry)
    return geometry, handle


class ProfileCropTests(unittest.TestCase):
    def _section(self, crop_top, **options):
        geometry, handle = _review(crop_top, **options)
        self.assertEqual(geometry['pageAnchor']['page'], 2)
        self.assertEqual(geometry['pageAnchor']['method'], 'vector-hole-pattern')
        evidence = geometry['pdfSectionEvidence']
        self.assertEqual(evidence['page'], 2)
        self.assertEqual(len(evidence['bindings']), 17)
        self.assertEqual(len(evidence['regionBindings']), 2)
        section, = (v for v in evidence['viewPartitions'] if v['id'] == 'section-view')
        top, = (row for row in evidence['bindings'] if row['handle'] == handle)
        return evidence, section, top

    def test_visible_isolated_line_survives_the_margin(self):
        for crop_top, rotation in ((466.09, 0), (466.08, 0), (450, 90)):
            with self.subTest(crop_top=crop_top, rotation=rotation):
                evidence, section, top = self._section(crop_top, rotation=rotation)
                self.assertEqual(section['status'], 'located')
                self.assertEqual(section['segmentIndices'], list(range(17)))
                self.assertEqual(section['contourIndices'], [0, 1])
                for row in evidence['bindings'] + evidence['regionBindings']:
                    self.assertEqual(row['status'], 'matched')
                    self.assertIn('previewBounds', row)
                index, = top['candidateIndices']
                line = evidence['segments'][index]
                self.assertCountEqual([tuple(line['start']), tuple(line['end'])], TOP)

    def _assert_unresolved(self, crop_top, **options):
        evidence, section, _ = self._section(crop_top, **options)
        self.assertEqual(section['status'], 'unresolved')
        self.assertEqual(section['segmentIndices'], [])
        self.assertEqual(section['contourIndices'], [])
        self.assertNotIn('coordinateTransform', section)
        self.assertNotIn('previewBounds', evidence)
        for row in evidence['bindings'] + evidence['regionBindings']:
            self.assertEqual(row['status'], 'unmatched')
            self.assertEqual(row['candidateIndices'], [])
            self.assertNotIn('previewBounds', row)

    def test_crop_cannot_hide_a_competing_visible_line(self):
        # At 466.15 the two fully visible lines straddle the old 24 pt frame cutoff.
        for crop_top, rotation in ((466.21, 0), (466.15, 0), (466.09, 90)):
            with self.subTest(crop_top=crop_top, rotation=rotation):
                self._assert_unresolved(crop_top, competing=True, rotation=rotation)

    def test_actually_cropped_line_cannot_complete_the_profile(self):
        self._assert_unresolved(441)


if __name__ == '__main__':
    unittest.main()
