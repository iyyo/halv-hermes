"""旋转缩放后的端视块仍按纸面原位显示标注、视口边界和图签。"""

import unittest
from xml.etree import ElementTree as ET

import ezdxf
from ezdxf.math import Vec2

from cad_external_annotations import Annotations
from cad_external_frame import Frame
from cad_external_frame_view import FrameAssignmentError, assigned_frame, project_frame
from cad_external_paper import paper_views, placement
from cad_external_paper_marks import paper_marks
from cad_external_sheet import render
from cad_external_views import _view
import test_cad_external_paper as paper
import test_cad_external_sheet as sample


class PaperViewTransformTests(unittest.TestCase):
    def setUp(self):
        self.doc = ezdxf.new()
        self.face = self.doc.blocks.new('端视', base_point=(5, 3))
        self.circle = self.face.add_circle((5, 3), 10)
        self.ref = self.doc.modelspace().add_blockref('端视', (120, 70, 4))
        self.layout = self.doc.layouts.get('Layout1')
        self.layout.page_setup(size=(420, 297), margins=(0, 0, 0, 0), units='mm')
        self.window = self.layout.add_viewport((210, 150), (360, 260), (0, 0), 130)
        self.window.dxf.view_target_point = (120, 70, 4)

    def source(self, rotation, scale):
        self.ref.dxf.rotation = rotation
        self.ref.dxf.xscale = self.ref.dxf.yscale = scale
        matrix = self.ref.matrix44()
        insert = {'path': [self.ref.dxf.handle], 'name': self.face.name, 'localToModel': list(matrix)}
        return _view(self.doc, insert), insert

    def test_sheet_applies_both_turns_once_and_keeps_paper_obstacles(self):
        case = paper.PaperTests()
        case.setUp()
        group = case.fixture.first.dxf
        group.insert = (120, 70)
        group.rotation = 270
        group.xscale = group.yscale = 2
        case.window.dxf.view_target_point = (120, 70, 0)
        case.window.dxf.view_twist_angle = 90
        case.window.dxf.view_height = 260
        case.data = sample.payload(sample.precision_review(case.doc)['viewMatches'])
        case.paper.add_text('PAPER', height=4).set_placement((235, 175))
        result = case.preview()
        outer, _, hole = result['targets']
        scale = outer['radius'] / 45
        self.assertAlmostEqual(hole['cx'], outer['cx'] + 35 * scale)
        self.assertAlmostEqual(hole['cy'], outer['cy'])
        root = ET.fromstring(result['svg'])
        text = next(e for e in root.findall('.//{*}text') if e.text == 'PAPER')
        self.assertAlmostEqual(float(text.get('x')), outer['cx'] + 12.5 * scale)
        self.assertAlmostEqual(float(text.get('y')), outer['cy'] - 12.5 * scale)
        self.assertEqual(render(case.doc, sample.DIGEST, case.data), result['svg'].encode())
        case.data['items'] = case.data['items'][:1]
        case.data['items'][0]['position'] = {'x': .25, 'y': .5}
        self.assertNotIn('issue', case.preview()['targets'][0])
        case.paper.add_leader([(100, -1000), (100, 1800)])
        self.assertEqual(case.preview()['targets'][0]['issue'], 'annotation')

    def test_model_frame_and_viewport_containment_use_scaled_radius(self):
        frame = Frame('AF', (), (110, 60, 130, 80), 4)
        view, insert = self.source(90, 2)
        with self.assertRaisesRegex(FrameAssignmentError, '超出图框'):
            assigned_frame(view, insert, [frame])
        self.window.dxf.view_height = 30
        with self.assertRaisesRegex(FrameAssignmentError, '裁切'):
            placement(self.doc, view, insert, [], paper_views(self.doc))
        self.window.dxf.view_center_point = (0, 30)
        with self.assertRaisesRegex(FrameAssignmentError, '裁切'):
            placement(self.doc, view, insert, [], paper_views(self.doc))
        view, insert = self.source(270, .5)
        self.assertIsNone(placement(self.doc, view, insert, [], paper_views(self.doc)).viewport)
        self.window.dxf.view_center_point = (0, 0)
        self.window.dxf.view_height = 10
        self.assertIsNotNone(placement(self.doc, view, insert, [], paper_views(self.doc)).viewport)
        small = Frame('BB', (), (115, 65, 125, 75), 4)
        self.assertIs(assigned_frame(view, insert, [small]), small)

    def test_only_complete_viewports_are_offered(self):
        view, insert = self.source(180, 2)
        self.layout.add_viewport((100, 100), (100, 100), (120, 70), 30)
        second = self.layout.add_viewport((100, 100), (100, 100), (0, 0), 40)
        second.dxf.view_target_point = (120, 70, 4)
        second.dxf.view_twist_angle = 270
        choices = []
        page = placement(self.doc, view, insert, [], paper_views(self.doc), second.dxf.handle, choices)
        self.assertEqual(page.viewport.handle, second.dxf.handle)
        self.assertEqual(choices, [{'path': self.ref.dxf.handle, 'options': [
            {'handle': self.window.dxf.handle, 'layout': 'Layout1', 'scale': 2, 'rotation': 0},
            {'handle': second.dxf.handle, 'layout': 'Layout1', 'scale': 2.5, 'rotation': 270},
        ]}])

    def test_frame_projection_without_view_keeps_translation(self):
        frame = Frame('1', (), (10, 20, 60, 70), 0)
        self.assertEqual(project_frame(None, frame, (2, 5), tuple, 0, 100, ''),
                         ((8, 15, 58, 65), ()))

    def test_combined_turns_preserve_paper_text_leader_clip_and_title(self):
        self.doc.layers.add('TITLE_BLOCK')
        self.doc.layers.add('SHEET_BORDER')
        for layer, (x, y, u, v) in [('SHEET_BORDER', (10, 10, 410, 287)), ('TITLE_BLOCK', (320, 10, 410, 118))]:
            self.layout.add_lwpolyline([(x, y), (u, y), (u, v), (x, v)], close=True, dxfattribs={'layer': layer})
        self.layout.add_text('STAMP', height=3).set_placement((330, 80))
        self.layout.add_text('NOTE', height=4, rotation=30).set_placement((235, 175))
        self.layout.add_leader([(100, -1000), (100, 1000)])
        for block in (0, 90, 180, 270):
            view, insert = self.source(block, 2.5)
            for twist in (0, 90, 180, 270):
                with self.subTest(block=block, twist=twist):
                    self.window.dxf.view_twist_angle = twist
                    page = placement(self.doc, view, insert, [], paper_views(self.doc))
                    self.check_projection(view, page, (block + twist) % 360)

    def check_projection(self, view, page, angle):
        # 每纸面单位对应一个像素，以端视外圆圆心为基准，SVG 的 Y 轴向下。
        def pixel(point):
            delta = (Vec2(point) - Vec2(5, 3)).rotate_deg(angle) * 5
            return 210 + delta.x, 150 - delta.y

        bounds, reserved = project_frame(None, page.frame, view.origin, pixel, 0, 300, '', view=view)
        title, = reserved
        for actual, expected in [(bounds, (30, 20, 390, 280)), (title, (320, 182, 410, 290))]:
            for value, wanted in zip(actual, expected):
                self.assertAlmostEqual(value, wanted)
        marks = paper_marks(self.doc, view, page, Annotations([], []))
        root = ET.Element('svg')
        lines, boxes = marks.paint(root, pixel, 5, angle)
        self.assertEqual((lines, boxes), marks.paint(None, pixel, 5, angle))
        self.assertEqual(len(boxes), 1)
        text, = root.findall('.//text')
        self.assertEqual(text.text, 'NOTE')
        self.assertAlmostEqual(float(text.get('x')), 235)
        self.assertAlmostEqual(float(text.get('y')), 125)
        self.assertAlmostEqual(float(text.get('font-size')), 4.8)
        self.assertTrue(text.get('transform').startswith('rotate(-30'))
        (a, b), = lines
        self.assertAlmostEqual(a[0], 100)
        self.assertAlmostEqual(b[0], 100)
        self.assertAlmostEqual(min(a[1], b[1]), 20)
        self.assertAlmostEqual(max(a[1], b[1]), 280)
