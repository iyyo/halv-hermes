"""原图检验草稿的视口证据、冻结层继承和真实工程图回归。"""

from hashlib import sha256
import json
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import unittest

from ezdxf.lldxf import const

from cad_external_frame_view import FrameAssignmentError
from cad_external_paper import paper_views
from cad_external_sheet import render
from deliver_drawing import read_dwg
import test_cad_external_paper as paper
import test_cad_external_sheet as sample


class ViewportEvidenceTests(unittest.TestCase):
    def setUp(self):
        self.case = paper.PaperTests()
        self.case.setUp()
        self.window = self.case.window
        self.data = self.case.data

    def evidence(self):
        return {'ok': True, 'result': [{
            'layout': 'Layout1', 'handle': self.window.dxf.handle, 'id': self.window.dxf.id,
            'lambda': 2, 'scale_ratio': '2:1', 'twist_deg': 0, 'non_plan': False, 'perspective': False,
            'paper_bbox': [30, 20, 390, 280], 'clip_model_bbox': [-90, -65, 90, 65],
            'clip_model_polygon': [[90, 65], [90, -65], [-90, -65], [-90, 65]],
            'frozen_layers_in_vp': [],
        }]}

    def test_missing_active_metadata_cannot_silently_use_defaults_or_model(self):
        for key in ('id', 'status', 'view_center_point', 'view_height'):
            with self.subTest(key=key):
                previous = self.window.dxf.get(key)
                self.window.dxf.discard(key)
                try:
                    self.case.blocked('视口')
                finally:
                    self.window.dxf.set(key, previous)
        self.window.dxf.status = 0
        self.assertNotIn('data-viewport', self.case.preview()['svg'])

    def test_missing_chosen_viewport_and_unsupported_projection_block_both_exports(self):
        self.data['viewports'] = {self.case.path: self.window.dxf.handle}
        self.window.dxf.flags |= const.VSF_PERSPECTIVE_MODE
        self.case.blocked('透视')
        self.case.paper.delete_entity(self.window)
        self.case.blocked('已失效')

    def test_layer_zero_inherits_the_insert_layer_for_geometry_and_notes(self):
        self.case.doc.layers.add('ASSEMBLY')
        self.case.fixture.first.dxf.layer = 'ASSEMBLY'
        self.case.fixture.face.add_text('INHERITED', height=2).set_placement((0, 10))
        self.window.freeze('0')
        preview = self.case.preview()
        self.assertIn('INHERITED', preview['svg'])
        self.assertIn('data-viewport', preview['svg'])
        self.assertEqual(render(self.case.doc, sample.DIGEST, self.data), preview['svg'].encode())
        self.window.freeze('assembly')
        self.case.blocked('冻结')

    def test_full_circle_in_concave_cutout_cannot_fall_back_to_model(self):
        boundary = self.case.paper.add_lwpolyline([
            (30, 20), (390, 20), (390, 280), (310, 280),
            (310, 50), (110, 50), (110, 280), (30, 280),
        ], close=True)
        self.window.dxf.flags |= const.VSF_NON_RECTANGULAR_CLIPPING
        self.window.dxf.clipping_boundary_handle = boundary.dxf.handle
        self.case.blocked('裁切')

    def test_disjoint_triangle_inside_overlapping_boxes_keeps_model_view(self):
        self.window.dxf.view_height = 520
        boundary = self.case.paper.add_lwpolyline([(30, 20), (260, 20), (30, 200)], close=True)
        self.window.dxf.flags |= const.VSF_NON_RECTANGULAR_CLIPPING
        self.window.dxf.clipping_boundary_handle = boundary.dxf.handle
        preview = self.case.preview()
        self.assertNotIn('data-viewport', preview['svg'])
        self.assertEqual(render(self.case.doc, sample.DIGEST, self.data), preview['svg'].encode())

    def test_cross_check_before_preview_and_export(self):
        original = self.case.preview()
        self.assertNotIn('viewportWarning', original)
        self.data['maiyulaoViewports'] = self.evidence()
        self.assertEqual(original, self.case.preview())
        for change in [
            {'lambda': 0.5}, {'lambda': True}, {'twist_deg': 90}, {'non_plan': True},
            {'perspective': True}, {'id': 1}, {'layout': 'Other'}, {'handle': 'BAD'},
            {'paper_bbox': [30, 21, 390, 280]}, {'clip_model_bbox': None},
            {'clip_model_polygon': [[90, 65], [-90, -65], [90, -65], [-90, 65]]},
            {'frozen_layers_in_vp': ['NOTES']},
        ]:
            with self.subTest(change=change):
                evidence = self.evidence()
                evidence['result'][0].update(change)
                self.data['maiyulaoViewports'] = evidence
                self.assertIn('卖鱼佬视口待核', self.case.blocked('视口')['viewportWarning'])
        for evidence in [None, {'ok': False}, {'ok': True, 'result': []}, dict(self.evidence(), degraded=True),
                         {'ok': True, 'result': self.evidence()['result'] * 2}]:
            with self.subTest(evidence=evidence):
                self.data['maiyulaoViewports'] = evidence
                self.assertIn('卖鱼佬视口待核', self.case.blocked('视口')['viewportWarning'])

    def test_frame_only_failure_with_matching_viewports_is_not_a_reader_conflict(self):
        self.data['maiyulaoViewports'] = self.evidence()
        self.data['items'] = self.data['items'][:1]
        self.data['items'][0]['position'] = {'x': 0.77, 'y': 0.78}
        self.assertNotIn('viewportWarning', self.case.blocked('图框'))

    def test_frozen_layers_checked_even_when_they_only_hide_notes(self):
        self.window.freeze('NOTES')
        evidence = self.evidence()
        self.data['maiyulaoViewports'] = evidence
        self.case.blocked('冻结')
        evidence['result'][0]['frozen_layers_in_vp'] = ['notes']
        self.assertIn('data-viewport', self.case.preview()['svg'])


CLI = Path(os.environ.get('LOCALAPPDATA', '')) / 'HALV-CAD/cad-runtimes/maiyulao-13.4.0/maiyulao-cad.exe'
ARCH = Path('D:/auto2019/AutoCAD 2019/Sample/Sheet Sets/Architectural')


def native_viewports(path):
    code = 'return cad.open(' + json.dumps(path.name) + ').viewports({layout:"all"});'
    process = subprocess.run([str(CLI), 'eval', '-', '--workspace', str(path.parent), '--json'],
                             input=code.encode(), capture_output=True, timeout=30, check=True)
    return json.loads(process.stdout)


@unittest.skipUnless(sample.READER and CLI.is_file(), '需要本机 LibreDWG 和卖鱼佬 v13.4.0')
class EngineeringViewportTests(unittest.TestCase):
    @unittest.skipUnless((ARCH / 'A-05.dwg').is_file(), '需要 AutoCAD A-05 工程样图')
    def test_a05_scale_and_viewport_specific_frozen_layers(self):
        path = ARCH / 'A-05.dwg'
        with TemporaryDirectory() as temp:
            doc = read_dwg(sample.READER, path, Path(temp) / 'a05.dxf')
        evidence = native_viewports(path)
        rows = {r['handle']: r for r in evidence['result']}
        self.assertEqual(set(rows), {'25E2E', '25E6B', '25E89', '25F14'})
        evidence['result'].reverse()
        pages = paper_views(doc, {'maiyulaoViewports': evidence})
        self.assertIsInstance(pages, list)
        windows = {v.handle: v for _, v, _ in pages}
        self.assertAlmostEqual(windows['25E2E'].scale, 1 / 48)
        self.assertAlmostEqual(windows['25E6B'].scale, 1 / 24)
        self.assertAlmostEqual(windows['25E89'].scale, 1 / 4)
        self.assertIn('STAIR1|Arch_Detail_ANNOT_24', rows['25E2E']['frozen_layers_in_vp'])
        self.assertIn('STAIR1|Arch_Detail_ANNOT_48', rows['25E6B']['frozen_layers_in_vp'])
        rows['25E2E']['frozen_layers_in_vp'] = rows['25E6B']['frozen_layers_in_vp']
        self.assertIsInstance(paper_views(doc, {'maiyulaoViewports': evidence}), FrameAssignmentError)

    @unittest.skipUnless((ARCH / 'S-02.dwg').is_file(), '需要 AutoCAD S-02 工程样图')
    def test_s02_real_notch_and_same_bbox_rectangle(self):
        path = ARCH / 'S-02.dwg'
        with TemporaryDirectory() as temp:
            doc = read_dwg(sample.READER, path, Path(temp) / 's02.dxf')
        evidence = native_viewports(path)
        pages = paper_views(doc, {'maiyulaoViewports': evidence})
        self.assertIsInstance(pages, list)
        self.assertEqual(len(pages), 27)
        window = next(v for _, v, _ in pages if v.handle == '2A4C0')
        self.assertAlmostEqual(window.scale, 1 / 24)
        self.assertEqual(len(window.clip.points), 6)
        self.assertEqual(len(doc.entitydb[window.handle].frozen_layers), 14)
        self.assertFalse(window.clip.contains((340, -1100)))
        self.assertTrue(window.clip.contains((400, -1100)))
        row = next(r for r in evidence['result'] if r['handle'] == window.handle)
        x, y, right, top = row['clip_model_bbox']
        row['clip_model_polygon'] = [[x, y], [right, y], [right, top], [x, top]]
        self.assertIsInstance(paper_views(doc, {'maiyulaoViewports': evidence}), FrameAssignmentError)

    @unittest.skipUnless(sample.RX.is_file(), '需要 RX 原图')
    def test_rx_sheet_process_rejects_missing_complete_viewport(self):
        with TemporaryDirectory() as temp:
            doc = read_dwg(sample.READER, sample.RX, Path(temp) / 'rx.dxf')
        data = sample.payload(sample.precision_review(doc)['viewMatches'])
        data['maiyulaoViewports'] = native_viewports(sample.RX)
        digest = sha256(sample.RX.read_bytes()).hexdigest()
        result = sample.cli(sample.RX, digest, json.dumps(data).encode())
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn(b'data-viewport="74"', result.stdout)
        rows = data['maiyulaoViewports']['result']
        self.assertEqual({r['handle'] for r in rows}, {'71', '74', '77', '79'})
        rows.remove(next(r for r in rows if r['handle'] == '74'))
        result = sample.cli(sample.RX, digest, json.dumps(data).encode())
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('视口', result.stderr.decode('utf-8'))
