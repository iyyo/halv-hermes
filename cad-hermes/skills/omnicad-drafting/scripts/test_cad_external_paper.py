"""端视、标注、气泡与纸面图框在同一投影下定位和导出。"""

import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from xml.etree import ElementTree as ET

from cad_external_sheet import render
from deliver_drawing import read_dwg
import test_cad_external_sheet as sample


class PaperTests(unittest.TestCase):
    def setUp(self):
        self.fixture = sample.SheetTests()
        self.fixture.setUp()
        self.doc = self.fixture.doc
        self.doc.layers.add('SHEET_BORDER')
        self.doc.layers.add('TITLE_BLOCK')
        self.doc.layers.add('NOTES')
        self.paper = self.doc.layouts.get('Layout1')
        self.paper.page_setup(size=(420, 297), margins=(0, 0, 0, 0), units='mm')
        self.paper.add_lwpolyline([(10, 10), (410, 10), (410, 287), (10, 287)], close=True,
                                  dxfattribs={'layer': 'SHEET_BORDER'})
        self.paper.add_lwpolyline([(320, 10), (410, 10), (410, 118), (320, 118)], close=True,
                                  dxfattribs={'layer': 'TITLE_BLOCK'})
        self.window = self.paper.add_viewport((210, 150), (360, 260), (0, 0), 130)
        self.data = self.fixture.data
        self.path = self.data['items'][0]['id'].rsplit('/', 1)[0]

    def preview(self):
        return json.loads(render(self.doc, sample.DIGEST, {**self.data, 'format': 'preview'}))

    def blocked(self, message):
        result = self.preview()
        self.assertIn(message, result['svg'])
        self.assertTrue(all(t.get('issue') == 'frame' for t in result['targets']))
        for fmt in ('svg', 'xlsx'):
            with self.assertRaisesRegex(ValueError, message):
                render(self.doc, sample.DIGEST, {**self.data, 'format': fmt})
        return result

    def test_choose_layout_and_switch_projection_for_whole_nested_path(self):
        other = self.doc.layouts.new('转向图')
        window = other.add_viewport((200, 150), (240, 240), (0, 0), 240)
        window.dxf.view_twist_angle = 90
        other.add_text('SECOND', height=2).set_placement((210, 160))
        options = [
            {'handle': self.window.dxf.handle, 'layout': 'Layout1', 'scale': 2, 'rotation': 0},
            {'handle': window.dxf.handle, 'layout': '转向图', 'scale': 1, 'rotation': 90},
        ]
        expected = [{'path': self.path, 'options': options}]
        self.assertEqual(self.blocked('多个视口')['viewportChoices'], expected)
        for option in options:
            with self.subTest(layout=option['layout']):
                self.data['viewports'] = {self.path: option['handle']}
                result = self.preview()
                self.assertEqual(result['viewportChoices'], expected)
                self.assertIn(f'data-viewport="{option["handle"]}"', result['svg'])
                self.assertEqual('SECOND' in result['svg'], option['rotation'] == 90)
                outer, _, hole = result['targets']
                self.assertAlmostEqual(hole['cy'] - outer['cy'],
                                       -35 * outer['radius'] / 45 if option['rotation'] else 0)
                self.assertEqual(render(self.doc, sample.DIGEST, self.data), result['svg'].encode())
                self.assertTrue(render(self.doc, sample.DIGEST, {**self.data, 'format': 'xlsx'}).startswith(b'PK'))

    def test_stale_selection_requires_explicit_replacement_or_clear(self):
        other = self.paper.add_viewport((100, 100), (150, 150), (0, 0), 70)
        self.data['viewports'] = {self.path: other.dxf.handle}
        option = {'handle': self.window.dxf.handle, 'layout': 'Layout1', 'scale': 2, 'rotation': 0}
        for options in ([option], []):
            self.assertEqual(self.blocked('已失效')['viewportChoices'], [{'path': self.path, 'options': options}])
            self.window.dxf.status = other.dxf.status = 0
        self.data['viewports'] = {}
        result = self.preview()
        self.assertNotIn('viewportChoices', result)
        self.assertEqual(render(self.doc, sample.DIGEST, self.data), result['svg'].encode())

    def test_selection_is_scoped_to_instance_and_excludes_frozen_geometry(self):
        self.fixture.model.add_blockref('组件', (500, 0))
        self.data = sample.payload(sample.precision_review(self.doc)['viewMatches'])
        other = self.paper.add_viewport((210, 150), (360, 260), (500, 0), 130)
        self.data['viewports'] = {self.path: other.dxf.handle}
        result = self.preview()
        self.assertEqual([row['path'] for row in result['viewportChoices']], [self.path])
        for target in result['targets']:
            self.assertEqual(target.get('issue') == 'frame', target['id'].startswith(self.path + '/'))
        self.fixture.hole.dxf.layer = 'NOTES'
        other.dxf.view_center_point = (0, 0)
        other.freeze('NOTES')
        self.assertEqual([o['handle'] for o in self.preview()['viewportChoices'][0]['options']],
                         [self.window.dxf.handle])

    def test_invalid_selection_mapping(self):
        for mapping in ([], None, {self.path: 1}, {self.data['items'][0]['id']: self.window.dxf.handle}):
            with self.subTest(mapping=mapping), self.assertRaisesRegex(ValueError, '源图块路径'):
                render(self.doc, sample.DIGEST, {**self.data, 'viewports': mapping})

    def test_turning_viewport_preserves_nominals_rotates_local_notes_and_preserves_paper_text(self):
        self.window.dxf.view_twist_angle = 90
        self.fixture.face.add_text('MODEL', height=2).set_placement((-18, 15))
        self.paper.add_text('PAPER', height=4).set_placement((235, 175))
        self.paper.add_text('OUTSIDE', height=4).set_placement((5, 290))
        self.paper.add_text('STAMP', height=4).set_placement((325, 60))
        result = self.preview()
        root = ET.fromstring(result['svg'])
        self.assertEqual(root.find('.//{*}g[@data-viewport]').get('data-viewport'), self.window.dxf.handle)
        self.assertIn('比例 2×', result['svg'])
        texts = {e.text: e for e in root.findall('.//{*}text')}
        self.assertNotIn('OUTSIDE', texts)
        self.assertNotIn('STAMP', texts)
        self.assertTrue(texts['MODEL'].get('transform').startswith('rotate(-90'))
        self.assertEqual(float(texts['PAPER'].get('transform').split('(')[1].split()[0]), 0)
        outer, _, hole = result['targets']
        scale = outer['radius'] / 45
        self.assertAlmostEqual(hole['cx'], outer['cx'])
        self.assertAlmostEqual(hole['cy'], outer['cy'] - 35 * scale)
        self.assertAlmostEqual(float(texts['PAPER'].get('x')), outer['cx'] + 12.5 * scale)
        self.assertAlmostEqual(float(texts['PAPER'].get('y')), outer['cy'] - 12.5 * scale)
        self.assertIn('Ø8', texts)
        box = root.find('.//{*}rect[@data-reserved]')
        self.assertAlmostEqual(float(box.get('x')), outer['cx'] + 55 * scale)
        self.assertAlmostEqual(float(box.get('y')), outer['cy'] + 16 * scale)
        self.assertEqual(render(self.doc, sample.DIGEST, self.data), result['svg'].encode())

    def test_title_area_blocks_both_formats(self):
        self.data['items'] = self.data['items'][:1]
        self.data['items'][0]['position'] = {'x': 0.77, 'y': 0.78}
        self.blocked('图框')

    def test_cropped_ambiguous_and_unsupported_views_do_not_export(self):
        self.window.dxf.view_height = 70
        self.blocked('被视口裁切')
        self.window.dxf.view_height = 130
        other = self.paper.add_viewport((100, 100), (150, 150), (0, 0), 150)
        self.blocked('多个视口')
        other.dxf.status = 0
        self.window.dxf.view_twist_angle = 30
        self.blocked('扭转角')

    def test_center_outside_viewport_still_detects_edge_and_corner_cuts(self):
        # 视口半宽 90、半高 65，端视圆半径 45。
        for center in [(120, 0), (-120, -95)]:
            with self.subTest(center=center):
                self.window.dxf.view_center_point = center
                self.blocked('被视口裁切')

    def test_external_tangency_and_corner_gap_allow_model_fallback(self):
        for center in [(135, 0), (125, 100)]:
            with self.subTest(center=center):
                self.window.dxf.view_center_point = center
                result = self.preview()
                self.assertNotIn('data-viewport', result['svg'])
                self.assertTrue(all('issue' not in t for t in result['targets']))
                self.assertEqual(render(self.doc, sample.DIGEST, self.data), result['svg'].encode())

    @unittest.skipUnless(sample.READER and sample.RX.is_file(), '需要 RX 原图和 LibreDWG')
    def test_rx_uses_complete_viewport_74_for_preview_and_export(self):
        with TemporaryDirectory() as temp:
            doc = read_dwg(sample.READER, sample.RX, Path(temp) / 'rx.dxf')
        data = sample.payload(sample.precision_review(doc)['viewMatches'])
        result = json.loads(render(doc, sample.DIGEST, {**data, 'format': 'preview'}))
        root = ET.fromstring(result['svg'])
        self.assertEqual([g.get('data-viewport') for g in root.findall('.//{*}g[@data-viewport]')], ['74'])
        self.assertEqual(len(result['targets']), 2)
        self.assertTrue(all('issue' not in t for t in result['targets']))
        self.assertEqual(render(doc, sample.DIGEST, data), result['svg'].encode())
        self.assertNotIn('viewportChoices', result)
        path = data['items'][0]['id'].rsplit('/', 1)[0]
        self.assertEqual(render(doc, sample.DIGEST, {**data, 'viewports': {path: '74'}}), result['svg'].encode())
        self.doc, self.data = doc, {**data, 'viewports': {path: '71'}}
        choices = self.blocked('已失效')['viewportChoices']
        self.assertEqual([o['handle'] for o in choices[0]['options']], ['74'])

    def test_viewport_frozen_geometry_and_notes(self):
        self.fixture.face.add_text('HIDE', height=2, dxfattribs={'layer': 'NOTES'}).set_placement((0, 10))
        self.assertIn('HIDE', self.preview()['svg'])
        self.window.freeze('NOTES')
        self.assertNotIn('HIDE', self.preview()['svg'])
        self.fixture.hole.dxf.layer = 'NOTES'
        self.blocked('冻结')
