"""从生成的 XLSX 回读合并来源、原图坐标和检验表的对应关系。"""

import json
import unittest

from cad_source_xlsx import workbook
from test_cad_source_xlsx import DIGEST, NS, cli, parse, value
from test_cad_source_xlsx_locations import request


def merged():
    primary = {'number': '07', 'original': 'Ø2O0', 'text': 'Ø200', 'checked': True}
    return {
        **primary, 'id': 'P2-07', 'references': ['104 ∅200.0（=A1<&>）', '03 200（手动补标）'],
        'sources': [
            {**primary, 'x': .2316627078384798, 'y': .42},
            {'number': '104', 'original': '=A1<&>', 'text': '∅200.0', 'checked': False, 'x': .8, 'y': .3},
            {'number': '03', 'original': None, 'text': '200', 'checked': True, 'x': 0, 'y': 1},
        ],
    }


def values(cells, columns, row):
    return [value(cells[f'{column}{row}']) for column in columns]


class SourceAnnotationTests(unittest.TestCase):
    def test_cli_writes_only_merged_groups_and_preserves_every_original_and_number(self):
        separate = {'number': '12', 'id': 'P2-12', 'text': 'Ø200', 'original': 'Ø200',
                    'checked': False, 'references': []}
        data = request(merged(), separate)
        result = cli(json.dumps(data, ensure_ascii=False).encode())
        self.assertEqual(result.returncode, 0, result.stderr)
        book, sheet, cells = parse(result.stdout, 2)
        self.assertEqual([tab.get('name') for tab in book.iter(NS + 'sheet')], ['检验气泡草稿', '标注来源'])
        self.assertEqual(sheet.find(NS + 'dimension').get('ref'), 'A1:M7')
        self.assertEqual(sheet.find('.//' + NS + 'pane').get('topLeftCell'), 'A5')
        self.assertEqual([n.text for n in book.iter(NS + 'definedName') if n.get('localSheetId') == '1'],
                         ["'标注来源'!$1:$4", "'标注来源'!$A$1:$M$7"])
        self.assertEqual(values(cells, 'BGJ', 2), ['法兰.pdf', '2', '3'])
        self.assertEqual(value(cells['B3']), DIGEST)
        self.assertEqual(values(cells, 'ABCDEFG', 4),
                         ['主气泡号', '特性ID', '标注角色', '标注号', '原始文字', '当前读数', '核对状态'])
        self.assertIn('原图X（未旋转）', value(cells['H4']))
        self.assertIn('原图Y（未旋转）', value(cells['I4']))
        self.assertEqual(values(cells, 'CDEFGHI', 5),
                         ['主标注', '07', 'Ø2O0', 'Ø200', '已核对读数', '0.2316627078384798', '0.42'])
        self.assertEqual(values(cells, 'CDEFGHI', 6),
                         ['关联标注', '104', '=A1<&>', '∅200.0', '待核对', '0.8', '0.3'])
        self.assertEqual(values(cells, 'CDEFGHI', 7),
                         ['关联标注', '03', '手动补标', '200', '已核对读数', '0', '1'])
        self.assertFalse(list(sheet.iter(NS + 'f')))
        for n in range(5, 8):
            self.assertEqual(values(cells, 'ABJKLM', n), ['07', 'P2-07', '2', '3', '法兰.pdf', DIGEST])
            self.assertTrue(all(cells[f'{c}{n}'].get('t') == 'inlineStr' for c in 'DEHI'))
        _, _, main = parse(result.stdout)
        self.assertEqual(values(main, 'ABF', 5), ['07', 'P2-07', '\n'.join(data['rows'][0]['references'])])
        self.assertEqual(values(main, 'ABF', 6), ['12', 'P2-12', None])
        self.assertEqual(values(main, 'GHIJKLM', 5), [None] * 7)
        book, _, _ = parse(workbook(DIGEST, request(separate)))
        self.assertEqual([tab.get('name') for tab in book.iter(NS + 'sheet')], ['检验气泡草稿'])

    def test_sources_follow_points_and_use_the_corrected_photo_coordinates(self):
        row = merged()
        row['inspection'] = {'name': '外径', 'unit': 'mm', 'point': '端面', 'count': 1,
                             'locations': [{'x': .25, 'y': .75}]}
        data = {**request(row), 'name': '端面.jpg', 'scanned': True}
        raw = workbook(DIGEST, data)
        book, _, cells = parse(raw, 3)
        self.assertEqual([tab.get('name') for tab in book.iter(NS + 'sheet')],
                         ['检验气泡草稿', '测点明细', '标注来源'])
        self.assertEqual([n.text for n in book.iter(NS + 'definedName') if n.get('name') == '_xlnm.Print_Area'],
                         ["'检验气泡草稿'!$A$1:$M$5", "'测点明细'!$A$1:$O$5", "'标注来源'!$A$1:$M$7"])
        _, _, points = parse(raw, 2)
        self.assertEqual(values(points, 'ABCNO', 5), ['07', 'P2-07', 'P2-07-01', '0.25', '0.75'])
        self.assertIn('图纸照片', value(cells['A1']))
        self.assertIn('校正图X', value(cells['H4']))
        self.assertIn('校正图Y', value(cells['I4']))
        self.assertEqual(values(cells, 'HI', 5), ['0.2316627078384798', '0.42'])

    def test_all_200_sources_survive_when_the_summary_exceeds_one_cell(self):
        row = merged()
        text = '长' * 160
        primary = {**row['sources'][0], 'number': '01', 'text': text}
        row.update(number='01', id='P2-01', text=text, sources=[primary], references=[])
        for n in range(2, 201):
            row['sources'].append({**primary, 'number': f'{n:02}', 'x': n / 200})
            row['references'].append(f'{n:02} {text}（Ø2O0）')
        raw = workbook(DIGEST, request(row))
        _, _, main = parse(raw)
        _, _, cells = parse(raw, 2)
        self.assertIn('标注来源', value(main['F5']))
        self.assertEqual(values(cells, 'DEFH', 204), ['200', 'Ø2O0', text, '1.0'])

    def test_rejects_mismatched_labels_duplicate_numbers_and_invalid_ratios(self):
        for index, invalid in [(0, {'number': '08'}), (0, {'original': None}), (0, {'checked': False}),
                               (1, {'number': '7'}), (1, {'text': 'Ø300'}), (2, {'original': '300'}),
                               (2, {'checked': 0}), (2, {'y': True}), (1, {'x': '0.1'}),
                               (1, {'x': -0.01}), (2, {'y': 1.01}), (0, {'x': float('nan')})]:
            row = merged()
            row['sources'][index].update(invalid)
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                workbook(DIGEST, request(row))
        for sources in ([], None, merged()['sources'][:-1]):
            with self.subTest(sources=sources), self.assertRaisesRegex(ValueError, '数量'):
                workbook(DIGEST, request({**merged(), 'sources': sources}))
        collision = {'number': '3', 'id': 'P2-3', 'text': '200', 'original': None,
                     'checked': True, 'references': []}
        with self.assertRaisesRegex(ValueError, '重复'):
            workbook(DIGEST, request(merged(), collision))
