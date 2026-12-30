"""曲线视口回读、实际边界裁剪和气泡碰撞。"""

import unittest
from xml.etree import ElementTree as ET

from ezdxf.math import Vec2

from cad_external_clip import paper_clip
from cad_dwg_precision import precision_review
from cad_external_ellipse import EllipseClip
from cad_external_sheet import render
from cad_external_viewport import viewports
from test_cad_external_viewport import round_trip
from test_cad_section import tool
import test_cad_external_clip_sheet as fixture
import test_cad_external_sheet as sample


NOTCH = [(30, 20, 0), (390, 20, 0), (390, 280, 0), (338, 280, 0),
         (338, 154, -1), (320, 154, 0), (320, 280, 0), (30, 280, 0)]


class CurvedClipTests(unittest.TestCase):
    def setUp(self):
        self.fixture = fixture.ClipSheetTests()
        self.fixture.setUp()
        self.case = self.fixture.case
        self.paper = self.case.paper
        self.window = self.fixture.window

    def bind(self, entity):
        self.window.clipping_boundary_handle = entity.dxf.handle
        return viewports(self.case.doc, self.paper)[0].clip

    def test_arc_cuts_only_middle_of_locked_leader(self):
        clip = self.bind(self.paper.add_lwpolyline(NOTCH, 'xyb', close=True))
        self.assertTrue(clip.contains((45, 0), 1))
        self.assertTrue(clip.contains((79, 0), 4))
        self.assertFalse(clip.contains_segment((45, 0), (79, 0)))
        self.case.data['items'] = self.case.data['items'][:1]
        item, = self.case.data['items']
        item['position'] = {'x': .84, 'y': .5}
        self.assertEqual(self.case.preview()['targets'][0]['issue'], 'viewport')
        for fmt in ('svg', 'xlsx'):
            with self.assertRaisesRegex(ValueError, '视口边界'):
                render(self.case.doc, sample.DIGEST, dict(self.case.data, format=fmt))
        del item['position']
        result = self.case.preview()
        self.fixture.check_export(result)
        svg = ET.fromstring(result['svg'])
        path = svg.find('.//{*}clipPath/{*}path')
        self.assertIn(' 0 0 1 ', path.get('d'))
        self.assertIn('含弧视口', result['svg'])

    def test_classic_polyline_and_lightweight_agree_and_honor_extrema(self):
        classic = self.paper.add_polyline2d([p[:2] for p in NOTCH], close=True)
        classic.vertices[4].dxf.bulge = -1
        self.assertEqual(self.bind(classic), self.bind(self.paper.add_lwpolyline(NOTCH, 'xyb', close=True)))
        classic.vertices[0].dxf.bulge = .01
        with self.assertRaisesRegex(ValueError, '超出纸面视口'):
            self.bind(classic)

    def test_rotated_ellipse_and_circle_clipping(self):
        self.window.view_twist_angle = 90
        ellipse = self.paper.add_ellipse((210, 150), (125, 40), .8)
        clip = self.bind(ellipse)
        self.assertTrue(clip.major.isclose((20, -62.5)))
        result = self.case.preview()
        self.fixture.check_export(result)
        svg = ET.fromstring(result['svg'])
        shape = svg.find('.//{*}clipPath/{*}ellipse')
        self.assertAlmostEqual(float(shape.get('ry')) / float(shape.get('rx')), .8)
        self.assertIn('椭圆视口', result['svg'])
        ellipse.dxf.ratio = .65
        self.case.blocked('被视口裁切')
        ellipse.dxf.major_axis = (180, 10)
        with self.assertRaisesRegex(ValueError, '超出纸面视口'):
            paper_clip(ellipse, (30, 20, 390, 280))

    def test_ellipse_exact_clearance_near_axis_and_tangent(self):
        clip = EllipseClip(Vec2(0, 0), Vec2(5, 0), .6)
        self.assertTrue(clip.contains((0, 0), 3))
        self.assertFalse(clip.contains((2, 0), 2.6))
        self.assertTrue(clip.contains((2, 0), 2.598))
        normal = Vec2(3 / 25, 2.4 / 9).normalize()
        point = Vec2(3, 2.4)
        self.assertTrue(clip.contains(point - normal, 1))
        self.assertFalse(clip.overlaps(point + normal, 1))
        self.assertTrue(clip.overlaps(point + normal, 1.001))
        self.assertFalse(clip.contains_segment(point, (0, 0), .01))

    @unittest.skipUnless(tool('dxf2dwg') and tool('dwgread'), '需要 LibreDWG')
    def test_dwg_round_trip_and_options(self):
        self.bind(self.paper.add_lwpolyline(NOTCH, 'xyb', close=True))
        ellipse = self.paper.add_ellipse((210, 150), (125, 40), .8)
        extra = self.paper.add_viewport((210, 150), (360, 260), (0, 0), 130)
        extra.dxf.flags = self.window.flags
        extra.dxf.clipping_boundary_handle = ellipse.dxf.handle
        doc = round_trip(self.case.doc)
        self.assertEqual(viewports(doc, doc.layout()), viewports(self.case.doc, self.paper))
        self.case.doc = doc
        self.case.data.update(sample.payload(precision_review(doc)['viewMatches']))
        self.assertEqual(len(self.case.data['items']), 3)
        choices, = self.case.preview()['viewportChoices']
        self.assertEqual([row['clip'] for row in choices['options']], ['arc', 'ellipse'])
        for option in choices['options']:
            self.case.data['viewports'] = {choices['path']: option['handle']}
            self.fixture.check_export(self.case.preview())
