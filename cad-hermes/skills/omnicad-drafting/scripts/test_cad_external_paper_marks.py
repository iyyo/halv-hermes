"""纸面标注穿越视口时的显示、避让和异常回退。"""

import unittest
from unittest.mock import patch
from xml.etree import ElementTree as ET

from cad_external_sheet import render
import test_cad_external_paper as paper
import test_cad_external_sheet as sample


class PaperMarkTests(unittest.TestCase):
    def setUp(self):
        self.case = paper.PaperTests()
        self.case.setUp()
        self.layout = self.case.paper
        self.window = self.case.window
        self.data = self.case.data
        self.data['items'] = self.data['items'][:1]
        self.data['items'][0]['position'] = {'x': .25, 'y': .5}
        self.original, = self.case.preview()['targets']
        self.assertNotIn('issue', self.original)

    def check_collision(self, entity):
        preview = self.case.preview()
        target, = preview['targets']
        self.assertEqual(target, {**self.original, 'issue': 'annotation'})
        root = ET.fromstring(preview['svg'])
        group = root.find(f'.//{{*}}g[@data-handle="{entity.dxf.handle}"]')
        self.assertIsNotNone(group)
        for fmt in ('svg', 'xlsx'):
            with self.assertRaisesRegex(ValueError, '原图标注'):
                render(self.case.doc, sample.DIGEST, {**self.data, 'format': fmt})
        return group

    def test_leader_both_ends_outside_and_automatic_reroute(self):
        leader = self.layout.add_leader([(100, -1000), (100, 1800)])
        before = list(leader.vertices)
        group = self.check_collision(leader)
        self.assertIsNotNone(group.find('{*}line'))
        self.assertIsNone(group.find('{*}polygon'))
        del self.data['items'][0]['position']
        preview = self.case.preview()
        self.assertNotIn('issue', preview['targets'][0])
        self.assertEqual(render(self.case.doc, sample.DIGEST, self.data), preview['svg'].encode())
        self.assertEqual(before, leader.vertices)

    def test_rotated_dimension_crossing_viewport(self):
        self.window.dxf.view_twist_angle = 90
        dim = self.layout.add_linear_dim(base=(100, 0), p1=(210, -100), p2=(210, 400), angle=90)
        dim.render()
        group = self.check_collision(dim.dimension)
        self.assertEqual(group.get('data-annotation'), 'DIMENSION')

    def test_partial_text_and_title_overlap_keep_visible_obstacles(self):
        label = self.layout.add_text('A' * 40, height=4).set_placement((9, 150))
        group = self.check_collision(label)
        self.assertEqual(group.find('{*}text').text, 'A' * 40)
        self.layout.delete_entity(label)
        leader = self.layout.add_leader([(100, 150), (340, 30)])
        self.check_collision(leader)

    def test_far_text_inside_large_viewport_does_not_change_fit(self):
        self.window.dxf.width = 30000
        self.window.dxf.height = 20000
        self.window.dxf.view_height = 10000
        self.layout.add_text('FAR_X', height=4).set_placement((10000, 150))
        self.layout.add_mtext('FAR_Y', dxfattribs={'char_height': 4}).set_location((210, 5000))
        self.layout.add_text('NEAR', height=4).set_placement((240, 170))
        result = self.case.preview()
        self.assertEqual(result['targets'], [self.original])
        self.assertIn('NEAR', result['svg'])
        self.assertNotIn('FAR_X', result['svg'])
        self.assertNotIn('FAR_Y', result['svg'])

    def test_missing_dimension_picture_and_invalid_leader_keep_preview_only(self):
        dim = self.layout.add_linear_dim(base=(100, 0), p1=(210, 100), p2=(210, 200), angle=90)
        self.case.blocked('纸面标注')
        self.layout.delete_entity(dim.dimension)
        self.layout.add_leader([(100, 150), (130, 220, 1)])
        self.case.blocked('纸面标注')

    def test_limit_and_invalid_coordinates_do_not_bypass_export_check(self):
        note = self.layout.add_text('NOTE', height=4).set_placement((150, 150))
        for limit in ('MAX_PARTS', 'MAX_POINTS'):
            with self.subTest(limit=limit), patch('cad_external_paper_marks.' + limit, 0):
                self.case.blocked('纸面标注')
        note.dxf.insert = (float('nan'), 150)
        self.case.blocked('纸面标注')
        self.layout.delete_entity(note)
        self.layout.add_mtext('NOTE', dxfattribs={'char_height': 1e7}).set_location((150, 150))
        self.case.blocked('纸面标注')
