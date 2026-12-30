"""跨实例匿名图框、独立嵌套图签和 Check 纸面视口。"""

import json
import unittest

from ezdxf.xclip import XClip

from cad_dwg_precision import precision_review
from cad_external_frame import Frame, _collect, _paper_transforms, paper_frames
from cad_external_sheet import render
from test_cad_external_frame import lines, rect, scan
from test_cad_external_viewport import round_trip
from test_cad_section import tool
import test_cad_external_sheet as sheet


class NestedTitleTests(unittest.TestCase):
    def setUp(self):
        sample = sheet.SheetTests()
        sample.setUp()
        self.doc = sample.doc
        self.check = self.doc.layouts.new('Check')
        self.check.page_setup(size=(420, 297), margins=(0, 0, 0, 0), units='mm')
        self.window = self.check.add_viewport((246, 96), (180, 160), (0, 0), 160)
        self.window.dxf.view_twist_angle = 90
        border = self.doc.blocks.new_anonymous_block()
        self.outer = border.add_lwpolyline(rect(), close=True)
        self.ref = self.check.add_blockref(border.name, (0, 0))
        stamp = self.doc.blocks.new_anonymous_block()
        self.box = stamp.add_lwpolyline(rect(0, 0, 140, 60), close=True)
        fields = self.doc.blocks.new('FIELDS', base_point=(5, 8))
        self.number = fields.add_text('DWG No: RX-001', height=3).set_placement((15, 28))
        self.child = stamp.add_blockref(fields.name, (10, 20))
        self.rev = self.child.add_attrib('REV', 'B', (20, 20))
        group = self.doc.blocks.new('PACK')
        self.inner = group.add_blockref(stamp.name, (80, 0))
        self.root = self.check.add_blockref(group.name, (200, 0))

    def frames(self):
        return paper_frames(self.doc, self.check)

    def expected(self):
        return Frame(self.outer.dxf.handle, (self.ref.dxf.handle,), (0, 0, 420, 297),
                     0, ((280, 0, 420, 60),))

    def test_independent_instances_keep_complete_paths(self):
        self.assertEqual(self.frames(), [self.expected()])
        collected = list(_collect(self.doc, self.check, _paper_transforms(self.doc, self.check)))
        self.assertEqual([f.path for role, f in collected if role == 'title'],
                         [(self.root.dxf.handle, self.inner.dxf.handle)])
        self.assertFalse(scan(self.doc))
        self.assertFalse(paper_frames(self.doc, self.doc.layout()))

    def test_full_path_reused_definition_across_sheets(self):
        model = self.doc.modelspace()
        for x in (0, 600):
            model.add_blockref(self.ref.dxf.name, (x, 0))
            model.add_blockref('PACK', (x + 200, 0))
        first, second = scan(self.doc)
        self.assertNotEqual(first.path, second.path)
        self.assertEqual(first.reserved, ((280, 0, 420, 60),))
        self.assertEqual(second.reserved, ((880, 0, 1020, 60),))

    def test_child_attributes_use_parent_coordinates(self):
        self.child.block().delete_entity(self.number)
        self.child.dxf.insert = (400, 500)
        self.child.dxf.rotation = 90
        self.child.add_attrib('DWG_NO', 'RX-001', (20, 40))
        self.assertEqual(self.frames(), [self.expected()])
        for coords in [(0, 20), (150, 20), (20, 20, 1)]:
            self.rev.dxf.insert = coords
            self.assertFalse(self.frames())

    def test_visibility_and_invalid_transform_at_every_level(self):
        hidden = self.doc.layers.add('hidden')
        hidden.off()
        for entity in (self.ref, self.outer, self.root, self.inner, self.box, self.child,
                       self.rev, self.number):
            entity.dxf.layer = hidden.dxf.name
            self.assertFalse(self.frames())
            entity.dxf.layer = '0'
        self.rev.is_invisible = True
        self.assertFalse(self.frames())
        self.rev.is_invisible = False
        for ref in (self.root, self.inner, self.child):
            clip = XClip(ref)
            clip.set_block_clipping_path([(0, 0), (200, 100)])
            self.assertFalse(self.frames())
            clip.disable_clipping()
        self.assertEqual(self.frames(), [self.expected()])
        self.root.dxf.rotation = 45
        self.inner.dxf.rotation = -45
        self.assertFalse(self.frames())

    def test_conflict_even_in_another_leaf_and_ambiguous_pair(self):
        fields = self.doc.blocks.new('extra')
        fields.add_mtext('版次：C').set_location((25, 20))
        extra = self.inner.block().add_blockref(fields.name, (0, 0))
        self.assertFalse(self.frames())
        extra.dxf.invisible = 1
        self.assertEqual(self.frames(), [self.expected()])
        duplicate = self.check.add_blockref('PACK', (200, 0))
        self.assertFalse(self.frames())
        duplicate.dxf.invisible = 1
        self.check.add_blockref(self.ref.dxf.name, (0, 0))
        self.assertFalse(self.frames())

    def test_unrelated_fields_cannot_complete_partial_title(self):
        self.rev.is_invisible = True
        self.check.add_text('Rev B').set_placement((300, 20))
        self.doc.layout().add_blockref('PACK', (200, 0))
        self.assertFalse(self.frames())

    def test_repeated_fields_and_truncated_evidence_are_ambiguous(self):
        duplicate = self.inner.block().add_blockref('FIELDS', (10, 20))
        self.assertFalse(self.frames())
        duplicate.dxf.invisible = 1
        self.assertEqual(self.frames(), [self.expected()])
        for i in range(62):
            self.check.add_text('Rev B').set_placement((10, 100 + i))
        self.assertFalse(self.frames())

    def test_rotated_scaled_group_and_line_title(self):
        stamp = self.inner.block()
        stamp.delete_entity(self.box)
        lines(stamp, rect(0, 0, 140, 60))
        self.root.dxf.rotation = 90
        self.root.dxf.xscale = self.root.dxf.yscale = 2
        self.inner.dxf.rotation = -90
        self.inner.dxf.xscale = self.inner.dxf.yscale = .5
        self.root.dxf.insert = (280, -160, 0)
        self.assertEqual(self.frames(), [self.expected()])

    def test_layout_rectangle_cannot_merge_independent_partial_attributes(self):
        model = self.doc.modelspace()
        model.add_lwpolyline(rect(), close=True)
        model.add_lwpolyline(rect(280, 0, 140, 60), close=True)
        self.doc.blocks.new('TAG')
        first = model.add_blockref('TAG', (300, 20))
        second = model.add_blockref('TAG', (300, 40))
        first.add_attrib('REV', 'B', (300, 20))
        second.add_attrib('DWG_NO', 'RX-001', (300, 40))
        self.assertFalse(scan(self.doc))
        second.dxf.invisible = 1
        first.add_attrib('DWG_NO', 'RX-001', (300, 40))
        self.assertEqual(scan(self.doc)[0].reserved, ((280, 0, 420, 60),))

    @unittest.skipUnless(tool('dxf2dwg') and tool('dwgread'), '需要 LibreDWG')
    def test_check_viewport_after_dwg_round_trip(self):
        self.doc.layout().page_setup(size=(420, 297), margins=(0, 0, 0, 0), units='mm')
        self.doc.layout().add_viewport((150, 150), (200, 200), (0, 0), 200)
        doc = round_trip(self.doc)
        self.assertEqual(paper_frames(doc, doc.layouts.get('Check')), [self.expected()])
        data = sheet.payload(precision_review(doc)['viewMatches'])
        path = '/'.join(data['items'][0]['match']['insertPath'])
        data['viewports'] = {path: self.window.dxf.handle}
        result = json.loads(render(doc, sheet.DIGEST, dict(data, format='preview')))
        self.assertIn('Check', [v['layout'] for v in result['viewportChoices'][0]['options']])
        self.assertIn('纸面图框 ' + '/'.join((self.ref.dxf.handle, self.outer.dxf.handle)), result['svg'])
        self.assertIn('data-reserved="title"', result['svg'])
        self.assertFalse(any('issue' in item for item in result['targets']))
        self.assertEqual(render(doc, sheet.DIGEST, data), result['svg'].encode())
        self.assertTrue(render(doc, sheet.DIGEST, dict(data, format='xlsx')).startswith(b'PK'))
