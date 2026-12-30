"""外图密集孔环从 DXF 读图、分段锁定到 SVG 和 XLSX 导出的回归。"""

import json
from math import cos, dist, sin, tau
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from xml.etree import ElementTree as ET

from cad_dwg_precision import inspect_files
from cad_external_sheet import sheet
import test_cad_external_sheet as sample
import test_cad_external_sheet_preview as preview_tests
from test_cad_external_xlsx import parse


class DenseRingTests(unittest.TestCase):
    def ring(self, count, offset):
        fixture = sample.SheetTests()
        fixture.setUp()
        fixture.face.delete_entity(fixture.hole)
        handles = []
        # 偏转部分孔距，避免前后孔在侧视图上投影重合。
        for i in range(count):
            angle = tau * (i + offset) / count
            x, y = round(36 * cos(angle), 6), round(36 * sin(angle), 6)
            handles.append(fixture.face.add_circle((x, y), 2).dxf.handle)
            for edge in (x - 2, x + 2):
                fixture.side.add_line((edge, 0), (edge, 12))
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = Path(folder.name) / 'ring.dxf'
        fixture.doc.saveas(self.path)
        report = inspect_files(self.path)
        self.digest = report['sourceSha256']
        matches = {m['circleHandle']: m for m in report['viewMatches'] if m['diameter'] == 4}
        self.assertCountEqual(handles, matches)
        self.data = sample.payload([matches[h] for h in handles])
        return self.data['items']

    def output(self, kind):
        return sheet(self.path, self.digest, {**self.data, 'format': kind})

    def check_exports(self, segments):
        preview = json.loads(self.output('preview'))
        targets = preview['targets']
        self.assertEqual([(t['number'], t['issue']) for t in targets if 'issue' in t], [])
        items = self.data['items']
        self.assertEqual(preview_tests.PreviewTests().check_targets(preview, items), segments)
        svg = self.output('svg')
        self.assertEqual(svg, preview['svg'].encode())
        self.check_leaders(svg, items)
        _, _, cells = parse(self.output('xlsx'))
        for i, item in enumerate(items, 5):
            self.assertEqual((cells[f'A{i}'], cells[f'B{i}']), (item.get('number', i - 4), item['id']))
        return preview

    def check_leaders(self, svg, items):
        # 从导出的线段量到本段全部孔心的距离，含分到下一段的孔。
        holes = {}
        for group in ET.fromstring(svg).findall(f'.//{sample.SVG}g[@data-insert]/{sample.SVG}g'):
            handle = group.get('data-source')
            if handle is None:
                holes = {node.get('data-handle'): node for node in group.findall(sample.SVG + 'circle')}
                self.assertEqual(len(holes), len(items) + 2)
                continue
            line = group.find(sample.SVG + 'line')
            a, b, c, d = (float(line.get(key)) for key in ('x1', 'y1', 'x2', 'y2'))
            self.assertAlmostEqual(dist((a, b), sample.center(holes[handle])), float(holes[handle].get('r')))
            dx, dy = c - a, d - b
            for item in items:
                hole = holes[item['match']['circleHandle']]
                x, y, r = preview_tests.circle_geometry(hole)
                t = ((x - a) * dx + (y - b) * dy) / (dx * dx + dy * dy)
                if 0 < t < 1:
                    self.assertGreaterEqual(dist((x, y), (a + t * dx, b + t * dy)), r - 1e-6)

    def test_without_annotations_routes_around_all_holes(self):
        for count, offset, segments in [(18, .125, [18]), (24, .25, [20, 4]), (32, .25, [20, 12])]:
            with self.subTest(count=count):
                self.ring(count, offset)
                self.check_exports(segments)

    def test_reflow_keeps_lock_and_rejects_conflicting_locks(self):
        items = self.ring(32, .25)
        items[0]['position'] = {'x': .9, 'y': .5}
        preview = self.check_exports([20, 12])
        first = preview['targets'][0]
        expected = (.9 * preview['width'], (first['top'] + first['bottom']) / 2)
        self.assertEqual((first['x'], first['y']), expected)
        items[1]['position'] = items[0]['position']
        blocked = json.loads(self.output('preview'))
        for target in blocked['targets'][:2]:
            self.assertEqual(target['issue'], 'overlap')
            self.assertEqual((target['x'], target['y']), expected)
        for kind in ('svg', 'xlsx'):
            with self.assertRaisesRegex(ValueError, '气泡位置待调整'):
                self.output(kind)
        del items[1]['position']
        self.assertEqual(json.loads(self.output('preview')), preview)

    def test_eighth_pitch_ring_reflows_around_lock_but_rejects_locked_chord(self):
        items = self.ring(32, .125)
        items[0]['position'] = {'x': .9, 'y': .5}
        preview = self.check_exports([20, 12])
        first, second, third = preview['targets'][:3]
        self.assertEqual(first['id'], items[0]['id'])
        self.assertEqual(first['x'], .9 * preview['width'])
        self.assertEqual(first['y'], (first['top'] + first['bottom']) / 2)

        # 将第三孔的引线沿第二孔圆心方向延长，锁死这条穿孔路线。
        height = third['bottom'] - third['top']
        scale = (third['top'] + .95 * height - third['cy']) / (second['cy'] - third['cy'])
        x = third['cx'] + scale * (second['cx'] - third['cx'])
        items[2]['position'] = {'x': x / preview['width'], 'y': .95}
        blocked = json.loads(self.output('preview'))['targets'][2]
        self.assertEqual(blocked['issue'], 'leader')
        self.assertAlmostEqual(blocked['x'], x)
        self.assertAlmostEqual(blocked['y'], third['top'] + .95 * height)
        for kind in ('svg', 'xlsx'):
            with self.assertRaisesRegex(ValueError, '气泡位置待调整'):
                self.output(kind)

    def test_second_segment_lock_tracks_its_own_drawing_after_table_growth(self):
        items = self.ring(32, .125)
        items[0]['position'] = {'x': .75, 'y': .75}
        preview = json.loads(self.output('preview'))
        original = preview['targets'][20]
        self.assertEqual(original['id'], items[20]['id'])
        items[20]['position'] = {
            'x': original['x'] / preview['width'],
            'y': (original['y'] - original['top']) / (original['bottom'] - original['top']),
        }
        items[1]['basis'] = '核对原图尺寸' * 20
        updated = self.check_exports([20, 12])['targets'][20]
        self.assertEqual(updated['id'], original['id'])
        self.assertGreater(updated['top'], original['top'])
        self.assertAlmostEqual(updated['x'], original['x'])
        self.assertAlmostEqual(updated['y'] - updated['top'], original['y'] - original['top'])


if __name__ == '__main__':
    unittest.main()
