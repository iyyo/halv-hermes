"""原件检验表的命令行、编号、文本安全、打印与输入校验。"""

from io import BytesIO
import json
from pathlib import Path
import subprocess
import sys
import unittest
from xml.etree import ElementTree as ET
from zipfile import ZipFile

from cad_source_xlsx import MAX_INPUT, workbook


SCRIPT = Path(__file__).with_name('cad_source_xlsx.py')
DIGEST = 'ab09' * 16
NS = '{http://schemas.openxmlformats.org/spreadsheetml/2006/main}'
PLAN = {'name': ' 孔径 ', 'point': ' 孔 ', 'count': 1, 'unit': 'mm'}


def cli(raw, digest=DIGEST):
    return subprocess.run(
        [sys.executable, '-B', str(SCRIPT), '原件目录/总装 & 法兰.pdf', digest],
        input=raw, capture_output=True, timeout=15,
    )


def parse(raw, index=1):
    with ZipFile(BytesIO(raw)) as archive:
        if archive.testzip():
            raise ValueError('工作簿损坏')
        book = ET.fromstring(archive.read('xl/workbook.xml'))
        sheet = ET.fromstring(archive.read(f'xl/worksheets/sheet{index}.xml'))
    cells = {cell.get('r'): cell for cell in sheet.iter(NS + 'c')}
    return book, sheet, cells


def value(cell):
    if cell.get('t') == 'inlineStr':
        return cell.findtext(NS + 'is/' + NS + 't')
    return cell.findtext(NS + 'v')


class SourceWorkbookTests(unittest.TestCase):
    def setUp(self):
        self.first = {
            'number': '01', 'id': 'P3-01', 'text': 'Ø200', 'original': 'Ø20O',
            'checked': True, 'references': ['02 Ø200', '11 200（手动补标）'],
        }
        self.second = {
            'number': '102', 'id': 'P3-102', 'text': '8-Ø18', 'original': None,
            'checked': False, 'references': [],
        }
        self.request = {
            'name': '总装 & 法兰.pdf', 'sha256': DIGEST, 'page': 3, 'revision': 7,
            'rows': [self.first, self.second],
        }

    def test_cli_emits_only_xlsx_with_one_row_per_primary_mark(self):
        result = cli(json.dumps(self.request, ensure_ascii=False).encode('utf-8'))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stderr, b'')
        self.assertTrue(result.stdout.startswith(b'PK\x03\x04'))
        self.assertEqual(result.stdout[-22:-18], b'PK\x05\x06')
        book, sheet, cells = parse(result.stdout)
        self.assertEqual([tab.get('name') for tab in book.iter(NS + 'sheet')], ['检验气泡草稿'])
        with ZipFile(BytesIO(result.stdout)) as archive:
            self.assertNotIn('xl/worksheets/sheet2.xml', archive.namelist())
        self.assertEqual(sheet.find(NS + 'dimension').get('ref'), 'A1:M6')
        self.assertEqual(len(list(sheet.iter(NS + 'row'))), 6)
        self.assertIn('草稿', value(cells['A1']))
        self.assertEqual(value(cells['K1']), '待工程复核')
        self.assertEqual([value(cells[k]) for k in ('B2', 'G2', 'I2', 'J2', 'B3')],
                         [self.request['name'], '3', '草稿修订', '7', DIGEST])
        self.assertEqual([value(cells[c + '4']) for c in 'ABCDEFGHIJKLM'],
                         ['气泡号', '特性ID', '当前读数', '原文或手动补标', '核对状态', '关联标注',
                          '下限尺寸', '上限尺寸', '量具', '备注', '实测', '结论', '签核'])
        self.assertEqual([value(cells[c + '5']) for c in 'ABCDEF'],
                         ['01', 'P3-01', 'Ø200', 'Ø20O', '已核对读数', '02 Ø200\n11 200（手动补标）'])
        self.assertEqual([value(cells[c + '6']) for c in 'ABCDEF'],
                         ['102', 'P3-102', '8-Ø18', '手动补标', '待核对', None])
        for n in ('5', '6'):
            for column in 'GHIJKLM':
                blank = cells[column + n]
                self.assertEqual(len(blank), 0)
                self.assertIsNotNone(blank.get('s'))

    def test_cli_expands_only_planned_marks_and_repeats_the_source_on_both_sheets(self):
        self.first.update(number='08', id='P3-08', inspection={
            **PLAN, 'count': 3, 'instrument': ' 千分尺 ', 'lowerLimit': '-0.0100',
            'upperLimit': '+0.0200', 'toleranceSource': ' 图注 2 ',
        })
        self.request['rows'].append({
            **self.first, 'number': '04', 'id': 'P3-04', 'references': [],
            'inspection': {**PLAN, 'name': '锥角', 'point': '端面', 'unit': '°'},
        })
        result = cli(json.dumps(self.request).encode())
        self.assertEqual(result.returncode, 0, result.stderr)
        book, main, cells = parse(result.stdout)
        _, detail, points = parse(result.stdout, 2)
        self.assertEqual([tab.get('name') for tab in book.iter(NS + 'sheet')], ['检验气泡草稿', '测点明细'])
        self.assertEqual([(n.get('localSheetId'), n.text) for n in book.iter(NS + 'definedName')], [
            ('0', "'检验气泡草稿'!$1:$4"), ('0', "'检验气泡草稿'!$A$1:$M$7"),
            ('1', "'测点明细'!$1:$4"), ('1', "'测点明细'!$A$1:$M$8"),
        ])
        for sheet, data, last in [(main, cells, 7), (detail, points, 8)]:
            self.assertEqual(sheet.find(NS + 'dimension').get('ref'), f'A1:M{last}')
            self.assertEqual(sheet.find('.//' + NS + 'pane').get('state'), 'frozen')
            self.assertEqual(sheet.find('.//' + NS + 'pane').get('topLeftCell'), 'A5')
            self.assertEqual([value(data[k]) for k in ('K1', 'B2', 'G2', 'J2', 'B3')],
                             ['待工程复核', self.request['name'], '3', '7', DIGEST])
            for n in range(5, last + 1):
                for column in 'KLM':
                    blank = data[column + str(n)]
                    self.assertEqual(len(blank), 0)
                    self.assertEqual(blank.get('s'), cells['K5'].get('s'))
        self.assertEqual([value(cells[c + '5']) for c in 'GHIJ'],
                         ['-0.0100', '+0.0200', '千分尺', '孔径（mm） · 3 个测点'])
        self.assertEqual([value(cells[c + '6']) for c in 'GHIJ'], [None] * 4)
        self.assertEqual([value(points[c + '4']) for c in 'ABCDEFGHIJKLM'],
                         ['气泡号', '特性ID', '测点ID', '测点', '特性名称', '单位', '下限尺寸',
                          '上限尺寸', '量具', '公差依据', '实测', '结论', '签核'])
        for i in range(1, 4):
            self.assertEqual([value(points[c + str(i + 4)]) for c in 'ABCDEFGHIJ'],
                             ['08', 'P3-08', f'P3-08-{i:02d}', f'孔 {i}', '孔径', 'mm',
                              '-0.0100', '+0.0200', '千分尺', '图注 2'])
        self.assertEqual([value(points[c + '8']) for c in 'ABCDEFGHIJ'],
                         ['04', 'P3-04', 'P3-04-01', '端面', '锥角', '°', None, None, None, None])

    def test_sheet_relationships_resolve_to_declared_worksheets_and_shared_styles(self):
        self.first['inspection'] = PLAN
        rel = '{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id'
        with ZipFile(BytesIO(workbook(DIGEST, self.request))) as archive:
            book = ET.fromstring(archive.read('xl/workbook.xml'))
            links = ET.fromstring(archive.read('xl/_rels/workbook.xml.rels'))
            types = ET.fromstring(archive.read('[Content_Types].xml'))
            targets = {link.get('Id'): link.get('Target') for link in links}
            self.assertEqual(len(targets), len(links))
            self.assertIn('styles.xml', targets.values())
            declared = {node.get('PartName'): node.get('ContentType') for node in types}
            for i, tab in enumerate(book.iter(NS + 'sheet'), 1):
                path = 'xl/' + targets[tab.get(rel)]
                self.assertEqual(path, f'xl/worksheets/sheet{i}.xml')
                self.assertIn(path, archive.namelist())
                self.assertTrue(declared['/' + path].endswith('.worksheet+xml'))

    def test_limits_and_formula_prefixes_remain_literal_on_both_sheets(self):
        lower, upper = '+999999999999.123456789010', '999999999999.123456789011'
        for limits in [{'lowerLimit': lower}, {'upperLimit': upper},
                       {'lowerLimit': lower, 'upperLimit': upper}, {'lowerLimit': '-0', 'upperLimit': '0.0'}]:
            self.first['inspection'] = {
                **PLAN, **limits, 'unit': 'μm', 'name': '=1+2', 'point': '@孔',
                'instrument': '+量具', 'toleranceSource': '-依据',
            }
            raw = workbook(DIGEST, self.request)
            for index in (1, 2):
                _, sheet, cells = parse(raw, index)
                self.assertFalse(list(sheet.iter(NS + 'f')))
                self.assertFalse(list(sheet.iter(NS + 'hyperlink')))
                self.assertEqual([value(cells[c + '5']) for c in 'GHI'],
                                 [limits.get('lowerLimit'), limits.get('upperLimit'), '+量具'])
                for c in 'GHIJ':
                    if value(cells[c + '5']) is not None:
                        self.assertEqual(cells[c + '5'].get('t'), 'inlineStr')
                if index == 2:
                    self.assertEqual([value(cells[k]) for k in ('D5', 'E5', 'F5', 'J5')],
                                     ['@孔', '=1+2', 'μm', '-依据'])

    def test_point_limit_includes_last_printed_point_and_rejects_one_more(self):
        rows = [{**self.first, 'number': f'{n:02}', 'id': f'P3-{n:02}', 'references': [],
                 'inspection': {**PLAN, 'count': 200}} for n in range(1, 11)]
        self.request['rows'] = rows
        book, _, cells = parse(workbook(DIGEST, self.request), 2)
        self.assertIn("'测点明细'!$A$1:$M$2004", [n.text for n in book.iter(NS + 'definedName')])
        self.assertEqual(len({value(cells[f'C{n}']) for n in range(5, 2005)}), 2000)
        self.assertEqual([value(cells[k]) for k in ('C2004', 'D2004')], ['P3-10-200', '孔 200'])
        rows.append({**self.second, 'checked': True, 'inspection': PLAN})
        with self.assertRaisesRegex(ValueError, '2000'):
            workbook(DIGEST, self.request)

    def test_rejects_unchecked_or_invalid_inspections(self):
        self.second['inspection'] = PLAN
        with self.assertRaisesRegex(ValueError, '核对'):
            workbook(DIGEST, self.request)
        self.request['rows'] = [self.first]
        invalid = [None, [], {}, {**PLAN, 'extra': 'x'}, {**PLAN, 'toleranceSource': '图纸'}]
        invalid.extend({k: v for k, v in PLAN.items() if k != missing} for missing in PLAN)
        invalid.extend({**PLAN, 'count': n} for n in [True, 1.0, '1', 0, -1, 201])
        invalid.extend({**PLAN, 'unit': unit} for unit in ['µm', 'mm ', 'cm', [], None])
        for field in ('name', 'point', 'instrument', 'toleranceSource'):
            limit = 160 if field == 'toleranceSource' else 64
            for bad in [None, 3, '  ', '测' * (limit + 1), '\tA', 'A\n', 'A\x7f', 'A\x85', '\ud800']:
                invalid.append({**PLAN, 'lowerLimit': '0', 'toleranceSource': '图纸', field: bad})
        for field in ('lowerLimit', 'upperLimit'):
            invalid.append({**PLAN, field: '0'})
            for bad in [None, 0, '', ' 1', '1\n', '1.', '.5', '1e0', '１', 'NaN', '9' * 13, '0.' + '9' * 13]:
                invalid.append({**PLAN, field: bad, 'toleranceSource': '图纸'})
        invalid.append({**PLAN, 'lowerLimit': '999999999999.000000000002',
                        'upperLimit': '999999999999.000000000001', 'toleranceSource': '图纸'})
        for plan in invalid:
            self.first['inspection'] = plan
            with self.subTest(plan=plan), self.assertRaises(ValueError):
                workbook(DIGEST, self.request)

    def test_cli_rejects_duplicate_json_keys_before_writing_workbook(self):
        self.first['inspection'] = PLAN
        raw = json.dumps(self.request).encode()
        for key in (b'"count"', b'"checked"', b'"revision"'):
            result = cli(raw.replace(key, key + b': 0, ' + key))
            self.assertNotEqual(result.returncode, 0)
            self.assertEqual(result.stdout, b'')

    def test_external_text_remains_literal_without_formulas_or_links(self):
        self.request['name'] = '=总装 & 阀体.pdf'
        self.first.update(id='@ID', text='=HYPERLINK("https://example.invalid")',
                          original='-1+3', references=['+2', '<&>', '  0123  '])
        self.second.update(text='001.20', original='_x0041_')
        raw = workbook(DIGEST, self.request)
        _, sheet, cells = parse(raw)
        self.assertFalse(list(sheet.iter(NS + 'f')))
        self.assertFalse(list(sheet.iter(NS + 'hyperlink')))
        expected = {
            'B2': self.request['name'], 'A5': '01', 'B5': '@ID', 'C5': self.first['text'],
            'D5': '-1+3', 'F5': '+2\n<&>\n  0123  ', 'C6': '001.20', 'D6': '_x005F_x0041_',
        }
        for key, text in expected.items():
            self.assertEqual(cells[key].get('t'), 'inlineStr')
            self.assertEqual(value(cells[key]), text)
        with ZipFile(BytesIO(raw)) as archive:
            for path in archive.namelist():
                self.assertNotIn('externalLinks', path)
                if path.endswith('.rels'):
                    self.assertNotIn(b'TargetMode="External"', archive.read(path))

    def test_keeps_order_and_identical_readings_until_manually_grouped(self):
        self.second.update(text='Ø200', original='Ø200')
        self.request['rows'].reverse()
        _, _, cells = parse(workbook(DIGEST, self.request))
        self.assertEqual([value(cells[key]) for key in ('A5', 'B5', 'C5', 'D5', 'A6', 'B6', 'C6')],
                         ['102', 'P3-102', 'Ø200', 'Ø200', '01', 'P3-01', 'Ø200'])

    def test_print_layout_wraps_references_and_repeats_headers(self):
        self.first['references'].append('103 Ø200')
        book, sheet, _ = parse(workbook(DIGEST, self.request))
        self.assertEqual(sheet.find('.//' + NS + 'pane').get('topLeftCell'), 'A5')
        self.assertEqual(sheet.find('.//' + NS + 'pageSetUpPr').get('fitToPage'), '1')
        setup = sheet.find(NS + 'pageSetup')
        self.assertEqual((setup.get('orientation'), setup.get('paperSize')), ('landscape', '8'))
        self.assertEqual((setup.get('fitToWidth'), setup.get('fitToHeight')), ('1', '0'))
        self.assertEqual([node.text for node in book.iter(NS + 'definedName')],
                         ["'检验气泡草稿'!$1:$4", "'检验气泡草稿'!$A$1:$M$6"])
        heights = [float(row.get('ht')) for row in sheet.iter(NS + 'row')]
        self.assertGreater(heights[4], heights[5])

    def test_many_references_wrap_within_one_primary_row(self):
        references = [f'{n:02} Ø200' for n in range(2, 32)]
        self.first['references'] = references
        _, sheet, cells = parse(workbook(DIGEST, self.request))
        self.assertEqual(value(cells['F5']).split('、'), references)
        self.assertEqual(value(cells['A6']), '102')
        row = sheet.find(f'.//{NS}row[@r="5"]')
        self.assertLess(float(row.get('ht')), 405)

    def test_print_area_includes_last_of_200_marks(self):
        self.request['rows'] = [
            {**self.second, 'number': f'{n:02}', 'id': f'P3-{n:02}'} for n in range(1, 201)
        ]
        book, sheet, cells = parse(workbook(DIGEST, self.request))
        self.assertEqual(sheet.find(NS + 'dimension').get('ref'), 'A1:M204')
        self.assertIn("'检验气泡草稿'!$A$1:$M$204", [n.text for n in book.iter(NS + 'definedName')])
        self.assertEqual(value(cells['B204']), 'P3-200')
        self.request['rows'][0]['references'] = ['201 8-Ø18']
        with self.assertRaises(ValueError):
            workbook(DIGEST, self.request)

    def test_rejects_duplicate_serial_or_id_independently(self):
        for update in [{'number': '01'}, {'number': '1'}, {'id': 'P3-01'}]:
            rows = [self.first, {**self.second, **update}]
            with self.subTest(update=update), self.assertRaisesRegex(ValueError, '重复'):
                workbook(DIGEST, {**self.request, 'rows': rows})

    def test_rejects_invalid_metadata_and_row_fields(self):
        for key in ('revision', 'page'):
            for invalid in (0, -1, True, '1', 1.5):
                with self.subTest(key=key, invalid=invalid), self.assertRaises(ValueError):
                    workbook(DIGEST, {**self.request, key: invalid})
        for update in [{'name': ' '}, {'name': 'x\0'}, {'rows': []}, {'rows': [None]}, {'rows': {}}]:
            with self.subTest(update=update), self.assertRaises(ValueError):
                workbook(DIGEST, {**self.request, **update})
        for key in self.first:
            row = self.first.copy()
            del row[key]
            with self.subTest(missing=key), self.assertRaises(ValueError):
                workbook(DIGEST, {**self.request, 'rows': [row]})
        for key, invalid in {
            'number': [1, '00', '-1', '+2', '1.1', '１', '01 '], 'id': [1, ' '],
            'text': [12, '\x01', ''], 'original': [0, '', '\ud800'],
            'checked': [1, 'false', None], 'references': [None, '02', [3], [' ']],
        }.items():
            for bad in invalid:
                with self.subTest(key=key, bad=bad), self.assertRaises(ValueError):
                    workbook(DIGEST, {**self.request, 'rows': [{**self.first, key: bad}]})

    def test_rejects_overflow_instead_of_truncating_references(self):
        self.first['references'] = [f'{n} ' + '长' * 190 for n in range(200, 380)]
        with self.assertRaisesRegex(ValueError, '容量'):
            workbook(DIGEST, self.request)

    def test_cli_errors_leave_stdout_empty(self):
        for supplied, reported in [('a' * 64, DIGEST), (DIGEST.upper(), DIGEST.upper()),
                                   ('a' * 63, 'a' * 63), ('z' * 64, 'z' * 64)]:
            with self.subTest(supplied=supplied, reported=reported):
                payload = {**self.request, 'sha256': reported}
                result = cli(json.dumps(payload).encode(), supplied)
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(result.stdout, b'')
        for raw in (b'{', b'[]', b' ' * (MAX_INPUT + 1)):
            with self.subTest(length=len(raw)):
                result = cli(raw)
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(result.stdout, b'')


if __name__ == '__main__':
    unittest.main()
