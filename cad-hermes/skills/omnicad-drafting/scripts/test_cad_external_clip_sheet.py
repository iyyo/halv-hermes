"""非矩形视口下的端视归属、锁定气泡和双格式导出。"""

from math import dist
import unittest
from xml.etree import ElementTree as ET

from ezdxf.lldxf import const

from cad_external_sheet import render
import test_cad_external_paper as paper
import test_cad_external_sheet as sample


class ClipSheetTests(unittest.TestCase):
    def setUp(self):
        self.case = paper.PaperTests()
        self.case.setUp()
        self.window = self.case.window.dxf
        self.window.flags |= const.VSF_NON_RECTANGULAR_CLIPPING
        self.data = self.case.data

    def polygon(self, points):
        boundary = self.case.paper.add_lwpolyline(points, close=True)
        self.window.clipping_boundary_handle = boundary.dxf.handle

    def circle(self, radius):
        boundary = self.case.paper.add_circle((210, 150), radius)
        self.window.clipping_boundary_handle = boundary.dxf.handle

    def check_export(self, preview):
        self.assertFalse(any(t.get('issue') for t in preview['targets']))
        self.assertEqual(render(self.case.doc, sample.DIGEST, self.data), preview['svg'].encode())
        self.assertTrue(render(self.case.doc, sample.DIGEST, dict(self.data, format='xlsx')).startswith(b'PK'))

    def test_auto_repositions_inside_circle_and_locked_corner_rejects_both_exports(self):
        self.circle(115)
        preview = self.case.preview()
        self.check_export(preview)
        root = ET.fromstring(preview['svg'])
        boundary = root.find('.//{*}g[@data-frame]/{*}svg/{*}circle')
        for target in preview['targets']:
            offset = dist((target['x'], target['y']), sample.center(boundary))
            self.assertLessEqual(offset + target['r'] + 2, float(boundary.get('r')) + 1e-7)
        self.data['items'][0]['position'] = {'x': .26, 'y': .16}
        self.assertEqual(self.case.preview()['targets'][0]['issue'], 'viewport')
        for fmt in ('svg', 'xlsx'):
            with self.assertRaisesRegex(ValueError, '视口边界'):
                render(self.case.doc, sample.DIGEST, dict(self.data, format=fmt))

    def test_rotated_diamond_clips_geometry_and_rejects_locked_corner(self):
        self.polygon([(30, 150), (210, 20), (390, 150), (210, 280)])
        self.window.view_twist_angle = 90
        preview = self.case.preview()
        self.check_export(preview)
        root = ET.fromstring(preview['svg'])
        geometry = root.find('.//{*}g[@data-model-geometry]')
        key = root.find('.//{*}clipPath').get('id')
        self.assertEqual(geometry.get('clip-path'), f'url(#{key})')
        self.assertEqual(len(geometry.findall('{*}circle')), 3)
        self.data['items'][0]['position'] = {'x': .2, 'y': .15}
        self.assertEqual(self.case.preview()['targets'][0]['issue'], 'viewport')

    def test_notched_viewport_rejects_leader_crossing_gap_between_valid_ends(self):
        self.polygon([(30, 20), (390, 20), (390, 280), (338, 280),
                      (338, 138), (320, 138), (320, 280), (30, 280)])
        self.data['items'] = self.data['items'][:1]
        item, = self.data['items']
        item['position'] = {'x': .84, 'y': .5}
        self.assertEqual(self.case.preview()['targets'][0]['issue'], 'viewport')
        for fmt in ('svg', 'xlsx'):
            with self.assertRaisesRegex(ValueError, '视口边界'):
                render(self.case.doc, sample.DIGEST, dict(self.data, format=fmt))
        del item['position']
        self.check_export(self.case.preview())

    def test_outer_circle_cropped_despite_complete_bounding_rectangle(self):
        self.polygon([(30, 20), (390, 20), (30, 280)])
        self.case.blocked('被视口裁切')
        self.circle(89)
        self.case.blocked('被视口裁切')
        alternate = self.case.paper.add_viewport((210, 150), (360, 260), (0, 0), 130)
        complete = self.case.preview()
        self.assertNotIn('viewportChoices', complete)
        self.assertIn(f'data-viewport="{alternate.dxf.handle}"', complete['svg'])
        self.check_export(complete)

    def test_disjoint_triangle_does_not_override_model(self):
        self.polygon([(30, 20), (75, 20), (30, 80)])
        preview = self.case.preview()
        self.assertNotIn('data-viewport', preview['svg'])
        self.check_export(preview)
