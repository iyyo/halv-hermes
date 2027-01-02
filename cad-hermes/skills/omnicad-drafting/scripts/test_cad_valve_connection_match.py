"""Paired connection views must agree in one unrotated model-to-page transform."""

from math import cos, radians, sin, tau
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import ezdxf
from pypdf import PdfWriter
from pypdf.generic import DecodedStreamObject, NameObject, NumberObject, RectangleObject

from cad_dwg_precision import inspect_files
from cad_valve_connection import GEOMETRY_LAYER, NOTES_LAYER, connection_geometry
from cad_valve_connection_match import match_connection_page


def _point(angle, pitch=56):
    return pitch * cos(radians(angle)), pitch * sin(radians(angle))


def _drawing():
    doc = ezdxf.new(units=4)
    doc.layers.add(GEOMETRY_LAYER)
    doc.layers.add(NOTES_LAYER)
    model = doc.modelspace()
    for radius, layer in [(75, GEOMETRY_LAYER), (38, GEOMETRY_LAYER), (56, NOTES_LAYER)]:
        model.add_circle((17, 23), radius, dxfattribs={'layer': layer})
    for index in range(8):
        x, y = _point(11 + index * 45)
        model.add_circle((17 + x, 23 + y), 6, dxfattribs={'layer': GEOMETRY_LAYER})
    model.add_line((110, 10), (130, 10), dxfattribs={'layer': GEOMETRY_LAYER})
    return doc


def _circle(x, y, radius):
    points = [(x + radius * cos(i * tau / 24), y + radius * sin(i * tau / 24)) for i in range(24)]
    path = ' '.join(f'{u:.6f} {v:.6f} {"l" if i else "m"}' for i, (u, v) in enumerate(points))
    return path + ' h S\n'


def _view(*, x=180, scale=1.5, outer=75, inner=38, pitch=56, track=56, count=8,
          angle=11, radius=6, drift=0, extra=''):
    paths = [_circle(0, 0, r) for r in (outer, inner, track) if r]
    for i in range(count):
        u, v = _point(angle + i * 360 / count, pitch)
        paths.append(_circle(u + (drift if i == 2 else 0), v, radius))
    return f'q {scale} 0 0 {scale} {x} 200 cm\n' + ''.join(paths) + extra + 'Q\n'


class ConnectionMatchTests(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.pdf = Path(folder.name) / 'paired.pdf'
        self.doc = _drawing()
        self.geometry = connection_geometry(self.doc)

    def pages(self, *views, crop=None, rotation=0):
        writer = PdfWriter()
        for view in views:
            page = writer.add_blank_page(width=800, height=480)
            if crop:
                page.cropbox = RectangleObject(crop)
            page[NameObject('/Rotate')] = NumberObject(rotation)
            stream = DecodedStreamObject()
            stream.set_data(view.encode('ascii'))
            page.replace_contents(stream)
        writer.write(self.pdf)
        return self.pdf

    def assert_bounds(self, anchor, expected):
        for actual, edge in zip(anchor['boundsRatio'], expected, strict=True):
            self.assertAlmostEqual(actual, edge, places=12)

    def test_inspection_binds_section_on_unique_page_despite_larger_decoys(self):
        dxf = self.pdf.with_suffix('.dxf')
        self.doc.saveas(dxf)
        decoy = _view(count=6, scale=2, x=570)
        pdf = self.pages(decoy, decoy + _view(extra='93 -13 m 113 -13 l S\n'))
        geometry = inspect_files(dxf, pdf)['connectionGeometry']
        anchor = geometry['pageAnchor']
        self.assertEqual(anchor['method'], 'vector-hole-pattern')
        self.assertEqual(anchor['page'], 2)
        self.assertEqual(anchor['pdfCenter'], [180, 200])
        self.assertEqual(anchor['modelCenter'], [17, 23])
        self.assertAlmostEqual(anchor['pointsPerUnit'], 1.5)
        self.assert_bounds(anchor, [67.5 / 800, 167.5 / 480, 292.5 / 800, 392.5 / 480])
        self.assertEqual(geometry['pdfSectionEvidence']['page'], 2)

    def test_outer_bounds_follow_rotated_crop_without_moving_raw_center(self):
        # The 120 pt diameter is centred at (150, 160) above the lower-left crop corner.
        for rotation, expected in [
            (0, [.15, .45, .35, .75]),
            (90, [.25, .15, .55, .35]),
            (180, [.65, .25, .85, .55]),
            (-90, [.45, .65, .75, .85]),
        ]:
            with self.subTest(rotation=rotation):
                pdf = self.pages(_view(scale=.8), crop=(30, 40, 630, 440), rotation=rotation)
                anchor = match_connection_page(pdf, self.geometry)
                self.assertEqual(anchor['pdfCenter'], [180, 200])
                self.assertEqual(anchor['pointsPerUnit'], .8)
                self.assert_bounds(anchor, expected)

    def test_unknown_preview_rotation_omits_only_bounds(self):
        anchor = match_connection_page(self.pages(_view(), rotation=45), self.geometry)
        self.assertEqual(anchor['method'], 'vector-hole-pattern')
        self.assertNotIn('boundsRatio', anchor)

    def test_rejects_incomplete_or_conflicting_geometry(self):
        for change in [
            {'count': 0}, {'count': 6}, {'count': 16}, {'angle': 0}, {'angle': -11},
            {'outer': 76}, {'inner': 39}, {'inner': 0}, {'track': 55}, {'pitch': 55},
            {'radius': 6.5}, {'drift': 1}, {'extra': _circle(56, 0, 3)},
        ]:
            with self.subTest(change=change):
                self.assertIsNone(match_connection_page(self.pages(_view(**change)), self.geometry))

    def test_hole_centres_prove_pitch_when_construction_circle_is_omitted(self):
        anchor = match_connection_page(self.pages(_view(track=None, scale=.8, x=330)), self.geometry)
        self.assertEqual(anchor['pdfCenter'], [330, 200])
        self.assertAlmostEqual(anchor['pointsPerUnit'], .8)

    def test_no_arbitrary_choice_between_views_or_pages(self):
        other = _view(x=530, scale=2)
        for pages in [(_view(), other), (_view() + other,), (other, _view())]:
            with self.subTest(pages=len(pages)):
                self.assertIsNone(match_connection_page(self.pages(*pages), self.geometry))

    def test_ambiguous_attachment_keeps_cad_evidence_without_binding_a_section(self):
        dxf = self.pdf.with_suffix('.dxf')
        self.doc.saveas(dxf)
        report = inspect_files(dxf, self.pages(_view(), _view()))
        geometry = report['connectionGeometry']
        self.assertEqual(geometry['connectionEnd']['holeCount'], 8)
        self.assertNotIn('pageAnchor', geometry)
        self.assertNotIn('pdfSectionEvidence', geometry)

    def test_hidden_or_clipped_hole_cannot_complete_the_ring(self):
        view = _view()
        hole = _circle(*_point(11), 6)
        for replacement in [hole.replace('h S', 'h n'), 'q -80 -80 100 160 re W n ' + hole + 'Q\n']:
            pdf = self.pages(view.replace(hole, replacement), view)
            self.assertEqual(match_connection_page(pdf, self.geometry)['page'], 2)

    def test_cannot_claim_unique_match_after_a_partial_scan(self):
        pdf = self.pages(_view(), _view(count=6))
        with patch('cad_valve_connection_match.MAX_CONTENT_BYTES', len(_view()) + 1):
            self.assertIsNone(match_connection_page(pdf, self.geometry))


if __name__ == '__main__':
    unittest.main()
