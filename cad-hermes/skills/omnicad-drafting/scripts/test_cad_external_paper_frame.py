"""指定纸面布局的图框与标题栏识别，含嵌套平移和 DWG 回读。"""

from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import ezdxf
from ezdxf.xclip import XClip

from cad_external_frame import Frame, frames, paper_frames
from deliver_drawing import read_dwg, run
from test_cad_external_frame import lines, rect
from test_cad_section import tool


class PaperFrameTests(unittest.TestCase):
    def setUp(self):
        self.doc = ezdxf.new('R2000', setup=True)
        self.first = self.doc.layouts.get('Layout1')
        self.second = self.doc.layouts.new('PAPER_A')
        self.doc.layers.add('SHEET_BORDER')
        self.doc.layers.add('TITLE_BLOCK')

    def direct(self):
        border = self.first.add_lwpolyline(rect(), close=True, dxfattribs={'layer': 'SHEET_BORDER'})
        self.first.add_lwpolyline(rect(300, 0, 120, 55), close=True, dxfattribs={'layer': 'TITLE_BLOCK'})
        return Frame(border.dxf.handle, (), (0, 0, 420, 297), 0, ((300, 0, 420, 55),))

    def nested(self):
        parent = self.doc.blocks.new('container', base_point=(10, 20))
        border = self.doc.blocks.new('A3图框', base_point=(2, 3))
        entity = border.add_polyline2d(rect(2, 3), close=True)
        title = self.doc.blocks.new('标题栏')
        lines(title, rect(0, 0, 120, 50))
        title.add_line((0, 25), (120, 25))
        child = parent.add_blockref(border.name, (10, 20))
        note = parent.add_blockref(title.name, (310, 20))
        root = self.second.add_blockref(parent.name, (100, 200, 7))
        expected = Frame(entity.dxf.handle, (root.dxf.handle, child.dxf.handle), (100, 200, 520, 497),
                         7, ((400, 200, 520, 250),))
        return expected, root, child, note

    def test_layout_selection_isolates_model_viewport_and_other_papers(self):
        expected = self.direct()
        self.first.add_viewport(center=(100, 100), size=(180, 140), view_center_point=(0, 0), view_height=500)
        model = self.doc.modelspace()
        edge = model.add_lwpolyline(rect(), close=True, dxfattribs={'layer': 'SHEET_BORDER'})
        lines(model, rect(0, 0, 30, 30), 'TITLE_BLOCK')
        lines(self.second, rect(10, 10, 50, 50), 'TITLE_BLOCK')
        self.doc.layouts.set_active_layout(self.second.name)
        self.assertEqual(paper_frames(self.doc, self.first), [expected])
        self.assertEqual(paper_frames(self.doc, self.second), [])
        self.assertEqual(frames(self.doc, []), [Frame(edge.dxf.handle, (), (0, 0, 420, 297), 0,
                                                  ((0, 0, 30, 30),))])

    def test_nested_repeated_instances_keep_paper_offsets_and_z(self):
        expected, root, child, _ = self.nested()
        other = self.second.add_blockref(root.dxf.name, (-500, -100, 2))
        copy = Frame(expected.handle, (other.dxf.handle, child.dxf.handle), (-500, -100, -80, 197),
                     2, ((-200, -100, -80, -50),))
        self.assertEqual(paper_frames(self.doc, self.second), [expected, copy])
        self.assertFalse(paper_frames(self.doc, self.first))

    def test_inherited_layer_and_direct_line_title(self):
        block = self.doc.blocks.new('component')
        edges = lines(block, rect())
        ref = self.first.add_blockref(block.name, (0, 0), dxfattribs={'layer': 'SHEET_BORDER'})
        lines(self.first, rect(300, 0, 120, 50), 'TITLE_BLOCK')
        expected = Frame(edges[0].dxf.handle, (ref.dxf.handle,), (0, 0, 420, 297), 0, ((300, 0, 420, 50),))
        self.assertEqual(paper_frames(self.doc, self.first), [expected])
        self.doc.layers.get('SHEET_BORDER').off()
        self.assertFalse(paper_frames(self.doc, self.first))

    def test_nested_quarter_turns_and_scales_with_nonzero_base_points(self):
        expected, root, child, note = self.nested()
        root.dxf.rotation = 270
        root.dxf.xscale = root.dxf.yscale = .5
        for ref in (child, note):
            ref.dxf.rotation = 90
            ref.dxf.xscale = ref.dxf.yscale = 2
        note.dxf.insert = (10, 620)
        self.assertEqual(paper_frames(self.doc, self.second), [expected])
        child.dxf.rotation = 45
        self.assertFalse(paper_frames(self.doc, self.second))
        root.dxf.rotation = -45
        self.assertFalse(paper_frames(self.doc, self.second))

    def test_rotated_line_border_and_polyline_title(self):
        block = self.doc.blocks.new('sheet', base_point=(3, 4))
        edges = lines(block, rect(3, 4), 'SHEET_BORDER')
        block.add_lwpolyline(rect(303, 4, 120, 50), close=True, dxfattribs={'layer': 'TITLE_BLOCK'})
        ref = self.first.add_blockref(block.name, (20, 30), dxfattribs={'rotation': -90, 'xscale': 2, 'yscale': 2})
        expected = Frame(edges[0].dxf.handle, (ref.dxf.handle,), (20, -810, 614, 30),
                         0, ((20, -810, 120, -570),))
        self.assertEqual(paper_frames(self.doc, self.first), [expected])
        ref.dxf.xscale = -2
        self.assertFalse(paper_frames(self.doc, self.first))

    def test_clipped_hidden_and_non_uniform_ancestors(self):
        expected, root, child, note = self.nested()
        clip = XClip(root)
        clip.set_block_clipping_path([(-10, -10), (500, 500)])
        self.assertFalse(paper_frames(self.doc, self.second))
        clip.disable_clipping()
        self.assertEqual(paper_frames(self.doc, self.second), [expected])
        note.dxf.invisible = 1
        self.assertEqual(paper_frames(self.doc, self.second)[0].reserved, ())
        child.dxf.invisible = 1
        self.assertFalse(paper_frames(self.doc, self.second))
        child.dxf.invisible = 0
        root.dxf.rotation = 90
        child.dxf.rotation = -90
        self.assertEqual(paper_frames(self.doc, self.second),
                         [Frame(expected.handle, expected.path, expected.bounds, expected.z)])
        root.dxf.rotation = child.dxf.rotation = 0
        root.dxf.xscale = 2
        child.dxf.xscale = .5
        self.assertFalse(paper_frames(self.doc, self.second))

    def test_wrong_document_and_non_paper_layout_rejected(self):
        for layout in (self.doc.modelspace(), ezdxf.new().layout(), self.doc.blocks.new('not_paper')):
            with self.assertRaisesRegex(ValueError, '纸面布局'):
                paper_frames(self.doc, layout)

    def test_limits_and_recursive_blocks_never_return_partial_frames(self):
        _, root, _, _ = self.nested()
        for name in ('MAX_INSERTS', 'MAX_DEPTH', 'MAX_ENTITIES'):
            with self.subTest(name=name), patch('cad_external_frame.' + name, 1):
                with self.assertRaisesRegex(ValueError, '超限'):
                    paper_frames(self.doc, self.second)
        root.block().add_blockref(root.dxf.name, (0, 0))
        with self.assertRaisesRegex(ValueError, '循环引用'):
            paper_frames(self.doc, self.second)

    @unittest.skipUnless(tool('dxf2dwg') and tool('dwgread'), '需要 LibreDWG')
    def test_libredwg_two_papers_and_nested_title_grid(self):
        direct = self.direct()
        nested, root, child, _ = self.nested()
        second = self.second.add_blockref(root.dxf.name, (0, 0),
                                          dxfattribs={'rotation': 180, 'xscale': .5, 'yscale': .5})
        rotated = Frame(nested.handle, (second.dxf.handle, child.dxf.handle),
                        (-210, -148.5, 0, 0), 0, ((-210, -25, -150, 0),))
        with TemporaryDirectory() as temp:
            dxf = Path(temp) / 'source.dxf'
            dwg = Path(temp) / 'source.dwg'
            self.doc.saveas(dxf)
            run(tool('dxf2dwg'), '--as', 'r2000', '-o', str(dwg), str(dxf))
            restored = read_dwg(tool('dwgread'), dwg, Path(temp) / 'restored.dxf')
        self.assertEqual(paper_frames(restored, restored.layouts.get(self.first.name)), [direct])
        self.assertEqual(paper_frames(restored, restored.layouts.get(self.second.name)), [nested, rotated])
        self.assertFalse(frames(restored, []))


if __name__ == '__main__':
    unittest.main()
