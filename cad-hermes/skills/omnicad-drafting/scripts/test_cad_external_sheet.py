"""原图检验草稿的真实入口、图元定位及失效证据回归。"""

from copy import deepcopy
from hashlib import sha256
import json
from math import dist
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from xml.etree import ElementTree as ET

import ezdxf

from cad_dwg_precision import inspect_files, precision_review
from cad_external_sheet import MAX_INPUT, render, sheet
from test_cad_section import tool


SCRIPT = Path(__file__).with_name('cad_external_sheet.py')
RX = SCRIPT.resolve().parents[4] / '.codex' / 'valve-references-20261227' / 'UC_001_07_04.dwg'
READER = tool('dwgread')
DIGEST = 'a' * 64
SVG = '{http://www.w3.org/2000/svg}'


def payload(matches):
    items = []
    for match in matches:
        items.append({
            'id': '/'.join([*match['insertPath'], match['circleHandle']]),
            'name': '法兰检验直径', 'basis': '原图及核对记录', 'match': match,
            'nominal': float(format(match['diameter'], '.14g')), 'lower': -0.12, 'upper': 0.03,
            'views': [match['viewName'], *(view['viewName'] for view in match['projections'])],
        })
    return {'number': 'RX-001', 'revision': 'B', 'reviewRevision': 7, 'items': items}


def cli(dwg, digest, raw):
    return subprocess.run([sys.executable, '-B', str(SCRIPT), str(dwg), digest],
                          input=raw, capture_output=True, timeout=60,
                          env={**os.environ, 'HALV_CAD_DWGREAD': READER or '', 'PYTHONUTF8': '1'})


def center(circle):
    return tuple(float(circle.attrib[key]) for key in ('cx', 'cy'))


class SheetTests(unittest.TestCase):
    def setUp(self):
        self.doc = ezdxf.new(units=4)
        self.face = self.doc.blocks.new('端视图')
        self.side = self.doc.blocks.new('侧视图')
        self.face.add_circle((0, 0), 45)
        self.face.add_circle((0, 0), 28)
        self.hole = self.face.add_circle((35, 0), 4)
        self.face.add_line((-8, -8), (8, 8))
        for x in (-45, 45, 31, 39):
            self.side.add_line((x, 0), (x, 12))
        for x in (-28, 28):
            self.side.add_line((x, 12), (x, 18))
        self.parent = self.doc.blocks.new('组件')
        self.ref = self.parent.add_blockref('端视图', (0, 0))
        self.parent.add_blockref('侧视图', (0, -100))
        self.model = self.doc.modelspace()
        self.first = self.model.add_blockref('组件', (0, 0))
        self.data = payload(precision_review(self.doc)['viewMatches'])
        self.assertEqual(len(self.data['items']), 3)

    def check_leaders(self, section, expected):
        circles = {e.attrib['data-handle']: e for e in section.findall('.//'+SVG+'circle[@data-handle]')}
        balloons = []
        for group in section.findall(SVG+'g[@data-source]'):
            circle = circles[group.attrib['data-source']]
            leader = group.find(SVG+'line')
            start = tuple(float(leader.attrib[key]) for key in ('x1', 'y1'))
            self.assertAlmostEqual(dist(center(circle), start), float(circle.attrib['r']))
            bubble = group.findall(SVG+'circle')[-1]
            location = center(bubble)
            radius = float(bubble.attrib['r'])
            for previous, other_radius in balloons:
                self.assertGreater(dist(location, previous), radius + other_radius)
            for target in circles.values():
                self.assertGreater(dist(center(target), location), float(target.attrib['r']) + radius)
            balloons.append((location, radius))
        self.assertEqual(len(balloons), expected)

    def test_groups_repeated_nested_instances_and_keeps_input_numbers(self):
        second = self.model.add_blockref('组件', (500, 0))
        data = payload(precision_review(self.doc)['viewMatches'])
        self.assertEqual(len(data['items']), 6)
        data['items'] = data['items'][::2] + data['items'][1::2]
        root = ET.fromstring(render(self.doc, DIGEST, data))
        sections = root.findall(SVG+'g[@data-insert]')
        self.assertEqual(len(sections), 2)
        for ref, section in zip((self.first, second), sections):
            path = ref.dxf.handle + '/' + self.ref.dxf.handle
            self.assertEqual(section.attrib['data-insert'], path)
            self.assertEqual(len(section.findall(SVG+'g/'+SVG+'line')), 4)
            self.check_leaders(section, 3)
            for group in section.findall(SVG+'g[@data-source]'):
                index = int(group.find(SVG+'text').text)
                self.assertEqual(data['items'][index - 1]['id'], path + '/' + group.attrib['data-source'])

    def test_explicit_and_fallback_numbers_agree_in_bubbles_and_table(self):
        self.data['items'][0]['number'] = 999999
        self.data['items'][2]['number'] = 1
        root = ET.fromstring(render(self.doc, DIGEST, self.data))
        section = root.find(SVG+'g[@data-insert]')
        bubbles = section.findall(SVG+'g[@data-source]/'+SVG+'text')
        self.assertEqual([t.text for t in bubbles], ['999999', '2', '1'])
        numbers = section.findall(SVG+'text[@x="46"]')
        self.assertEqual([t.text for t in numbers], ['气泡', '999999', '2', '1'])
        radius = float(section.find(SVG+'g[@data-source]').findall(SVG+'circle')[-1].get('r'))
        self.assertGreater(radius, 20)
        self.assertLess(float(bubbles[0].get('font-size')) * 6 * 0.65, 2 * radius)

    def test_rejects_invalid_and_colliding_numbers_across_blocks(self):
        for number in [0, -1, 1000000, True, None, '7', 1.5, 2]:
            self.data['items'][0]['number'] = number
            with self.subTest(number=number), self.assertRaisesRegex(ValueError, '气泡编号'):
                render(self.doc, DIGEST, self.data)
        self.model.add_blockref('组件', (500, 0))
        data = payload(precision_review(self.doc)['viewMatches'])
        data['items'][0]['number'] = data['items'][-1]['number'] = 77
        with self.assertRaisesRegex(ValueError, '编号重复'):
            render(self.doc, DIGEST, data)

    def test_prints_only_approved_view_names(self):
        for item in self.data['items']:
            item['views'] = ['已核准<立面>']
        text = ''.join(ET.fromstring(render(self.doc, DIGEST, self.data)).itertext())
        self.assertEqual(text.count('已核准<立面>'), 3)
        self.assertNotIn('侧视图', text)
        self.assertNotIn('端视图', text)

    def test_dense_balloons_and_long_cells_do_not_cover_following_rows(self):
        for x in range(-23, 24, 3):
            self.face.add_circle((x, 0), 0.5)
            for edge in (x - 0.5, x + 0.5):
                self.side.add_line((edge, 0), (edge, 12))
        data = payload(precision_review(self.doc)['viewMatches'])
        self.assertEqual(len(data['items']), 19)
        for i, item in enumerate(data['items']):
            item['number'] = 900000 + i
        data['items'][0].update(name='孔' * 64, basis='核' * 120)
        root = ET.fromstring(render(self.doc, DIGEST, data))
        section = root.find(SVG+'g[@data-insert]')
        self.check_leaders(section, 19)
        texts = section.findall(SVG+'text')
        self.assertEqual(sum(t.text.count('核') for t in texts if t.text.startswith('核核')), 120)
        end = max(float(t.attrib['y']) for t in texts if t.text.startswith('核核'))
        next_row = next(t for t in texts if t.text == '900001')
        self.assertLess(end, float(next_row.attrib['y']))
        self.assertLess(max(float(t.attrib['y']) for t in texts), float(root.attrib['viewBox'].split()[-1]))

    def test_xml_text_is_inert_and_relative_limits_are_decimal(self):
        self.data['items'] = self.data['items'][-1:]
        self.data.update(number='RX<&>"', revision='B&1')
        self.data['items'][0].update(name='<script>孔</script>', basis='依据&<x>', views=['<image/>'],
                                     lower=0.05, upper=0.11)
        raw = render(self.doc, DIGEST, self.data)
        root = ET.fromstring(raw)
        self.assertEqual(root.tag, SVG+'svg')
        self.assertTrue(root.attrib['width'].endswith('mm'))
        self.assertTrue(root.attrib['height'].endswith('mm'))
        for node in root.iter():
            self.assertIn(node.tag, {SVG+t for t in ('svg', 'g', 'line', 'rect', 'circle', 'text')})
            self.assertNotIn('href', node.attrib)
        text = ''.join(root.itertext())
        for label in ['RX<&>"', 'B&1', '<script>孔</script>', '依据&<x>', '<image/>', '8.05', '8.11', '+0.05']:
            self.assertIn(label, text)
        self.assertNotIn(b'<script>', raw)

    def test_inner_ring_leader_avoids_an_unselected_hole(self):
        obstacle = self.face.add_circle((-35, 0), 5)
        self.data['items'] = self.data['items'][1:2]
        root = ET.fromstring(render(self.doc, DIGEST, self.data))
        hole = root.find(f'.//{SVG}circle[@data-handle="{obstacle.dxf.handle}"]')
        x, y = center(hole)
        leader = root.find(f'.//{SVG}g[@data-source]/{SVG}line')
        a, b, c, d = (float(leader.attrib[key]) for key in ('x1', 'y1', 'x2', 'y2'))
        gap = abs((x - a) * (d - b) - (y - b) * (c - a)) / dist((a, b), (c, d))
        self.assertGreater(gap, float(hole.attrib['r']))

    def test_precise_limit_stays_on_one_line(self):
        self.data['items'][0].update(lower=-0.000000000000000001, upper=0.000000000000000001)
        root = ET.fromstring(render(self.doc, DIGEST, self.data))
        values = [node.text for node in root.iter(SVG+'text') if node.get('textLength')]
        self.assertIn('89.999999999999999999', values)
        self.assertIn('90.000000000000000001', values)

    def test_invalid_items_and_limits(self):
        for change in [{'id': '98/96'}, {'name': '\x00'}, {'nominal': 89}, {'upper': float('nan')},
                       {'lower': -90}, {'lower': 0.03}, {'upper': -1}, {'nominal': True},
                       {'basis': ' '}, {'views': []}, {'views': [r'\U+0000']}, {'match': None}]:
            data = deepcopy(self.data)
            data['items'][0].update(change)
            with self.subTest(change=change), self.assertRaises(ValueError):
                render(self.doc, DIGEST, data)
        for change in [{'items': []}, {'items': self.data['items'] * 2}, {'items': [None] * 201},
                       {'number': ''}, {'revision': None}, {'reviewRevision': 0}, {'reviewRevision': True}]:
            with self.subTest(field=next(iter(change))), self.assertRaises(ValueError):
                render(self.doc, DIGEST, {**self.data, **change})

    def test_stale_match_requires_all_projection_evidence(self):
        for change in [{'edgeHandles': ['A', 'B']}, {'axis': 'y'}, {'insertPath': ['AA']}, {'edgeSegments': [1, 2]}]:
            data = deepcopy(self.data)
            data['items'][0]['match']['projections'][0].update(change)
            with self.subTest(change=change), self.assertRaisesRegex(ValueError, '投影'):
                render(self.doc, DIGEST, data)
        self.hole.dxf.radius = 5
        with self.assertRaisesRegex(ValueError, '投影'):
            render(self.doc, DIGEST, self.data)

    def test_staging_validates_before_read_and_cleans_up_after_failure(self):
        with TemporaryDirectory() as temp, patch('cad_external_sheet.read_dwg') as reader:
            dwg = Path(temp) / 'source.dwg'
            dwg.write_bytes(b'updated')
            with self.assertRaisesRegex(ValueError, '换版'):
                sheet(dwg, DIGEST, self.data)
            reader.assert_not_called()
            reader.return_value = self.doc
            with patch.dict(os.environ, HALV_CAD_DWGREAD='reader'), patch('cad_external_views.MAX_VIEWS', 1):
                with self.assertRaisesRegex(ValueError, '不完整'):
                    sheet(dwg, sha256(b'updated').hexdigest(), self.data)
            self.assertFalse(reader.call_args.args[1].exists())
            self.assertEqual(dwg.read_bytes(), b'updated')

    def test_cli_rejects_oversize_input_without_partial_svg(self):
        result = cli('missing.dwg', DIGEST, b' ' * (MAX_INPUT + 1))
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(result.stdout, b'')
        self.assertIn('输入超限', result.stderr.decode('utf-8'))

    @unittest.skipUnless(RX.is_file() and READER, '需要 RX 原图和 LibreDWG')
    def test_rx_cli_reloads_all_nine_circles_and_marks_only_reviewed_features(self):
        with patch.dict(os.environ, HALV_CAD_DWGREAD=READER):
            report = inspect_files(RX)
        data = payload(report['viewMatches'])
        for item in data['items']:
            item['views'] = ['Rzutowanie_1', 'Rzutowanie_3']
        data['items'][0]['number'] = 654321
        raw = json.dumps(data, ensure_ascii=False).encode('utf-8')
        result = cli(RX, report['sourceSha256'], raw)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue(result.stdout.startswith(b'<svg'))
        self.assertTrue(result.stdout.endswith(b'</svg>'))
        root = ET.fromstring(result.stdout)
        self.assertLessEqual(float(root.attrib['height'][:-2]), 297)
        self.assertLessEqual(float(root.attrib['width'][:-2]), 420)
        section = root.find(SVG+'g[@data-insert="7E"]')
        self.assertEqual(len(section.findall('.//'+SVG+'circle[@data-handle]')), 9)
        self.check_leaders(section, 2)
        text = ''.join(root.itertext())
        self.assertNotIn('Rzutowanie_2', text)
        self.assertEqual([t.text for t in root.iter(SVG+'text')].count('654321'), 2)
        for value in ['图号', 'RX-001', '版次', '审阅修订 7', '待复核', report['sourceSha256'], '7E/8B',
                      '7E/90', '89.88', '90.03', '55.88', '56.03', '法兰检验直径', 'Rzutowanie_3']:
            self.assertIn(value, text)


if __name__ == '__main__':
    unittest.main()
