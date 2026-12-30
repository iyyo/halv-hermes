"""图框圆弧方向、真实弧边与标题栏相交，以及旋转缩放的实例坐标。"""

from math import pi, sqrt
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

import ezdxf
from ezdxf.math import Vec2

from cad_external_arc_outline import ArcOutline
from cad_external_frame import paper_frames
from deliver_drawing import read_dwg, run
from test_cad_external_frame import rect, scan
from test_cad_section import tool


def rounded(space, layer='0'):
    attrs = {'layer': layer}
    # 首条直线由左上向下的反方向绘制，闭环遍历须逆向经过 ARC。
    first = space.add_line((0, 0), (0, 80), dxfattribs=attrs)
    space.add_line((100, 100), (20, 100), dxfattribs=attrs)
    space.add_line((100, 0), (100, 100), dxfattribs=attrs)
    space.add_line((0, 0), (100, 0), dxfattribs=attrs)
    arc = space.add_arc((20, 80), 20, 90, 180, dxfattribs=attrs)
    return first, arc


class ArcFrameTests(unittest.TestCase):
    def setUp(self):
        self.doc = ezdxf.new('R2000')
        self.model = self.doc.modelspace()
        self.paper = self.doc.layout()
        self.doc.layers.add('SHEET_BORDER')
        self.doc.layers.add('TITLE_BLOCK')

    def test_reversed_arc_and_unordered_lines(self):
        first, arc = rounded(self.model, 'SHEET_BORDER')
        frame, = scan(self.doc)
        self.assertEqual(frame.handle, first.dxf.handle)
        outline, = frame.outlines
        self.assertIsInstance(outline, ArcOutline)
        self.assertEqual(outline.points[1:3], ((0, 80), (20, 100)))
        self.assertAlmostEqual(outline.bulges[1], 1 - sqrt(2))
        self.assertAlmostEqual(outline.area, 9600 + 100 * pi)
        self.assertTrue(outline.contains((6, 94)))
        self.assertFalse(outline.contains((5, 95)))
        arc.dxf.layer = '0'
        self.assertFalse(scan(self.doc))
        arc.dxf.layer = 'SHEET_BORDER'
        arc.translate(0, 0, 1)
        self.assertFalse(scan(self.doc))
        arc.translate(0, 0, -1)
        self.model.add_line((0, 80), (10, 70), dxfattribs={'layer': 'SHEET_BORDER'})
        self.assertFalse(scan(self.doc))

    def test_partial_overlap_in_bulge_and_concave_void(self):
        border = self.model.add_lwpolyline([(0, 0, .4), (100, 0, 0), (100, 100, 0), (0, 100, 0)],
                                           format='xyb', close=True, dxfattribs={'layer': 'SHEET_BORDER'})
        attrs = {'layer': 'TITLE_BLOCK'}
        # 图签中心及四个角都在弧外，仅上边中段进入弓形区域。
        self.model.add_lwpolyline(rect(30, -28, 40, 9), close=True, dxfattribs=attrs)
        self.model.add_lwpolyline(rect(30, -29, 40, 9), close=True, dxfattribs=attrs)
        self.assertEqual(scan(self.doc)[0].reserved, ((30, -28, 70, -19),))
        border.set_points([(0, 0, -.4), (100, 0, 0), (100, 100, 0), (0, 100, 0)], format='xyb')
        self.model.add_lwpolyline(rect(45, -1, 10, 10), close=True, dxfattribs=attrs)
        self.assertFalse(scan(self.doc)[0].reserved)
        self.model.add_lwpolyline(rect(45, 10, 10, 11), close=True, dxfattribs=attrs)
        self.assertEqual(scan(self.doc)[0].reserved, ((45, 10, 55, 21),))

    def test_two_edges_semicircle_and_line_in_paper(self):
        attrs = {'layer': 'SHEET_BORDER'}
        self.paper.add_line((0, 0), (40, 0), dxfattribs=attrs)
        arc = self.paper.add_arc((20, 0), 20, 0, 180, dxfattribs=attrs)
        frame, = paper_frames(self.doc, self.paper)
        self.assertAlmostEqual(frame.outlines[0].area, 200 * pi)
        self.assertAlmostEqual(frame.bounds[3], 20)
        window = self.paper.add_viewport((20, 20), (40, 40), (0, 0), 40)
        window.dxf.clipping_boundary_handle = arc.dxf.handle
        self.assertFalse(paper_frames(self.doc, self.paper))

    def test_anonymous_needs_title_inside_actual_corner(self):
        block = self.doc.blocks.new_anonymous_block()
        rounded(block)
        title = block.add_lwpolyline(rect(0, 80, 40, 20), close=True)
        label = block.add_text('DWG No: FV Rev A', height=1).set_placement((10, 85))
        self.model.add_blockref(block.name, (0, 0))
        self.assertFalse(scan(self.doc))
        title.translate(60, -80, 0)
        label.translate(60, -80, 0)
        frame, = scan(self.doc)
        self.assertEqual(frame.reserved, ((60, 0, 100, 20),))

    def test_nested_nonzero_base_and_arbitrary_turns(self):
        for anonymous in (False, True):
            with self.subTest(anonymous=anonymous):
                self.setUp()
                block = self.doc.blocks.new_anonymous_block() if anonymous else self.doc.blocks.new('SHEET_BORDER')
                block.block.dxf.base_point = (4, 3)
                rounded(block)
                block.add_lwpolyline(rect(60, 0, 40, 20), close=True,
                                     dxfattribs={'layer': '0' if anonymous else 'TITLE_BLOCK'})
                block.add_text('DWG No: FV Rev A', height=1).set_placement((70, 5))
                parent = self.doc.blocks.new('assembly', base_point=(8, 5))
                inner = parent.add_blockref(block.name, (10, 15), dxfattribs={
                    'rotation': 17, 'xscale': 2, 'yscale': 2})
                for space in (self.model, self.paper):
                    outer = space.add_blockref(parent.name, (200, 120, 7), dxfattribs={
                        'rotation': 106, 'xscale': 1.5, 'yscale': 1.5})
                    matrix = inner.matrix44() @ outer.matrix44()
                    frame, = scan(self.doc) if space is self.model else paper_frames(self.doc, space)
                    self.assertEqual(frame.path, (outer.dxf.handle, inner.dxf.handle))
                    self.assertEqual(frame.z, 7)
                    outline, = frame.outlines
                    self.assertAlmostEqual(outline.area, 9 * (9600 + 100 * pi), places=4)
                    self.assertTrue(outline.contains(Vec2(matrix.transform((6, 94)))))
                    self.assertFalse(outline.contains(Vec2(matrix.transform((5, 95)))))
                    xs, ys, _ = zip(*(matrix.transform(p) for p in rect(60, 0, 40, 20)))
                    box, = frame.reserved
                    for actual, expected in zip(box, (min(xs), min(ys), max(xs), max(ys))):
                        self.assertAlmostEqual(actual, expected, places=5)
                    outer.dxf.xscale = 2
                    self.assertFalse(scan(self.doc) if space is self.model else paper_frames(self.doc, space))

    def test_libredwg_round_trip(self):
        rounded(self.model, 'SHEET_BORDER')
        border = self.model.add_polyline2d(rect(200, 0, 100, 100), close=True, dxfattribs={'layer': 'SHEET_BORDER'})
        border.vertices[0].dxf.bulge = .4
        self.model.add_lwpolyline([(400, 0, -.4), (500, 0, 0), (500, 100, 0), (400, 100, 0)],
                                  format='xyb', close=True, dxfattribs={'layer': 'SHEET_BORDER'})
        with TemporaryDirectory() as temp:
            dxf, dwg = Path(temp) / 'arcs.dxf', Path(temp) / 'arcs.dwg'
            self.doc.saveas(dxf)
            run(tool('dxf2dwg'), '--as', 'r2000', '-o', str(dwg), str(dxf))
            restored = read_dwg(tool('dwgread'), dwg, Path(temp) / 'readback.dxf')
        mixed, legacy, light = sorted(scan(restored), key=lambda frame: frame.bounds[0])
        self.assertAlmostEqual(mixed.outlines[0].area, 9600 + 100 * pi, places=4)
        self.assertAlmostEqual(legacy.bounds[1], -20)
        self.assertFalse(light.outlines[0].contains((450, 10)))
