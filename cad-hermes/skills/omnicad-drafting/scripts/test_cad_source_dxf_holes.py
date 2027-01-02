"""Original-page hole positions from model geometry, including the Q944F source drawings."""

from math import cos, sin, tau
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import ezdxf
from ezdxf.xclip import XClip

from cad_dwg_precision import read_source
from cad_dxf_dimension_candidates import _page_bounds
from cad_source_dxf_holes import _model_circles, dxf_hole_rings
from cad_source_hole_rings import hole_rings
from deliver_drawing import read_dwg


DRAWINGS = Path.home() / 'Desktop' / '1202halv' / 'Q944F-40C_DN80_CAD'
POINTS = [(20, -5), (5, -10), (0, 5), (15, 10)]


class DxfHoleTests(unittest.TestCase):
    def setUp(self):
        self.doc = ezdxf.new()
        self.model = self.doc.modelspace()

    def test_original_centers_use_preview_width_and_top_down_height(self):
        self.model.add_line((-30, -50), (170, 50))
        measured = [(20.012, -5), *POINTS[1:]]
        for point in reversed(measured):
            self.model.add_circle(point, 2)
        with patch('cad_source_hole_rings.hole_rings', wraps=hole_rings) as detect:
            ring, = dxf_hole_rings(self.doc)
        circles, aspect = detect.call_args.args
        width = 214  # 200 plus the two 3.5% margins used by the preview.
        height = width * 8.27 / 11.69
        self.assertAlmostEqual(aspect, width / height)
        self.assertEqual(len(circles), 4)
        for _, _, radius in circles:
            self.assertAlmostEqual(radius, 2 / width)
        for point, (x, y) in zip(ring, measured, strict=True):
            self.assertEqual(set(point), {'x', 'y'})
            self.assertAlmostEqual(point['x'], (x + 37) / width)
            self.assertAlmostEqual(point['y'], .5 - y / height)

    def test_nested_rotated_instances_use_block_bases_and_uniform_scale(self):
        part = self.doc.blocks.new('part', base_point=(5, 7))
        for x, y in POINTS:
            part.add_circle((x + 5, y + 7), 1)
        view = self.doc.blocks.new('view')
        view.add_blockref('part', (10, 20), dxfattribs={'xscale': 2, 'yscale': 2})
        self.model.add_blockref('view', (100, 0), dxfattribs={'rotation': 90})
        self.model.add_blockref('part', (300, 0), dxfattribs={'xscale': 2})
        self.model.add_blockref('part', (400, 0), dxfattribs={'invisible': 1})
        clipped = self.model.add_blockref('part', (500, 0))
        XClip(clipped).set_block_clipping_path([(0, 0), (10, 10)])
        actual = _model_circles(self.doc)
        for (x, y, radius), (u, v) in zip(actual, POINTS, strict=True):
            self.assertAlmostEqual(x, 80 - 2 * v)
            self.assertAlmostEqual(y, 10 + 2 * u)
            self.assertEqual(radius, 2)
        self.assertEqual([len(group) for group in dxf_hole_rings(self.doc)], [4])

    def test_hidden_and_non_planar_circles_cannot_complete_a_ring(self):
        self.doc.layers.add('off').off()
        self.doc.layers.add('frozen').freeze()
        for point in POINTS[:-1]:
            self.model.add_circle(point, 1)
        for attrs in [{'layer': 'off'}, {'layer': 'frozen'}, {'invisible': 1},
                      {'linetype': 'DASHED'}, {'extrusion': (.3, .4, 1)}]:
            self.model.add_circle(POINTS[-1], 1, dxfattribs=attrs)
        self.model.add_arc(POINTS[-1], 1, 0, 355)
        self.assertEqual(len(_model_circles(self.doc)), 3)
        self.assertEqual(dxf_hole_rings(self.doc), [])

    def test_assembly_numbers_and_insert_attributes_are_not_holes(self):
        self.doc.layers.add('装配序号')
        marker = self.doc.blocks.new('mark')
        marker.add_circle((0, 0), 2)
        marker.add_attdef('NUMBER', (0, 0))
        for index, (x, y) in enumerate(POINTS, 1):
            self.model.add_circle((x, y), 2)
            self.model.add_text(str(index), height=1).set_placement((x, y))
            self.model.add_circle((x + 30, y), 2, dxfattribs={'layer': '装配序号'})
            ref = self.model.add_blockref('mark', (x + 60, y))
            ref.add_attrib('NUMBER', str(index), (x + 60, y))
            self.model.add_circle((x + 90, y), 2)
            self.model.add_mtext(str(index), dxfattribs={'char_height': 1, 'insert': (x + 90, y)})
        self.assertEqual(_model_circles(self.doc), [])
        self.assertEqual(dxf_hole_rings(self.doc), [])

    def test_closed_chords_and_semicircles_must_trace_a_whole_circle(self):
        for x, y in POINTS:
            vertices = [(x + cos(tau * i / 24), y + sin(tau * i / 24)) for i in range(24)]
            self.model.add_lwpolyline(vertices, close=True)
            self.model.add_lwpolyline([(x + 39, y, 1), (x + 41, y, 1)], format='xyb', close=True)
            self.model.add_lwpolyline([(a + 80, b) for a, b in vertices])
            missing = [(x + 120 + cos(tau * i / 32), y + sin(tau * i / 32)) for i in range(31)]
            self.model.add_polyline2d(missing, close=True)
            self.model.add_lwpolyline([(a + 160, 2 * b) for a, b in vertices], close=True)
        self.assertEqual(len(_model_circles(self.doc)), 8)
        self.assertEqual([len(group) for group in dxf_hole_rings(self.doc)], [4, 4])

    def test_scan_limit_discards_partial_evidence(self):
        for point in POINTS:
            self.model.add_circle(point, 1)
        extra = self.doc.blocks.new('extra')
        extra.add_circle((0, 0), 1)
        self.model.add_blockref('extra', (100, 0))
        with patch('cad_source_dxf_holes.MAX_ENTITIES', len(self.model)):
            self.assertEqual(dxf_hole_rings(self.doc), [])

    @unittest.skipUnless(DRAWINGS.is_dir() and os.getenv('HALV_CAD_DWGREAD'), 'Q944F DWGs or reader unavailable')
    def test_q944f_candidates_map_back_to_the_original_circle_entities(self):
        for suffix, counts in [('', [8, 6]), ('_clean', [6]), ('_full', [6]), ('_尺寸校准', [])]:
            with self.subTest(suffix=suffix), TemporaryDirectory() as temp:
                path = DRAWINGS / f'Q944F-40C_DN80{suffix}.dwg'
                doc, _ = read_source(path, Path(temp), read_dwg)
                rings = dxf_hole_rings(doc)
                self.assertEqual([len(group) for group in rings], counts)
                if not counts:
                    # Six closed contours survive calibration, but the spacing is distorted.
                    self.assertEqual(sum(7 < r < 8 for _, _, r in _model_circles(doc)), 6)
                    continue
                left, bottom, right, top = _page_bounds(doc, None)
                centers = [(c.dxf.center.x, c.dxf.center.y) for c in doc.modelspace().query('CIRCLE')
                           if 1.5 < c.dxf.radius < 1.6 or c.dxf.radius == 9]
                expected = [((x - left) / (right - left), (top - y) / (top - bottom)) for x, y in centers]
                self.assertCountEqual([(p['x'], p['y']) for ring in rings for p in ring], expected)


if __name__ == '__main__':
    unittest.main()
