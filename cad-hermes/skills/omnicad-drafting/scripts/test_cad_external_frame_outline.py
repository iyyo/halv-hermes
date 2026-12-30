"""明确命名的切角和凹槽图框，含纸面嵌套实例与 LibreDWG 回读。"""

from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

import ezdxf

from cad_external_frame import Frame, frames, paper_frames
from deliver_drawing import read_dwg, run
from test_cad_external_frame import lines, rect, scan
from test_cad_section import tool


NOTCHED = [(0, 0), (100, 0), (100, 80), (80, 100), (60, 100),
           (60, 60), (40, 60), (40, 100), (0, 100)]


class FrameOutlineTests(unittest.TestCase):
    def setUp(self):
        self.doc = ezdxf.new('R2000', setup=True)
        self.model = self.doc.modelspace()
        self.paper = self.doc.layouts.get('Layout1')
        for name in ('图框', '标题栏', 'SHEET_BORDER', 'PART'):
            self.doc.layers.add(name)

    def test_title_outside_touching_crossing_and_inside(self):
        border = self.model.add_lwpolyline(NOTCHED, close=True, dxfattribs={'layer': '图框'})
        for box in (rect(42, 65, 15, 30), rect(40, 60, 20, 40), rect(91, 91, 8, 8),
                    rect(10, 10, 20, 10), rect(12, 12, 10, 5), rect(38, 72, 20, 8)):
            self.model.add_lwpolyline(box, close=True, dxfattribs={'layer': '标题栏'})
        # 矩形中心在切角外，只有左下角的一小块位于图框内。
        lines(self.model, rect(89, 90, 10, 9), '标题栏')
        self.model.add_lwpolyline(rect(12, 25, 30, 6), close=True,
                                  dxfattribs={'layer': '标题栏', 'elevation': 1})
        frame, = frames(self.doc, [])
        self.assertEqual(frame.handle, border.dxf.handle)
        self.assertEqual(frame.bounds, (0, 0, 100, 100))
        self.assertEqual(frame.reserved, ((10, 10, 30, 20), (38, 72, 58, 80), (89, 90, 99, 99)))
        outline, = frame.outlines
        self.assertAlmostEqual(outline.area, 9000)
        self.assertFalse(outline.contains((50, 80)))
        self.assertFalse(outline.contains((95, 95)))
        self.assertFalse(outline.contains_segment((35, 75), (65, 75)))

    def test_two_notches_title_crosses_when_all_corners_and_center_are_outside(self):
        points = [(0, 0), (100, 0), (100, 100), (60, 100), (60, 40), (35, 40),
                  (35, 100), (25, 100), (25, 40), (10, 40), (10, 100), (0, 100)]
        self.model.add_polyline2d(points, close=True, dxfattribs={'layer': '图框'})
        self.model.add_lwpolyline(rect(15, 70, 40, 10), close=True, dxfattribs={'layer': '标题栏'})
        frame, = scan(self.doc)
        self.assertEqual(frame.reserved, ((15, 70, 55, 80),))

    def test_only_named_simple_borders_and_rectangular_titles(self):
        self.model.add_lwpolyline(NOTCHED, close=True)
        self.model.add_polyline2d(NOTCHED, close=True, dxfattribs={'layer': 'PART'})
        for name in ('VALVE_FRAME', '机架零件', 'FRAME_SUPPORT'):
            block = self.doc.blocks.new(name)
            block.add_lwpolyline(NOTCHED, close=True)
            self.model.add_blockref(name, (0, 0))
        self.model.add_lwpolyline(NOTCHED, close=True, dxfattribs={'layer': '标题栏'})
        for points in ([(0, 0), (20, 20), (0, 20), (20, 0)],
                       [(0, 0), (10, 0), (5, 0), (5, 10), (0, 10)]):
            self.model.add_lwpolyline(points, close=True, dxfattribs={'layer': '图框'})
        self.assertEqual(scan(self.doc), [])
        border = self.model.add_lwpolyline([(0, 0), (50, 0), (120, 0), (120, 110), (0, 110), (0, 0)],
                                           close=True, dxfattribs={'layer': 'SHEET_BORDER'})
        self.assertEqual(scan(self.doc), [Frame(border.dxf.handle, (), (0, 0, 120, 110), 0)])

    def test_disjoint_line_loops_require_exact_endpoints_and_no_branches(self):
        edges = lines(self.model, NOTCHED, '图框')
        lines(self.model, [(x + 200, y) for x, y in NOTCHED], '图框')
        left, right = frames(self.doc, [])
        self.assertEqual(left.handle, edges[0].dxf.handle)
        self.assertAlmostEqual(left.outlines[0].area, 9000)
        self.assertEqual(right.bounds, (200, 0, 300, 100))
        edges[2].dxf.layer = 'SHEET_BORDER'
        self.assertEqual(frames(self.doc, []), [right])
        edges[2].dxf.layer = '图框'
        self.model.add_line((40, 60), (40, 10), dxfattribs={'layer': '图框'})
        self.assertEqual(frames(self.doc, []), [right])

    def nested(self):
        block = self.doc.blocks.new('A3图框', base_point=(5, 8))
        entity = block.add_polyline2d([(x + 5, y + 8) for x, y in NOTCHED], close=True)
        block.add_lwpolyline(rect(47, 78, 12, 8), close=True, dxfattribs={'layer': '标题栏'})
        block.add_lwpolyline(rect(40, 78, 20, 8), close=True, dxfattribs={'layer': '标题栏'})
        parent = self.doc.blocks.new('LayoutGroup', base_point=(4, 3))
        child = parent.add_blockref(block.name, (4, 3))
        attrs = {'rotation': 90, 'xscale': 2, 'yscale': 2}
        model = self.model.add_blockref(parent.name, (300, 50, 7), dxfattribs=attrs)
        paper = self.paper.add_blockref(parent.name, (300, 50), dxfattribs=attrs)
        return entity.dxf.handle, child.dxf.handle, model.dxf.handle, paper.dxf.handle

    def check_instances(self, doc, handles):
        entity, child, model, paper = handles
        for rows, root, z in ((scan(doc), model, 7), (paper_frames(doc, doc.layouts.get('Layout1')), paper, 0)):
            frame, = rows
            self.assertEqual((frame.handle, frame.path, frame.z), (entity, (root, child), z))
            self.assertEqual(frame.bounds, (100, 50, 300, 250))
            self.assertEqual(frame.reserved, ((144, 120, 160, 160),))
            outline, = frame.outlines
            self.assertEqual(outline.bounds, frame.bounds)
            self.assertAlmostEqual(outline.area, 36000)
            self.assertCountEqual(outline.points, [(300 - 2 * y, 50 + 2 * x) for x, y in NOTCHED])
            self.assertFalse(outline.contains((150, 150)))
            self.assertTrue(outline.contains((150, 120)))

    def test_rotated_scaled_model_and_paper_with_nonzero_base_points(self):
        self.check_instances(self.doc, self.nested())

    @unittest.skipUnless(tool('dxf2dwg') and tool('dwgread'), '需要 LibreDWG')
    def test_libredwg_preserves_model_and_paper_notches_and_title_overlap(self):
        handles = self.nested()
        with TemporaryDirectory() as temp:
            dxf, dwg = Path(temp) / 'frame.dxf', Path(temp) / 'frame.dwg'
            self.doc.saveas(dxf)
            run(tool('dxf2dwg'), '--as', 'r2000', '-o', str(dwg), str(dxf))
            restored = read_dwg(tool('dwgread'), dwg, Path(temp) / 'readback.dxf')
        self.check_instances(restored, handles)
