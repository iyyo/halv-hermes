"""图框及标题栏只按明确命名、闭合边界和实际插入位置识别。"""

from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import ezdxf
from ezdxf.xclip import XClip

from cad_dwg_precision import precision_review
from cad_external_frame import Frame, frames
from cad_frame_role import frame_role
from deliver_drawing import read_dwg, run
from test_cad_section import tool


def rect(x=0, y=0, w=420, h=297):
    return [(x, y), (x + w, y), (x + w, y + h), (x, y + h)]


def lines(space, corners, layer='0'):
    return [space.add_line(b, a, dxfattribs={'layer': layer})
            for a, b in zip(corners, corners[1:] + corners[:1])]


def scan(doc):
    return frames(doc, precision_review(doc)['inserts'])


class FrameTests(unittest.TestCase):
    def setUp(self):
        self.doc = ezdxf.new('R2000', setup=True)
        self.model = self.doc.modelspace()
        for layer in ('图框', '标题栏', 'SHEET_BORDER', 'TITLE_BLOCK', 'PART'):
            self.doc.layers.add(layer)

    def test_shared_role_names_and_dwg_unicode(self):
        for name in ('A3图框', r'A3\U+56fe\U+6846', 'drawing-frame', 'SHEET_BORDER', 'Frame A'):
            self.assertEqual(frame_role(name), 'frame', name)
        for name in ('标题栏', '图签', '图框-标题栏', 'title_block', 'A3.TitleBlock'):
            self.assertEqual(frame_role(name), 'title', name)
        for name in ('PART', 'FRAME_SUPPORT', 'VALVE_FRAME', '0', 'A3', 'TitleHolder'):
            self.assertIsNone(frame_role(name), name)

    def nested(self):
        parent = self.doc.blocks.new('sheet', base_point=(10, 20))
        border = self.doc.blocks.new('A3图框', base_point=(2, 3))
        entity = border.add_polyline2d(rect(2, 3), close=True)
        title = self.doc.blocks.new('标题栏')
        lines(title, rect(0, 0, 120, 50))
        title.add_line((0, 25), (120, 25))
        title.add_line((40, 0), (40, 50))
        child = parent.add_blockref(border.name, (10, 20))
        note = parent.add_blockref(title.name, (310, 20))
        root = self.model.add_blockref(parent.name, (100, 200, 7))
        return root, child, note, entity

    def test_nested_offsets_elevation_grid_and_repeated_instances(self):
        root, child, _, entity = self.nested()
        second = self.model.add_blockref(root.dxf.name, (100, 200, 9))
        third = self.model.add_blockref(root.dxf.name, (600, 200, 7))
        expected = []
        for ref, x, z in [(root, 100, 7), (second, 100, 9), (third, 600, 7)]:
            expected.append(Frame(entity.dxf.handle, (ref.dxf.handle, child.dxf.handle),
                                  (x, 200, x + 420, 497), z, ((x + 300, 200, x + 420, 250),)))
        self.assertEqual(scan(self.doc), expected)

    def test_model_layers_title_cells_duplicate_and_outside(self):
        frame = self.model.add_lwpolyline(rect(), close=True, dxfattribs={'layer': '图框'})
        for box in [rect(300, 0, 120, 50), rect(300, 0, 120, 50), rect(300, 0, 20, 25),
                    rect(400, 0, 120, 50), rect(600, 0, 15, 20)]:
            self.model.add_lwpolyline(box, close=True, dxfattribs={'layer': 'TITLE_BLOCK'})
        self.model.add_lwpolyline(rect(200, 0, 40, 25), close=True,
                                  dxfattribs={'layer': '标题栏', 'elevation': 10})
        self.assertEqual(frames(self.doc, []), [Frame(frame.dxf.handle, (), (0, 0, 420, 297), 0,
                                                     ((300, 0, 420, 50),))])

    def test_reversed_split_lines_and_stable_handle(self):
        corners = [(0, 0), (150, 0), (420, 0), (420, 297), (0, 297)]
        edges = lines(self.model, [(x, y, 4) for x, y in corners], 'SHEET_BORDER')
        self.model.add_lwpolyline(rect(300, 0, 120, 50), close=True,
                                  dxfattribs={'layer': '标题栏', 'elevation': 4})
        self.assertEqual(scan(self.doc), [Frame(edges[0].dxf.handle, (), (0, 0, 420, 297), 4,
                                                ((300, 0, 420, 50),))])
        edges[1].dxf.invisible = 1
        self.assertFalse(scan(self.doc))

    def test_adjacent_line_borders_stay_separate_and_reserve_their_own_title(self):
        lines(self.model, rect(), '图框')
        lines(self.model, rect(420, 0), '图框')
        lines(self.model, rect(720, 0, 120, 50), '标题栏')
        left, right = sorted(scan(self.doc), key=lambda frame: frame.bounds)
        self.assertEqual(left.bounds, (0, 0, 420, 297))
        self.assertFalse(left.reserved)
        self.assertEqual(right.bounds, (420, 0, 840, 297))
        self.assertEqual(right.reserved, ((720, 0, 840, 50),))

    def test_layer_zero_inherits_insert_layer(self):
        part = self.doc.blocks.new('component')
        edge = part.add_lwpolyline(rect(), close=True)
        ref = self.model.add_blockref(part.name, (10, -10), dxfattribs={'layer': '图框'})
        self.assertEqual(scan(self.doc), [Frame(edge.dxf.handle, (ref.dxf.handle,), (10, -10, 430, 287), 0)])
        edge.dxf.layer = 'PART'
        self.assertFalse(scan(self.doc))

    def test_unnamed_parts_and_title_alone_never_become_frames(self):
        self.model.add_lwpolyline(rect(), close=True)
        lines(self.model, rect(), 'PART')
        self.model.add_text('图框').set_placement((50, 50))
        for name in ('VALVE_FRAME', 'FRAME_SUPPORT', '法兰端视', 'TITLEBLOCK', 'A3'):
            block = self.doc.blocks.new(name)
            block.add_lwpolyline(rect(), close=True)
            self.model.add_blockref(name, (0, 0))
        self.assertFalse(scan(self.doc))

    def test_reject_open_polylines(self):
        attrs = {'layer': '图框'}
        self.model.add_lwpolyline(rect(), dxfattribs=attrs)
        self.model.add_polyline2d(rect(), dxfattribs=attrs)
        self.assertFalse(scan(self.doc))

    def test_keep_curved_polylines(self):
        attrs = {'layer': '图框'}
        light = self.model.add_lwpolyline([(0, 0, .2), (420, 0, 0), (420, 297, 0), (0, 297, 0)],
                                         format='xyb', close=True, dxfattribs=attrs)
        curved = self.model.add_polyline2d(rect(), close=True, dxfattribs=attrs)
        curved.vertices[-1].dxf.bulge = -.2
        first, second = scan(self.doc)
        self.assertEqual([first.handle, second.handle], [light.dxf.handle, curved.dxf.handle])
        self.assertEqual(first.outlines[0].bulges, (.2, 0, 0, 0))
        self.assertEqual(second.outlines[0].bulges, (0, 0, 0, -.2))
        self.assertAlmostEqual(first.bounds[1], -42)
        self.assertFalse(second.outlines[0].contains((10, 150)))

    def test_keep_skew_and_indented_polylines(self):
        attrs = {'layer': '图框'}
        skew = self.model.add_lwpolyline([(0, 0), (10, 1), (10, 50), (0, 50)], close=True, dxfattribs=attrs)
        notch = self.model.add_polyline2d([(0, 0), (10, 0), (10, 5), (5, 5), (5, 10), (0, 10)],
                                         close=True, dxfattribs=attrs)
        first, second = scan(self.doc)
        self.assertEqual((first.handle, first.bounds), (skew.dxf.handle, (0, 0, 10, 50)))
        self.assertEqual((second.handle, second.bounds), (notch.dxf.handle, (0, 0, 10, 10)))
        slanted, = first.outlines
        indented, = second.outlines
        self.assertAlmostEqual(slanted.area, 495)
        self.assertTrue(slanted.contains((9, 1)))
        self.assertFalse(slanted.contains((9, .5)))
        self.assertAlmostEqual(indented.area, 75)
        self.assertTrue(indented.contains((3, 8)))
        self.assertFalse(indented.contains((8, 8)))

    def test_incomplete_lines_must_not_join_across_layers_or_instances(self):
        edges = lines(self.model, rect(), '图框')
        edges[0].dxf.layer = 'SHEET_BORDER'
        self.assertFalse(scan(self.doc))
        edges[0].dxf.layer = '图框'
        edges[0].translate(0, 0, 1)
        self.assertFalse(scan(self.doc))
        self.model.delete_entity(edges[0])
        block = self.doc.blocks.new('A3-BORDER')
        block.add_line((0, 0), (420, 0))
        self.model.add_blockref(block.name, (0, 0))
        self.assertFalse(scan(self.doc))

    def test_nested_rotated_scaled_border_and_title_grid(self):
        root, child, note, entity = self.nested()
        root.dxf.rotation = 90
        root.dxf.xscale = root.dxf.yscale = 2
        for ref in (child, note):
            ref.dxf.insert = (220, 168.5)
            ref.dxf.rotation = 180
            ref.dxf.xscale = ref.dxf.yscale = .5
        expected = Frame(entity.dxf.handle, (root.dxf.handle, child.dxf.handle),
                         (-197, 200, 100, 620), 7, ((-197, 500, -147, 620),))
        self.assertEqual(scan(self.doc), [expected])
        note.dxf.rotation = 179
        self.assertEqual(scan(self.doc)[0].reserved, ())

    def test_skewed_or_reflected_ancestor_cannot_be_cancelled(self):
        root, child, _, _ = self.nested()
        for angle in (30, 89.99):
            root.dxf.rotation = angle
            child.dxf.rotation = -angle
            self.assertFalse(scan(self.doc))
        root.dxf.rotation = child.dxf.rotation = 0
        root.dxf.xscale = child.dxf.xscale = -1
        self.assertFalse(scan(self.doc))

    def test_hidden_clipped_dashed_and_cancelled_transform(self):
        root, child, note, entity = self.nested()
        self.doc.layers.add('hidden').freeze()
        for target in (root, child, entity):
            target.dxf.layer = 'hidden'
            self.assertFalse(scan(self.doc))
            target.dxf.layer = '0'
        entity.dxf.linetype = 'DASHED'
        self.assertFalse(scan(self.doc))
        entity.dxf.linetype = 'CONTINUOUS'
        clip = XClip(root)
        clip.set_block_clipping_path([(-100, -100), (500, 500)])
        self.assertFalse(scan(self.doc))
        clip.disable_clipping()
        note.dxf.invisible = 1
        self.assertEqual(scan(self.doc)[0].reserved, ())
        root.dxf.rotation = 90
        child.dxf.rotation = -90
        self.assertEqual(scan(self.doc), [Frame(entity.dxf.handle, (root.dxf.handle, child.dxf.handle),
                                               (100, 200, 520, 497), 7)])
        root.dxf.rotation = child.dxf.rotation = 0
        root.dxf.xscale = 2
        child.dxf.xscale = .5
        self.assertFalse(scan(self.doc))

    def test_limits_raise_without_partial_output(self):
        self.model.add_lwpolyline(rect(), close=True, dxfattribs={'layer': '图框'})
        for name in ('MAX_ENTITIES', 'MAX_EDGES', 'MAX_RECTANGLES', 'MAX_VERTICES'):
            with self.subTest(name=name), patch('cad_external_frame.' + name, 0):
                with self.assertRaisesRegex(ValueError, '超限'):
                    frames(self.doc, [])

    @unittest.skipUnless(tool('dxf2dwg') and tool('dwgread'), '需要 LibreDWG')
    def test_libredwg_chinese_nested_border_and_title_grid(self):
        root, child, _, entity = self.nested()
        expected = Frame(entity.dxf.handle, (root.dxf.handle, child.dxf.handle),
                         (100, 200, 520, 497), 7, ((400, 200, 520, 250),))
        second = self.model.add_blockref(root.dxf.name, (1500, 0, 7),
                                         dxfattribs={'rotation': 90, 'xscale': 2, 'yscale': 2})
        rotated = Frame(entity.dxf.handle, (second.dxf.handle, child.dxf.handle),
                        (906, 0, 1500, 840), 7, ((1400, 600, 1500, 840),))
        with TemporaryDirectory() as temp:
            dxf = Path(temp) / 'source.dxf'
            dwg = Path(temp) / 'source.dwg'
            self.doc.saveas(dxf)
            run(tool('dxf2dwg'), '--as', 'r2000', '-o', str(dwg), str(dxf))
            restored = read_dwg(tool('dwgread'), dwg, Path(temp) / 'readback.dxf')
        self.assertEqual(scan(restored), [expected, rotated])


if __name__ == '__main__':
    unittest.main()
