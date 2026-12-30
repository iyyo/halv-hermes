"""纸面嵌套标注的实例变换、避让及图签排除。"""

import unittest
from types import SimpleNamespace
from unittest.mock import patch
from xml.etree import ElementTree as ET

from ezdxf.xclip import XClip

from cad_external_annotations import Annotations
from cad_external_frame_view import FrameAssignmentError
from cad_external_paper import Placement
from cad_external_paper_marks import paper_marks
from cad_external_sheet import render
from cad_external_viewport import viewports
import test_cad_external_paper as paper
import test_cad_external_sheet as sample


class PaperInsertTests(unittest.TestCase):
    def setUp(self):
        self.case = paper.PaperTests()
        self.case.setUp()
        self.doc = self.case.doc
        self.layout = self.case.paper
        self.case.data['items'] = self.case.data['items'][:1]
        self.case.data['items'][0]['position'] = {'x': .25, 'y': .5}
        self.original, = self.case.preview()['targets']
        self.assertNotIn('issue', self.original)
        self.inner = self.doc.blocks.new('内注', base_point=(5, 7))
        self.outer = self.doc.blocks.new('外注', base_point=(10, 20))
        self.child = self.outer.add_blockref('内注', (10, 25), dxfattribs={
            'rotation': 90, 'xscale': 2, 'yscale': 2, 'color': 0})
        # 内块基点映射到 (100,150)，合成比例 4，方向 180°。
        self.ref = self.layout.add_blockref('外注', (110, 150), dxfattribs={
            'rotation': 90, 'xscale': 2, 'yscale': 2, 'layer': 'NOTES', 'color': 1})

    def collision(self, entity):
        result = self.case.preview()
        self.assertEqual(result['targets'], [{**self.original, 'issue': 'annotation'}])
        group = ET.fromstring(result['svg']).find(f'.//{{*}}g[@data-handle="{entity.dxf.handle}"]')
        self.assertIsNotNone(group)
        for fmt in ('svg', 'xlsx'):
            with self.assertRaisesRegex(ValueError, '原图标注'):
                render(self.doc, sample.DIGEST, {**self.case.data, 'format': fmt})
        return group

    def test_rotated_scaled_text_and_inherited_color(self):
        self.case.window.dxf.view_twist_angle = 90
        note = self.inner.add_text('公差', height=1, dxfattribs={'color': 0}).set_placement((5, 7))
        text = self.collision(note).find('{*}text')
        scale = self.original['radius'] / 45 / 2
        self.assertEqual(text.text, '公差')
        self.assertEqual(text.get('fill').lower(), '#ff0000')
        self.assertAlmostEqual(float(text.get('x')), self.original['cx'] - 110 * scale)
        self.assertAlmostEqual(float(text.get('y')), self.original['cy'])
        self.assertAlmostEqual(float(text.get('font-size')), 4 * scale * 1.2)
        self.assertTrue(text.get('transform').startswith('rotate(-180'))
        self.assertEqual(note.dxf.insert, (5, 7, 0))
        self.assertEqual(note.dxf.height, 1)

    def test_crossing_leader_and_repeated_instances(self):
        leader = self.inner.add_leader([(5, -200), (5, 200)])
        before = list(leader.vertices)
        self.assertIsNotNone(self.collision(leader).find('{*}line'))
        self.layout.add_blockref('内注', (240, 150))
        del self.case.data['items'][0]['position']
        result = self.case.preview()
        self.assertNotIn('issue', result['targets'][0])
        self.assertEqual(result['svg'].count(f'data-handle="{leader.dxf.handle}"'), 2)
        self.assertEqual(leader.vertices, before)
        self.assertEqual(render(self.doc, sample.DIGEST, self.case.data), result['svg'].encode())

    def test_nested_dimension_keeps_original_measurement(self):
        dim = self.inner.add_linear_dim(base=(5, 7), p1=(10, -3), p2=(10, 17), angle=90)
        dim.render()
        group = self.collision(dim.dimension)
        self.assertEqual(group.get('data-annotation'), 'DIMENSION')
        self.assertIn('20', [node.text for node in group.findall('{*}text')])

    def test_inherited_layers_and_hidden_instances(self):
        self.doc.layers.get('NOTES').color = 3
        text = self.inner.add_mtext('NOTE', dxfattribs={'char_height': 1}).set_location((5, 7))
        self.case.window.freeze('NOTES')  # 视口冻结只影响模型空间。
        self.assertEqual(self.collision(text).find('{*}text').get('fill').lower(), '#00ff00')
        self.doc.layers.get('NOTES').off()
        self.assertNotIn('NOTE', self.case.preview()['svg'])
        self.doc.layers.get('NOTES').on()
        self.child.dxf.invisible = 1
        self.assertNotIn('NOTE', self.case.preview()['svg'])
        self.child.dxf.invisible = 0
        self.doc.layers.add('HIDDEN').freeze()
        text.dxf.layer = 'HIDDEN'
        self.assertNotIn('NOTE', self.case.preview()['svg'])

    def test_title_block_layer_text_and_reserved_region(self):
        self.inner.add_text('图号: F8', height=1).set_placement((5, 7))
        self.inner.add_text('STAMP', height=1).set_placement((-55, 32))
        self.inner.add_text('TITLE_NOTE', height=1, dxfattribs={'layer': 'TITLE_BLOCK'}).set_placement((5, 7))
        title = self.doc.blocks.new('图签')
        title.add_blockref('内注', (5, 7))
        title.add_text('SIGNATURE', height=2).set_placement((0, 0))
        self.layout.add_blockref('图签', (100, 150))
        result = self.case.preview()
        self.assertEqual(result['targets'], [self.original])
        for value in ('F8', 'STAMP', 'TITLE_NOTE', 'SIGNATURE'):
            self.assertNotIn('>' + value + '<', result['svg'])

    def test_unsupported_instances_keep_preview_and_block_export(self):
        self.inner.add_text('NOTE', height=1).set_placement((5, 7))
        for key, value in [('rotation', 45), ('xscale', -2), ('yscale', 3)]:
            with self.subTest(key=key):
                previous = self.child.dxf.get_default(key)
                setattr(self.child.dxf, key, value)
                self.case.blocked('纸面标注')
                setattr(self.child.dxf, key, previous)
        XClip(self.child).set_block_clipping_path([(0, 0), (10, 10)])
        self.case.blocked('纸面标注')

    def test_array_is_rejected_before_using_a_single_instance(self):
        self.inner.add_text('NOTE', height=1).set_placement((5, 7))
        self.child.dxf.column_spacing = 20
        self.child.dxf.column_count = 2
        window, = viewports(self.doc, self.layout)
        page = Placement(None, '', window, self.layout.name)
        with self.assertRaisesRegex(FrameAssignmentError, '阵列'):
            paper_marks(self.doc, SimpleNamespace(origin=(0, 0)), page, Annotations([], []))
        self.case.blocked('纸面图框图块引用异常')

    def test_traversal_counts_instances_and_rejects_cycles(self):
        self.inner.add_text('NOTE', height=1).set_placement((5, 7))
        window, = viewports(self.doc, self.layout)
        page = Placement(None, '', window, self.layout.name)

        def check():
            with self.assertRaisesRegex(FrameAssignmentError, '超限|循环'):
                paper_marks(self.doc, SimpleNamespace(origin=(0, 0)), page, Annotations([], []))

        for key, value in [('MAX_INSERTS', 1), ('MAX_DEPTH', 1), ('MAX_ENTITIES', len(self.layout) + 1)]:
            with self.subTest(key=key), patch('cad_external_paper_marks.' + key, value):
                check()
        self.inner.add_blockref('外注', (0, 0))
        check()
