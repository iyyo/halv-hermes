"""外图局部视图必须以模型坐标选择边界，导出与预览共用投影。"""

import json
import unittest
from xml.etree import ElementTree as ET

import test_cad_external_sheet as sample
from cad_dwg_precision import precision_review
from cad_external_sheet import render


class SheetFrameTests(unittest.TestCase):
    def setUp(self):
        fixture = sample.SheetTests()
        fixture.setUp()
        self.doc = fixture.doc
        self.model = fixture.model
        self.face = fixture.face
        self.group = fixture.first
        self.doc.layers.add('TITLE_BLOCK')
        self.doc.layers.add('图框')
        self.border = self.doc.blocks.new('DRAWING_FRAME')
        self.ref = self.model.add_blockref('DRAWING_FRAME', (0, 0))

    def box(self, bounds, layer='0'):
        a, b, c, d = bounds
        return self.border.add_lwpolyline([(a, b), (c, b), (c, d), (a, d)], close=True,
                                         dxfattribs={'layer': layer})

    def data(self):
        report = precision_review(self.doc)
        self.assertFalse(report.get('viewMatchesIncomplete'))
        self.assertEqual(len(report['viewMatches']), 3)
        return sample.payload([row for row in report['viewMatches'] if row['diameter'] == 90])

    def preview(self, data):
        return json.loads(render(self.doc, sample.DIGEST, {**data, 'format': 'preview'}))

    def test_nested_border_uses_inner_bounds_after_translation_and_clips_only_visible_lines(self):
        self.group.dxf.insert = (130, 220, 5)
        self.ref.dxf.insert = (130, 220, 5)
        self.box((-110, -130, 110, 60))
        inner = self.box((-75, -120, 75, 55))
        self.box((55, -120, 75, -12), 'TITLE_BLOCK')
        data = self.data()
        preview = self.preview(data)
        target, = preview['targets']
        self.assertNotIn('issue', target)
        self.assertEqual(preview['svg'].encode(), render(self.doc, sample.DIGEST, data))
        root = ET.fromstring(preview['svg'])
        frame, = root.findall('.//{*}g[@data-frame]')
        self.assertEqual(frame.get('data-frame'), self.ref.dxf.handle + '/' + inner.dxf.handle)
        rect, = frame.findall('{*}rect[@data-reserved]')
        scale = target['radius'] / 45
        self.assertAlmostEqual(float(rect.get('x')), target['cx'] + 55 * scale)
        self.assertAlmostEqual(float(rect.get('y')), target['cy'] + 12 * scale)
        self.assertAlmostEqual(float(rect.get('height')), target['bottom'] - float(rect.get('y')))
        horizontal = [edge for edge in frame.findall('{*}line') if edge.get('y1') == edge.get('y2')]
        self.assertEqual([edge.get('y1') for edge in horizontal], [rect.get('y')])

    def test_locked_title_or_outer_border_conflict_blocks_both_formats(self):
        self.box((-80, -120, 80, 60))
        self.box((46, -40, 80, 20), 'TITLE_BLOCK')
        data = self.data()
        item, = data['items']
        for x in (0.75, 0.94):
            item['position'] = {'x': x, 'y': 0.5}
            preview = self.preview(data)
            target, = preview['targets']
            self.assertEqual(target.get('issue'), 'frame')
            self.assertAlmostEqual(target['x'], x * preview['width'])
            for fmt in ('svg', 'xlsx'):
                with self.assertRaisesRegex(ValueError, '图框'):
                    render(self.doc, sample.DIGEST, {**data, 'format': fmt})
        del item['position']
        self.assertNotIn('issue', self.preview(data)['targets'][0])

    def test_conflicting_frames_block_export_and_other_planes_are_ignored(self):
        self.box((-95, -120, 95, 60))
        self.box((-85, -120, 105, 60))
        data = self.data()
        preview = self.preview(data)
        self.assertIn('多个图框', preview['svg'])
        self.assertEqual(preview['targets'][0].get('issue'), 'frame')
        for fmt in ('svg', 'xlsx'):
            with self.assertRaisesRegex(ValueError, '多个图框'):
                render(self.doc, sample.DIGEST, {**data, 'format': fmt})
        self.ref.dxf.insert = (0, 0, 10)
        self.assertNotIn('data-frame', self.preview(data)['svg'])

    def test_nested_logo_and_frame_layer_circle_cannot_become_flange_holes(self):
        self.box((-110, -130, 110, 60))
        logo = self.doc.blocks.new('LOGO')
        for radius in (45, 28):
            logo.add_circle((0, 0), radius)
        self.border.add_blockref('LOGO', (0, 0))
        self.face.add_circle((35, 0), 4, dxfattribs={'layer': '图框'})
        self.assertEqual(len(self.data()['items']), 1)
