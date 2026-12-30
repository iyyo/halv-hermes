"""检验草稿 XLSX 的二进制入口、表格字段、打印设置及失效校验。"""

from copy import deepcopy
from decimal import Decimal
from io import BytesIO
import json
import os
import unittest
from unittest.mock import patch
from xml.etree import ElementTree as ET
from zipfile import ZipFile

from cad_dwg_precision import inspect_files, precision_review
from cad_external_sheet import render
import test_cad_external_sheet as sample


NS = '{http://schemas.openxmlformats.org/spreadsheetml/2006/main}'


def parse(raw):
    with ZipFile(BytesIO(raw)) as package:
        if package.testzip():
            raise ValueError('工作簿损坏')
        book = ET.fromstring(package.read('xl/workbook.xml'))
        sheet = ET.fromstring(package.read('xl/worksheets/sheet1.xml'))
        cells = {}
        for cell in sheet.iter(NS + 'c'):
            key = cell.get('r')
            if cell.get('t') == 'inlineStr':
                cells[key] = cell.findtext(NS + 'is/' + NS + 't')
            else:
                value = cell.findtext(NS + 'v')
                cells[key] = Decimal(value) if value is not None else None
    return book, sheet, cells


class WorkbookTests(unittest.TestCase):
    def setUp(self):
        fixture = sample.SheetTests()
        fixture.setUp()
        self.doc = fixture.doc
        self.data = {**fixture.data, 'format': 'xlsx'}
        self.data['items'][0]['number'] = 999999

    def export(self):
        return render(self.doc, sample.DIGEST, self.data)

    def test_layout_limits_and_print_settings(self):
        self.data['revision'] = '002'
        self.data['items'][0].update(views=['端视图'], lower=0.01, upper=0.02)
        book, sheet, cells = parse(self.export())
        self.assertEqual(cells['K1'], '待复核')
        self.assertEqual([cells[k] for k in ('B2', 'G2', 'J2', 'M2', 'B3')],
                         ['RX-001', '002', 7, 'mm', sample.DIGEST])
        self.assertEqual([cells[col + '4'] for col in 'ABCDEFGHIJKLM'],
                         ['气泡号', 'ID', '名称', '直径', '下偏差', '上偏差', '下限尺寸', '上限尺寸',
                          '核对视图', '依据', '实测', '结论', '签核'])
        for n, item in enumerate(self.data['items'], 5):
            key = str(n)
            self.assertEqual(cells['A' + key], item.get('number', n - 4))
            self.assertEqual(cells['B' + key], item['id'])
            self.assertEqual(cells['C' + key], item['name'])
            self.assertEqual(cells['D' + key], item['nominal'])
            self.assertEqual(cells['I' + key], '\n'.join(item['views']))
            self.assertEqual(cells['J' + key], item['basis'])
            self.assertEqual([cells[col + key] for col in 'KLM'], [None, None, None])
        self.assertEqual([cells[col + '5'] for col in 'EFGH'],
                         list(map(Decimal, ['0.01', '0.02', '90.01', '90.02'])))
        self.assertEqual(sheet.find('.//' + NS + 'pane').get('topLeftCell'), 'A5')
        self.assertEqual(sheet.find(NS + 'pageSetup').get('orientation'), 'landscape')
        self.assertEqual(sheet.find(NS + 'pageSetup').get('fitToWidth'), '1')
        self.assertEqual([node.text for node in book.iter(NS + 'definedName')],
                         ["'检验气泡草稿'!$1:$4", "'检验气泡草稿'!$A$1:$M$7"])

    def test_text_is_literal_and_never_a_formula_or_external_relationship(self):
        self.data.update(number='=1+1', revision='@版本')
        self.data['items'][0].update(name='-1+3', views=['+2', '<视图&>'], basis='=HYPERLINK("https://example.invalid")')
        raw = self.export()
        _, sheet, cells = parse(raw)
        self.assertEqual([cells[k] for k in ('B2', 'G2', 'C5', 'I5', 'J5')],
                         ['=1+1', '@版本', '-1+3', '+2\n<视图&>', self.data['items'][0]['basis']])
        self.assertFalse(list(sheet.iter(NS + 'f')))
        for key in ('B2', 'G2', 'C5', 'I5', 'J5'):
            self.assertEqual(sheet.find(f'.//{NS}c[@r="{key}"]').get('t'), 'inlineStr')
        with ZipFile(BytesIO(raw)) as archive:
            for path in archive.namelist():
                self.assertNotIn('externalLinks', path)
                if path.endswith('.rels'):
                    self.assertNotIn(b'TargetMode="External"', archive.read(path))

    def test_excel_precision_limit_preserves_exact_decimal_text(self):
        self.data['items'][0].update(lower=-1e-18, upper=1e-18)
        _, _, cells = parse(self.export())
        self.assertEqual(cells['G5'], '89.999999999999999999')
        self.assertEqual(cells['H5'], '90.000000000000000001')

    def test_same_source_rechecks_and_default_svg(self):
        self.assertTrue(render(self.doc, sample.DIGEST, {**self.data, 'format': 'svg'}).startswith(b'<svg'))
        with self.assertRaisesRegex(ValueError, '格式'):
            render(self.doc, sample.DIGEST, {**self.data, 'format': 'xls'})
        for change in [{'number': 2}, {'number': 0}, {'id': 'XX'}, {'nominal': 91},
                       {'lower': 1}, {'upper': float('inf')}]:
            data = deepcopy(self.data)
            data['items'][0].update(change)
            with self.subTest(change=change), self.assertRaises(ValueError):
                render(self.doc, sample.DIGEST, data)
        self.data['items'][0]['match']['projections'][0]['edgeHandles'][0] = 'BAD'
        with self.assertRaisesRegex(ValueError, '投影'):
            self.export()

    def test_grouping_keeps_numbers_when_source_instances_are_interleaved(self):
        self.doc.modelspace().add_blockref('组件', (500, 0))
        items = sample.payload(precision_review(self.doc)['viewMatches'])['items']
        self.data['items'] = items[::2] + items[1::2]
        _, _, cells = parse(self.export())
        for n in range(5, 11):
            index = int(cells['A' + str(n)]) - 1
            self.assertEqual(cells['B' + str(n)], self.data['items'][index]['id'])

    @unittest.skipUnless(sample.RX.is_file() and sample.READER, '需要 RX 原图和 LibreDWG')
    def test_rx_binary_stdout_and_replaced_source(self):
        with patch.dict(os.environ, HALV_CAD_DWGREAD=sample.READER):
            report = inspect_files(sample.RX)
        data = sample.payload(report['viewMatches'])
        data['format'] = 'xlsx'
        for item in data['items']:
            item['views'] = ['Rzutowanie_1', 'Rzutowanie_3']
        raw = json.dumps(data, ensure_ascii=False).encode('utf-8')
        result = sample.cli(sample.RX, report['sourceSha256'], raw)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue(result.stdout.startswith(b'PK\x03\x04'))
        _, _, cells = parse(result.stdout)
        self.assertEqual(cells['B3'], report['sourceSha256'])
        expected = {'7E/8B': ('89.88', '90.03'), '7E/90': ('55.88', '56.03')}
        self.assertCountEqual([cells['B5'], cells['B6']], expected.keys())
        for n in ('5', '6'):
            self.assertEqual(cells['I' + n], 'Rzutowanie_1\nRzutowanie_3')
            self.assertEqual((cells['G' + n], cells['H' + n]), tuple(map(Decimal, expected[cells['B' + n]])))
        stale = sample.cli(sample.RX, sample.DIGEST, raw)
        self.assertNotEqual(stale.returncode, 0)
        self.assertEqual(stale.stdout, b'')


if __name__ == '__main__':
    unittest.main()
