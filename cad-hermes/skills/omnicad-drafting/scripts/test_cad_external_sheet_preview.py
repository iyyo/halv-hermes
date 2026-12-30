"""核对预览目标与同一份 SVG 各图块、各分段中的实际圆坐标。"""

import json
from math import cos, dist, sin, tau
import os
import unittest
from unittest.mock import patch
from xml.etree import ElementTree as ET

import cad_external_sheet as sheet
from cad_external_layout import _clearance
from cad_dwg_precision import inspect_files, precision_review
import test_cad_external_sheet as sample


def circle_geometry(node):
    return tuple(float(node.get(key)) for key in ('cx', 'cy', 'r'))


class PreviewTests(unittest.TestCase):
    def setUp(self):
        self.fixture = sample.SheetTests()
        self.fixture.setUp()
        self.doc = self.fixture.doc

    def check_targets(self, preview, items, issues=None):
        self.assertEqual(set(preview), {'svg', 'width', 'height', 'targets'})
        root = ET.fromstring(preview['svg'])
        self.assertEqual(list(map(float, root.get('viewBox').split())), [0, 0, preview['width'], preview['height']])
        expected = {item['id']: item.get('number', i) for i, item in enumerate(items, 1)}
        targets = {entry['id']: entry for entry in preview['targets']}
        self.assertEqual(len(preview['targets']), len(items))
        self.assertEqual({key: target['number'] for key, target in targets.items()}, expected)
        segments = []
        for section in root.findall(sample.SVG + 'g[@data-insert]'):
            # A fresh drawing layer starts each segment. Handles recur at different vertical offsets.
            circles = {}
            for group in section.findall(sample.SVG + 'g'):
                handle = group.get('data-source')
                if handle is None:
                    circles = {c.get('data-handle'): c for c in group.findall(sample.SVG + 'circle')}
                    segments.append(0)
                    continue
                segments[-1] += 1
                target = targets.pop(section.get('data-insert') + '/' + handle)
                keys = {'id', 'number', 'x', 'y', 'r', 'cx', 'cy', 'radius', 'top', 'bottom'}
                issue = (issues or {}).get(target['id'])
                if issue:
                    keys.add('issue')
                    self.assertEqual(target['issue'], issue)
                self.assertEqual(set(target), keys)
                self.assertTrue(0 <= target['top'] < target['bottom'] <= preview['height'])
                self.assertEqual(target['number'], int(group.find(sample.SVG + 'text').text))
                bubble = group.findall(sample.SVG + 'circle')[-1]
                self.assertEqual((target['x'], target['y'], target['r']), circle_geometry(bubble))
                self.assertEqual((target['cx'], target['cy'], target['radius']), circle_geometry(circles[handle]))
                for x, y, radius in (circle_geometry(bubble), circle_geometry(circles[handle])):
                    self.assertGreater(radius, 0)
                    self.assertGreaterEqual(x, radius)
                    self.assertGreaterEqual(y - radius, target['top'])
                    self.assertLessEqual(x + radius, preview['width'])
                    self.assertLessEqual(y + radius, target['bottom'])
        self.assertFalse(targets)
        return segments

    def test_interleaved_nested_instances_and_repeated_drawing_segments(self):
        for x in range(-20, 20, 2):
            self.fixture.face.add_circle((x, 5), 0.5)
            for edge in (x - 0.5, x + 0.5):
                self.fixture.side.add_line((edge, 0), (edge, 12))
        self.fixture.model.add_blockref('组件', (500, 0))
        data = sample.payload(precision_review(self.doc)['viewMatches'])
        items = data['items']
        self.assertEqual(len(items), 46)
        data['items'] = [row for pair in zip(items[:23], items[23:]) for row in pair]
        data['items'][0].update(number=999999, basis='核对<&>"' * 20)
        data['items'][41]['number'] = 700001
        data['items'][42]['number'] = 600002
        with patch.object(sheet, '_route', wraps=sheet._route) as route:
            preview = json.loads(sheet.render(self.doc, sample.DIGEST, {**data, 'format': 'preview'}))
            self.assertEqual(route.call_count, 4)
        self.assertEqual(preview['svg'].encode('utf-8'), sheet.render(self.doc, sample.DIGEST, data))
        self.assertEqual(self.check_targets(preview, data['items']), [20, 3, 20, 3])
        by_id = {t['id']: t for t in preview['targets']}
        for item in data['items']:
            t = by_id[item['id']]
            item['position'] = {'x': t['x'] / preview['width'], 'y': (t['y'] - t['top']) / (t['bottom'] - t['top'])}
        locked = self.preview(data['items'])
        for target in locked['targets']:
            for key in ('x', 'y', 'r', 'top', 'bottom'):
                self.assertAlmostEqual(target[key], by_id[target['id']][key])

    def preview(self, items, issues=None):
        data = {**self.fixture.data, 'items': items}
        result = json.loads(sheet.render(self.doc, sample.DIGEST, {**data, 'format': 'preview'}))
        self.check_targets(result, items, issues)
        if issues:
            for options in ({}, {'format': 'svg'}, {'format': 'xlsx'}):
                with self.assertRaisesRegex(ValueError, '气泡位置待调整'):
                    sheet.render(self.doc, sample.DIGEST, {**data, **options})
        else:
            self.assertEqual(result['svg'].encode(), sheet.render(self.doc, sample.DIGEST, data))
        return result

    def test_locked_balloon_over_original_text_blocks_both_formats(self):
        items = self.fixture.data['items'][:1]
        note = self.fixture.face.add_text('A8', dxfattribs={'insert': (-62, 0), 'height': 3})
        auto = self.preview(items)
        root = ET.fromstring(auto['svg'])
        label = root.find(f'.//{sample.SVG}g[@data-annotation="TEXT"][@data-handle="{note.dxf.handle}"]/{sample.SVG}text')
        self.assertEqual(label.text, 'A8')
        target = auto['targets'][0]
        x = float(label.get('x')) + float(label.get('textLength')) / 2
        y = float(label.get('y')) - float(label.get('font-size')) / 3
        items[0]['position'] = {'x': x / auto['width'], 'y': (y - target['top']) / (target['bottom'] - target['top'])}
        self.preview(items, {items[0]['id']: 'annotation'})
        del items[0]['position']
        self.assertEqual(self.preview(items), auto)

    def test_clearance_only_counts_unrelated_hole_chords(self):
        for circle in [((0, 0), 30), ((14, 0), 6), ((50, 5), 5), ((5, 0), 2), ((110, 0), 3)]:
            with self.subTest(circle=circle):
                self.assertEqual(_clearance((0, 0), 10, (100, 0), [circle]), 0)
        self.assertEqual(_clearance((0, 0), 10, (100, 0), [((50, 0), 5)]), 1)

    def test_alternatives_after_all_column_offsets_cross_unselected_holes(self):
        holes = [self.fixture.face.add_circle((-35, y), 2.48) for y in range(-15, 16, 5)]
        result = self.preview(self.fixture.data['items'][1:2])
        root = ET.fromstring(result['svg'])
        line = root.find(f'.//{sample.SVG}g[@data-source]/{sample.SVG}line')
        a, b, c, d = (float(line.get(k)) for k in ('x1', 'y1', 'x2', 'y2'))
        for hole in holes:
            node = root.find(f'.//{sample.SVG}circle[@data-handle="{hole.dxf.handle}"]')
            x, y, r = circle_geometry(node)
            distance = abs((x - a) * (d - b) - (y - b) * (c - a)) / dist((a, b), (c, d))
            self.assertGreaterEqual(distance, r)

    def test_auto_exhausted_routes_report_leader_and_block_exports(self):
        # 三圈小孔各错开三分之一节距，任意方向至少穿过一个孔。
        for distance, offset in [(5.1, 0), (7, 1 / 3), (9, 2 / 3)]:
            for i in range(16):
                angle = tau * (i + offset) / 16
                self.fixture.face.add_circle((35 + distance * cos(angle), distance * sin(angle)), .94)
        items = sample.payload(precision_review(self.doc)['viewMatches'])['items']
        hole = next(item for item in items if item['nominal'] == 8)
        self.preview([hole], {hole['id']: 'leader'})

    def test_locked_inner_ring_crossing_hole_or_only_outer_rim(self):
        item = self.fixture.data['items'][1]
        item['position'] = {'x': .85, 'y': .5}
        target = self.preview([item], {item['id']: 'leader'})['targets'][0]
        self.assertEqual((target['x'], target['y']), (1326, 494))
        item['position']['x'] = .1
        self.preview([item])

    def test_locked_bounds_and_source_center_remain_renderable(self):
        item = self.fixture.data['items'][0]
        for ratio, issue in [(0, 'bounds'), (1, 'bounds'), (.5, 'overlap')]:
            with self.subTest(ratio=ratio):
                item['position'] = {'x': ratio, 'y': ratio}
                target = self.preview([item], {item['id']: issue})['targets'][0]
                if ratio == .5:
                    self.assertEqual((target['x'], target['y']), (target['cx'], target['cy']))

    def test_locked_bubbles_overlap_or_leaders_cross(self):
        items = self.fixture.data['items'][1:]
        for issue, points in [('overlap', [(.1, .2), (.1, .2)]), ('leader', [(.87, .32), (.8, .05)])]:
            for item, (x, y) in zip(items, points):
                item['position'] = {'x': x, 'y': y}
            result = self.preview(items, {item['id']: issue for item in items})
            for target, (x, y) in zip(result['targets'], points):
                self.assertEqual(target['x'], x * result['width'])
                self.assertEqual(target['y'], target['top'] + y * (target['bottom'] - target['top']))

    def test_auto_yields_to_lock_then_resets(self):
        items = self.fixture.data['items']
        initial = self.preview(items)
        slot = initial['targets'][1]
        items[0]['position'] = {'x': slot['x'] / initial['width'],
                                'y': (slot['y'] - slot['top']) / (slot['bottom'] - slot['top'])}
        fixed, moved, _ = self.preview(items)['targets']
        self.assertEqual((fixed['x'], fixed['y']), (slot['x'], slot['y']))
        self.assertNotEqual((moved['x'], moved['y']), (slot['x'], slot['y']))
        items[0]['position'] = None
        self.assertEqual(self.preview(items), initial)

    def test_invalid_position_input(self):
        data = {**self.fixture.data, 'format': 'preview'}
        for position in [[], {'x': 0}, *({'x': x, 'y': .5} for x in (-.1, 1.1, True, '0', float('nan')))]:
            data['items'][0]['position'] = position
            with self.assertRaisesRegex(ValueError, '比例坐标'):
                sheet.render(self.doc, sample.DIGEST, data)

    def test_volume_limit_includes_json_escaping_and_target_metadata(self):
        data = self.fixture.data
        raw = sheet.render(self.doc, sample.DIGEST, {**data, 'format': 'preview'})
        with patch.object(sheet, 'MAX_OUTPUT', len(raw) - 1):
            self.assertTrue(sheet.render(self.doc, sample.DIGEST, data).startswith(b'<svg'))
            with self.assertRaisesRegex(ValueError, '超过'):
                sheet.render(self.doc, sample.DIGEST, {**data, 'format': 'preview'})

    def test_rejects_duplicate_numbers_and_stale_matches(self):
        data = {**self.fixture.data, 'format': 'preview'}
        data['items'][0]['number'] = 2
        with self.assertRaisesRegex(ValueError, '编号重复'):
            sheet.render(self.doc, sample.DIGEST, data)
        data['items'][0]['number'] = 1
        data['items'][0]['match']['projections'][0]['axis'] = 'y'
        with self.assertRaisesRegex(ValueError, '投影'):
            sheet.render(self.doc, sample.DIGEST, data)

    @unittest.skipUnless(sample.RX.is_file() and sample.READER, '需要 RX 原图和 LibreDWG')
    def test_rx_cli_preview_and_default_export_are_identical(self):
        with patch.dict(os.environ, HALV_CAD_DWGREAD=sample.READER):
            report = inspect_files(sample.RX)
        data = sample.payload(report['viewMatches'])
        data['items'][0]['number'] = 654321
        outputs = []
        for request in (data, {**data, 'format': 'preview'}):
            raw = json.dumps(request, ensure_ascii=False).encode('utf-8')
            result = sample.cli(sample.RX, report['sourceSha256'], raw)
            self.assertEqual(result.returncode, 0, result.stderr)
            outputs.append(result.stdout)
        preview = json.loads(outputs[1].decode('utf-8'))
        self.assertEqual(preview['svg'].encode('utf-8'), outputs[0])
        marks = ET.fromstring(preview['svg']).findall(f'.//{sample.SVG}g[@data-annotation="DIMENSION"]')
        self.assertCountEqual([mark.get('data-handle') for mark in marks], ['96', 'A4', 'B1', 'BF', 'CF'])
        self.assertCountEqual([''.join(mark.itertext()).strip() for mark in marks],
                              ['Ø90', 'Ø7', 'Ø72', '120.0°', 'Ø51'])
        self.assertTrue(any(mark.find(f'{sample.SVG}path[@data-kind="ARC"]') is not None for mark in marks))
        self.assertEqual(self.check_targets(preview, data['items']), [2])
        self.assertCountEqual([t['id'] for t in preview['targets']], ['7E/8B', '7E/90'])


if __name__ == '__main__':
    unittest.main()
