"""非矩形图框必须按实边归属、排布并复核两种导出。"""

import unittest
from xml.etree import ElementTree as ET

from ezdxf.lldxf import const

from cad_external_sheet import render
import test_cad_external_frame_view as model
import test_cad_external_paper as paper
import test_cad_external_sheet as sample


class OutlineSheetTests(unittest.TestCase):
    def setUp(self):
        self.case = model.SheetFrameTests()
        self.case.setUp()
        self.data = self.case.data()
        self.doc = self.case.doc

    def add(self, points):
        return self.case.border.add_lwpolyline(points, close=True)

    def blocked(self, message, reason='frame'):
        preview = self.case.preview(self.data)
        self.assertIn(message, preview['svg'])
        self.assertEqual(preview['targets'][0].get('issue'), reason)
        for fmt in ('svg', 'xlsx'):
            with self.assertRaisesRegex(ValueError, message):
                render(self.doc, sample.DIGEST, dict(self.data, format=fmt))

    def test_leader_crosses_notch_with_both_ends_inside(self):
        self.add([(-100, -75), (100, -75), (100, 75), (64, 75),
                  (64, -6), (55, -6), (55, 75), (-100, 75)])
        item, = self.data['items']
        item['position'] = {'x': .85, 'y': .5}
        # 端点在 x=45 和 x≈81，整颗气泡位于凹槽右侧。
        self.blocked('图框', 'leaderFrame')
        item['position'] = {'x': .75, 'y': .5}
        self.blocked('图框', 'outsideFrame')
        item['position'] = {'x': .85, 'y': .85}
        self.assertNotIn('issue', self.case.preview(self.data)['targets'][0])
        del item['position']
        preview = self.case.preview(self.data)
        self.assertNotIn('issue', preview['targets'][0])
        self.assertEqual(render(self.doc, sample.DIGEST, self.data), preview['svg'].encode())
        self.assertTrue(render(self.doc, sample.DIGEST, dict(self.data, format='xlsx')).startswith(b'PK'))

    def test_notch_cuts_outer_rim_and_cannot_fall_back_to_larger_rectangle(self):
        self.case.box((-120, -120, 120, 120))
        self.add([(-90, -90), (90, -90), (90, 90), (30, 90),
                  (30, 15), (20, 15), (20, 90), (-90, 90)])
        self.blocked('超出图框')

    def test_center_outside_but_rim_intersects_concave_border(self):
        self.add([(-90, -90), (90, -90), (90, 90), (30, 90),
                  (30, -30), (-30, -30), (-30, 90), (-90, 90)])
        self.blocked('超出图框')

    def test_inner_cut_corner_wins_same_bounds_but_crossing_edges_block(self):
        self.case.box((-90, -90, 90, 90))
        inner = self.add([(-90, -90), (90, -90), (90, 55), (50, 90), (-90, 90)])
        preview = self.case.preview(self.data)
        group = ET.fromstring(preview['svg']).find('.//{*}g[@data-frame]')
        self.assertTrue(group.get('data-frame').endswith('/' + inner.dxf.handle))
        self.assertIsNotNone(group.find('.//{*}polygon[@data-frame-outline]'))
        self.add([(-90, -90), (90, -90), (90, 90), (-45, 90), (-90, 50)])
        self.blocked('多个图框')

    def test_model_and_paper_outlines_are_both_enforced_after_turn(self):
        case = paper.PaperTests()
        case.setUp()
        case.window.dxf.view_twist_angle = 90
        case.data['items'] = case.data['items'][:1]
        case.doc.modelspace().add_lwpolyline(
            [(-90, -90), (90, -90), (90, 90), (12, 90), (12, 53), (-12, 53), (-12, 90), (-90, 90)],
            close=True, dxfattribs={'layer': 'SHEET_BORDER'})
        case.paper.add_lwpolyline(
            [(20, 15), (400, 15), (400, 130), (320, 130), (320, 170), (400, 170), (400, 282), (20, 282)],
            close=True, dxfattribs={'layer': 'SHEET_BORDER'})
        preview = case.preview()
        self.assertFalse(preview['targets'][0].get('issue'))
        group = ET.fromstring(preview['svg']).find('.//{*}g[@data-frame]')
        ids = {e.get('id') for e in group.findall('.//{*}clipPath')}
        self.assertEqual(len(ids), 3)
        masked = group.findall('.//{*}g[@clip-path]')
        self.assertEqual(len(masked), 6)
        self.assertEqual({e.get('clip-path') for e in masked}, {f'url(#{key})' for key in ids})
        self.assertEqual(render(case.doc, sample.DIGEST, case.data), preview['svg'].encode())
        for x in (.24, .76):
            case.data['items'][0]['position'] = {'x': x, 'y': .5}
            self.assertEqual(case.preview()['targets'][0].get('issue'), 'outsideFrame')
            for fmt in ('svg', 'xlsx'):
                with self.assertRaisesRegex(ValueError, '图框'):
                    render(case.doc, sample.DIGEST, dict(case.data, format=fmt))

    def test_clipping_polygon_on_border_layer_does_not_replace_paper_frame(self):
        case = paper.PaperTests()
        case.setUp()
        case.paper.delete_entity(case.window)
        border = next(entity for entity in case.paper if entity.dxf.layer == 'SHEET_BORDER')
        clip = case.paper.add_lwpolyline([(30, 20), (390, 20), (390, 240), (330, 280), (30, 280)],
                                         close=True, dxfattribs={'layer': 'SHEET_BORDER'})
        window = case.paper.add_viewport((210, 150), (360, 260), (0, 0), 130)
        window.dxf.flags |= const.VSF_NON_RECTANGULAR_CLIPPING
        window.dxf.clipping_boundary_handle = clip.dxf.handle
        preview = case.preview()
        self.assertIn(f'纸面图框 {border.dxf.handle}', preview['svg'])
        self.assertIn('data-reserved="title"', preview['svg'])
        self.assertEqual(render(case.doc, sample.DIGEST, case.data), preview['svg'].encode())
