"""匿名图框只接受本实例、同平面、唯一贴角的图签证据。"""

from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

import ezdxf

from cad_external_frame import Frame, paper_frames
from test_cad_external_frame import lines, rect, scan
import test_cad_external_free_text
from deliver_drawing import read_dwg, run
from test_cad_section import tool


def boxes(space):
    outer = space.add_lwpolyline(rect(), close=True)
    title = space.add_lwpolyline(rect(280, 0, 140, 60), close=True)
    return outer, title


def labels(space):
    number = space.add_text('图号：FV-01').set_placement((300, 40))
    revision = space.add_mtext('版次：A').set_location((300, 20))
    return number, revision


class AnonymousFrameTests(unittest.TestCase):
    def setUp(self):
        self.doc = ezdxf.new('R2000')
        self.model = self.doc.modelspace()
        self.paper = self.doc.layout()

    def test_direct_layout_with_cells_and_model_isolation(self):
        boxes(self.model)
        border, _ = boxes(self.paper)
        labels(self.paper)
        for y in (0, 30):
            self.paper.add_lwpolyline(rect(280, y, 140, 30), close=True)
        self.paper.add_lwpolyline(rect(290, 10, 60, 40), close=True)
        self.assertEqual(scan(self.doc), [])
        self.assertEqual(paper_frames(self.doc, self.paper), [
            Frame(border.dxf.handle, (), (0, 0, 420, 297), 0, ((280, 0, 420, 60),))
        ])

    def test_line_loops_on_shared_layer(self):
        lines(self.model, rect())
        lines(self.model, rect(280, 0, 140, 60))
        labels(self.model)
        frame, = scan(self.doc)
        self.assertEqual(frame.reserved, ((280, 0, 420, 60),))

    def test_instance_attribute_uses_parent_transform_and_own_visibility(self):
        block = self.doc.blocks.new_anonymous_block()
        block.block.dxf.base_point = (10, 5)
        border, _ = boxes(block)
        parent = self.doc.blocks.new('assembly')
        child = parent.add_blockref(block.name, (60, 30), dxfattribs={'rotation': 90})
        child.add_attrib('DWG_NO', 'FV-01', (25, 320))
        rev = child.add_attrib('REVISION', 'A', (45, 320))
        parent.add_blockref(block.name, (60, 30))
        root = self.model.add_blockref('assembly', (10, 5, 8), dxfattribs={'xscale': 2, 'yscale': 2})
        self.assertEqual(scan(self.doc), [
            Frame(border.dxf.handle, (root.dxf.handle, child.dxf.handle),
                  (-454, 45, 140, 885), 8, ((20, 605, 140, 885),))
        ])
        rev.is_invisible = True
        self.assertEqual(scan(self.doc), [])

    def test_unrelated_part_and_sibling_instances(self):
        part = self.doc.blocks.new('VALVE_FRAME')
        boxes(part)
        labels(part)
        self.model.add_blockref(part.name, (0, 0))
        block = self.doc.blocks.new_anonymous_block()
        boxes(block)
        a = self.model.add_blockref(block.name, (0, 0))
        b = self.model.add_blockref(block.name, (0, 0))
        a.add_attrib('DWG_NO', 'FV-01', (300, 40))
        b.add_attrib('REV', 'A', (300, 20))
        self.assertEqual(scan(self.doc), [])

    def test_overlapping_instances_keep_their_own_title(self):
        block = self.doc.blocks.new_anonymous_block()
        boxes(block)
        labels(block)
        self.model.add_blockref(block.name, (0, 0))
        self.model.add_blockref(block.name, (-50, 10))
        self.assertEqual([frame.reserved for frame in scan(self.doc)], [
            ((280, 0, 420, 60),), ((230, 10, 370, 70),)
        ])

    def test_hidden_title_wrong_plane_outside_and_conflicting_values(self):
        _, title = boxes(self.model)
        _, rev = labels(self.model)
        hidden = self.doc.layers.add('notes')
        hidden.off()
        title.dxf.layer = 'notes'
        self.assertEqual(scan(self.doc), [])
        hidden.on()
        title.dxf.elevation = 1
        self.assertEqual(scan(self.doc), [])
        title.dxf.elevation = 0
        rev.dxf.invisible = 1
        self.assertEqual(scan(self.doc), [])
        rev.dxf.invisible = 0
        for p in [(300, 20, 1), (270, 20), (280, 20)]:
            rev.set_location(p)
            self.assertEqual(scan(self.doc), [])
        rev.set_location((300, 20))
        self.model.add_text('Rev B').set_placement((310, 15))
        self.assertEqual(scan(self.doc), [])

    def test_ambiguous_borders_and_ambiguous_titles(self):
        boxes(self.model)
        labels(self.model)
        other = self.model.add_lwpolyline(rect(-50, 0, 470, 350), close=True)
        self.assertEqual(scan(self.doc), [])
        self.model.delete_entity(other)
        self.model.add_lwpolyline(rect(0, 0, 140, 60), close=True)
        self.model.add_text('Drawing No: F1 Rev B').set_placement((10, 10))
        self.assertEqual(scan(self.doc), [])

    def test_no_corner_or_oversize_or_clip_boundary(self):
        outer, title = boxes(self.paper)
        labels(self.paper)
        viewport = self.paper.add_viewport((210, 150), (420, 297), (0, 0), 297)
        for entity in (outer, title):
            viewport.dxf.clipping_boundary_handle = entity.dxf.handle
            self.assertEqual(paper_frames(self.doc, self.paper), [])
        viewport.dxf.discard('clipping_boundary_handle')
        for points in (rect(270, 1, 140, 60), rect(120, 0, 300, 250)):
            title.set_points(points)
            self.assertEqual(paper_frames(self.doc, self.paper), [])

    def test_overlapping_titles_cannot_share_text_but_independent_sheets_can(self):
        boxes(self.model)
        labels(self.model)
        second, title = boxes(self.model)
        second.translate(-10, 10, 0)
        title.translate(-10, 10, 0)
        self.assertEqual(scan(self.doc), [])
        for entity in (second, title):
            entity.translate(510, -10, 0)
        self.model.add_text('DWG No: FV-02 Rev A').set_placement((800, 20))
        self.assertEqual([frame.reserved for frame in scan(self.doc)], [
            ((280, 0, 420, 60),), ((780, 0, 920, 60),)
        ])

    def test_notch_cannot_cut_through_title(self):
        border, _ = boxes(self.model)
        labels(self.model)
        border.set_points([(0, 0), (350, 0), (350, 10), (370, 10), (370, 0),
                           (420, 0), (420, 297), (0, 297)])
        self.assertEqual(scan(self.doc), [])
        border.set_points([(0, 0), (420, 0), (420, 297), (20, 297), (0, 277)])
        frame, = scan(self.doc)
        self.assertEqual(len(frame.outlines), 1)
        self.assertEqual(frame.reserved, ((280, 0, 420, 60),))

    def test_free_text_excludes_reserved_region(self):
        fixture = test_cad_external_free_text.FreeTextTests()
        fixture.setUp()
        fixture.model.add_text('去毛刺', height=2.5).set_placement((198, 100))
        self.assertEqual(len(fixture.report()['viewText']), 1)
        fixture.model.add_lwpolyline(rect(-100, 80, 420, 297), close=True)
        fixture.model.add_lwpolyline(rect(190, 80, 130, 60), close=True)
        fixture.model.add_text('DWG No: F1 Rev B').set_placement((240, 120))
        self.assertEqual(fixture.report()['viewText'], [])

    def test_libredwg_anonymous_block(self):
        block = self.doc.blocks.new_anonymous_block()
        boxes(block)
        labels(block)
        self.model.add_blockref(block.name, (10, 5))
        with TemporaryDirectory() as temp:
            dxf, dwg = Path(temp) / 'frame.dxf', Path(temp) / 'frame.dwg'
            self.doc.saveas(dxf)
            run(tool('dxf2dwg'), '--as', 'r2000', '-o', str(dwg), str(dxf))
            restored = read_dwg(tool('dwgread'), dwg, Path(temp) / 'readback.dxf')
        frame, = scan(restored)
        self.assertEqual(frame.bounds, (10, 5, 430, 302))
        self.assertEqual(frame.reserved, ((290, 5, 430, 65),))
