"""验证原图测点编号、孔位回读、混合计划、打印与非法输入。"""

from io import BytesIO
import json
from math import nextafter
import unittest
from xml.etree import ElementTree as ET
from zipfile import ZipFile

from cad_source_xlsx import workbook
from test_cad_source_xlsx import DIGEST, NS, cli, parse, value


def mark(number, count, **fields):
    return {
        'number': number, 'id': f'P2-{number}', 'text': f'{count} x Ø18',
        'original': f'{count} x Ø18', 'checked': True, 'references': [],
        'inspection': {'name': '孔径', 'point': '孔', 'unit': 'mm', 'count': count, **fields},
    }


def request(*rows):
    return {'name': '法兰.pdf', 'sha256': DIGEST, 'page': 2, 'revision': 3, 'rows': list(rows)}


class SourceLocationTests(unittest.TestCase):
    def test_print_area_and_headers_extend_only_the_detail_sheet(self):
        raw = workbook(DIGEST, request(mark('04', 1, locations=[{'x': 0, 'y': 0}])))
        book, detail, cells = parse(raw, 2)
        _, main, primary = parse(raw)
        self.assertEqual([s.get('name') for s in book.iter(NS + 'sheet')], ['检验气泡草稿', '测点明细'])
        self.assertEqual(main.find(NS + 'dimension').get('ref'), 'A1:M5')
        self.assertNotIn('N4', primary)
        self.assertEqual(detail.find(NS + 'dimension').get('ref'), 'A1:O5')
        self.assertEqual([(n.get('localSheetId'), n.text) for n in book.iter(NS + 'definedName')], [
            ('0', "'检验气泡草稿'!$1:$4"), ('0', "'检验气泡草稿'!$A$1:$M$5"),
            ('1', "'测点明细'!$1:$4"), ('1', "'测点明细'!$A$1:$O$5"),
        ])
        self.assertEqual([value(cells[c + '4']) for c in 'ABCDEFGHIJKLM'], [
            '气泡号', '特性ID', '测点ID', '测点', '特性名称', '单位', '下限尺寸',
            '上限尺寸', '量具', '公差依据', '实测', '结论', '签核',
        ])
        self.assertEqual([value(cells[c + '5']) for c in 'CDKLMNO'],
                         ['P2-04-01', '孔', None, None, None, '0', '0'])
        for column, axis, direction in [('N', '原图X', '从左向右'), ('O', '原图Y', '从上向下')]:
            header = cells[column + '4']
            for part in (axis, '未旋转', direction, '0～1', '归一化', '无单位'):
                self.assertIn(part, value(header))
            self.assertEqual(header.get('s'), cells['M4'].get('s'))
        self.assertEqual([m.get('ref') for m in detail.iter(NS + 'mergeCell')],
                         ['A1:J1', 'K1:O1', 'B2:E2', 'G2:H2', 'J2:O2', 'B3:O3'])
        self.assertEqual(detail.find('.//' + NS + 'pane').get('topLeftCell'), 'A5')
        setup = detail.find(NS + 'pageSetup')
        self.assertEqual((setup.get('orientation'), setup.get('paperSize'), setup.get('fitToWidth')),
                         ('landscape', '8', '1'))
        columns = list(detail.iter(NS + 'col'))
        self.assertEqual(len(columns), 15)
        self.assertTrue(all(float(col.get('width')) >= 20 for col in columns[-2:]))
        self.assertGreaterEqual(float(detail.find(f'.//{NS}row[@r="4"]').get('ht')), 54)
        with ZipFile(BytesIO(raw)) as archive:
            styles = ET.fromstring(archive.read('xl/styles.xml')).find(NS + 'cellXfs')
        heading = styles[int(cells['O4'].get('s'))]
        self.assertEqual(heading.find(NS + 'alignment').get('wrapText'), '1')

    def test_cli_preserves_input_order_and_precision_across_mixed_plans(self):
        x, y = 0.2316627078384798, 0.3952605042016807
        locations = [{'x': 1, 'y': 0}, {'x': x, 'y': y},
                     {'x': nextafter(x, 1), 'y': y}, {'x': 0, 'y': 1}]
        other = [{'x': 1e-25, 'y': 0.875}]
        unplanned = mark('09', 1)
        del unplanned['inspection']
        data = request(mark('08', 2), unplanned, mark('04', 4, locations=locations),
                       mark('10', 1), mark('03', 1, locations=other))
        result = cli(json.dumps(data).encode())
        self.assertEqual(result.returncode, 0, result.stderr)
        _, detail, cells = parse(result.stdout, 2)
        self.assertEqual(detail.find(NS + 'dimension').get('ref'), 'A1:O12')
        self.assertFalse(list(detail.iter(NS + 'f')))
        self.assertEqual([value(cells[f'C{n}']) for n in range(5, 13)], [
            'P2-08-01', 'P2-08-02', 'P2-04-01', 'P2-04-02', 'P2-04-03', 'P2-04-04', 'P2-10-01', 'P2-03-01',
        ])
        for n in range(5, 13):
            self.assertEqual([value(cells[f'{c}{n}']) for c in 'KLM'], [None] * 3)
        for n in (5, 6, 11):
            self.assertEqual([value(cells[f'{c}{n}']) for c in 'NO'], [None, None])
        for n, point in zip((7, 8, 9, 10, 12), locations + other, strict=True):
            self.assertEqual([float(value(cells[f'{c}{n}'])) for c in 'NO'], [point['x'], point['y']])

    def test_unlocated_plan_retains_the_original_thirteen_columns(self):
        raw = workbook(DIGEST, request(mark('04', 2)))
        book, detail, cells = parse(raw, 2)
        self.assertEqual(detail.find(NS + 'dimension').get('ref'), 'A1:M6')
        self.assertIn("'测点明细'!$A$1:$M$6", [n.text for n in book.iter(NS + 'definedName')])
        self.assertEqual(len(list(detail.iter(NS + 'col'))), 13)
        self.assertFalse(any(ref.startswith(('N', 'O')) for ref in cells))
        located = workbook(DIGEST, request(mark('04', 2, locations=[{'x': 0, 'y': 0}, {'x': 1, 'y': 1}])))
        with ZipFile(BytesIO(raw)) as old, ZipFile(BytesIO(located)) as new:
            self.assertEqual(old.read('xl/worksheets/sheet1.xml'), new.read('xl/worksheets/sheet1.xml'))

    def test_last_point_at_page_limit_keeps_its_three_digit_id_and_location(self):
        rows = [mark(f'{n:02d}', 200) for n in range(1, 11)]
        rows[-1]['inspection']['locations'] = [{'x': i / 200, 'y': 0.25} for i in range(1, 201)]
        book, _, cells = parse(workbook(DIGEST, request(*rows)), 2)
        self.assertIn("'测点明细'!$A$1:$O$2004", [n.text for n in book.iter(NS + 'definedName')])
        self.assertEqual([value(cells[c + '2004']) for c in 'CD'], ['P2-10-200', '孔 200'])
        self.assertEqual([float(value(cells[c + '2004'])) for c in 'NO'], [1, 0.25])

    def test_rejects_non_arrays_wrong_counts_invalid_keys_and_duplicate_pairs(self):
        first = {'x': 0, 'y': 1}
        invalid = [None, {}, '[]', [], [first], [first, first, first], (first, first),
                   [first, first], [first, {'y': 1.0, 'x': -0.0}]]
        for bad in (None, [], 1, 'xy', {}, {'x': 0.2}, {'y': 0.5}, {'X': 1, 'y': 0},
                    {'x': 1, 'y': 0, 'index': 1}, {'x': 1, 'y': 0, '__proto__': {}}):
            invalid.append([first, bad])
        for locations in invalid:
            with self.subTest(locations=locations), self.assertRaisesRegex(ValueError, '孔位'):
                workbook(DIGEST, request(mark('04', 2, locations=locations)))

    def test_rejects_invalid_coordinates_on_each_axis(self):
        for axis in ('x', 'y'):
            for bad in (True, False, None, [], {}, '0.5', '=1+1', '<f>1</f>', -1e-20, 1.0000000000000002,
                        10**500, float('nan'), float('inf'), -float('inf')):
                point = {'x': 0.1, 'y': 0.8, axis: bad}
                with self.subTest(axis=axis, bad=bad), self.assertRaisesRegex(ValueError, '孔位'):
                    workbook(DIGEST, request(mark('04', 1, locations=[point])))

    def test_cli_writes_nothing_for_invalid_or_duplicate_json_coordinates(self):
        data = request(mark('08', 2), mark('04', 1, locations=[{'x': 0.5, 'y': 0.3}]))
        raw = json.dumps(data).encode()
        for bad in (b'"x": 1, "x": 0.5', b'"x": 1e999', b'"x": NaN', b'"x": "=1+1"'):
            with self.subTest(bad=bad):
                result = cli(raw.replace(b'"x": 0.5', bad))
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(result.stdout, b'')
                self.assertNotIn(b'Traceback', result.stderr)


if __name__ == '__main__':
    unittest.main()
