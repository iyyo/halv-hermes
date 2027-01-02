"""Assembly evidence, page locations and isolation from inspection readings."""

from hashlib import sha256
from io import BytesIO
from pathlib import Path
import unittest
from unittest.mock import patch

from pypdf import PdfWriter
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject

from cad_dwg_precision import inspect_files
from cad_pdf_evidence import pdf_evidence
from cad_pdf_part_geometry import part_leaders
from cad_valve_connection_pdf_views import _fingerprint


DRAWINGS = Path.home() / 'Desktop' / '1202halv'
SAMPLE = DRAWINGS / 'Q944F-40C DN80小样图 (2).pdf'
ASSEMBLY = DRAWINGS / 'Q944F-40C DN80总装图.pdf'
CALIBRATED = DRAWINGS / 'Q944F-40C_DN80_CAD' / 'Q944F-40C_DN80_尺寸校准.pdf'
DXF = Path(__file__).resolve().parents[3] / '.codex' / 'q944f-current-readback.dxf'


def sheet(rotation=0, tip=76, quantity='8', headers=True, grid=True, dividers=(), extra=()) -> bytes:
    """A second-page BOM, a leader and an unrelated dimension equal to the quantity."""
    writer = PdfWriter()
    writer.add_blank_page(width=300, height=240)
    page = writer.add_blank_page(width=300, height=240)
    page.cropbox.lower_left = (10, 20)
    page.cropbox.upper_right = (290, 220)
    page.rotate(rotation)
    font = DictionaryObject({
        NameObject('/Type'): NameObject('/Font'), NameObject('/Subtype'): NameObject('/Type0'),
        NameObject('/Encoding'): NameObject('/UniGB-UCS2-H'), NameObject('/BaseFont'): NameObject('/STSong-Light'),
    })
    page['/Resources'][NameObject('/Font')] = DictionaryObject({NameObject('/F1'): writer._add_object(font)})
    lines = []
    if grid:
        lines.extend(f'{x} 30 m {x} 90 l S' for x in (50, 90, 160, 230, 270, *dividers))
    lines.extend(['180 180 m 170 180 l S', '170 180 m 80 180 l S'])
    if tip is not None:
        lines.append(f'80 179 m {tip} 180 l 80 181 l h f')
    tokens = []
    if headers:
        tokens.extend([(60, 42, '序号'), (100, 42, '名称及规格'), (175, 42, '材料'), (235, 42, '数量')])
    tokens.extend([(60, 64, '1'), (100, 64, '阀杆'), (175, 64, '304'), (235, 64, quantity),
                   (172, 181, '1'), (90, 130, '8'), *extra])
    for x, y, value in tokens:
        encoded = value.encode('utf-16-be').hex()
        lines.append(f'BT /F1 8 Tf 1 0 0 1 {x} {y} Tm <{encoded}> Tj ET')
    content = DecodedStreamObject()
    content.set_data('\n'.join(lines).encode('ascii'))
    page[NameObject('/Contents')] = writer._add_object(content)
    data = BytesIO()
    writer.write(data)
    return data.getvalue()


def scan(**options) -> tuple[dict, list]:
    report = {}
    with patch('cad_pdf_evidence.Path.open', return_value=BytesIO(sheet(**options))):
        readings, _ = pdf_evidence(Path('sheet.pdf'), [1, 8, 304], report=report)
    return report, readings


class PartEvidenceTests(unittest.TestCase):
    def assert_pending(self, evidence):
        for item in [evidence, *evidence['partRows'], *evidence['leaderCandidates']]:
            self.assertEqual(item['page'], evidence['page'])
            self.assertEqual(item['status'], 'candidate')
            self.assertIs(item['needsConfirmation'], True)
            self.assertRegex(item['evidenceFingerprint'], '^[0-9a-f]{64}$')
            self.assertEqual(item['evidenceFingerprint'], _fingerprint(item))
            self.assertNotIn('value', item)
            self.assertNotIn('contourIndex', item)

    def test_second_page_preserves_equal_dimension_at_its_own_origin(self):
        report, readings = scan()
        evidence = report['partEvidence']
        self.assertEqual(evidence['page'], 2)
        self.assert_pending(evidence)
        row, = evidence['partRows']
        self.assertEqual((row['serial'], row['name'], row['material'], row['quantity']), ('1', '阀杆', '304', 8))
        self.assertEqual([token['text'] for token in row['tokens']], ['1', '阀杆', '304', '8'])
        reading, = readings
        self.assertEqual((reading['page'], reading['value']), (2, 8))
        self.assertAlmostEqual(reading['originRatio'][0], 80 / 280)
        self.assertAlmostEqual(reading['originRatio'][1], 0.45)

    def test_arrow_and_text_origins_follow_crop_and_rotation(self):
        for rotation, expected in [(0, [66 / 280, 0.2]), (90, [0.8, 66 / 280]),
                                   (180, [214 / 280, 0.8]), (270, [0.2, 214 / 280])]:
            with self.subTest(rotation=rotation):
                report, _ = scan(rotation=rotation)
                leader, = report['partEvidence']['leaderCandidates']
                self.assertEqual(leader['token']['page'], 2)
                self.assertEqual(leader['textEnd'], [180, 180])
                self.assertEqual(leader['bend'], [170, 180])
                self.assertEqual(leader['arrowEnd'], [76, 180])
                for actual, target in zip(leader['arrowOriginRatio'], expected, strict=True):
                    self.assertAlmostEqual(actual, target)
                self.assertNotEqual(leader['arrowOriginRatio'], leader['token']['originRatio'])

    def test_missing_or_reversed_arrow_stays_unlinked(self):
        for tip in (None, 84):
            with self.subTest(tip=tip):
                report, readings = scan(tip=tip)
                self.assertEqual(report['partEvidence']['leaderCandidates'], [])
                self.assertEqual([item['value'] for item in readings], [8])

    def test_multi_segment_shaft_respects_path_direction_and_separate_shelf(self):
        labels = {0: {'text': '1', 'x': 172, 'y': 181}}
        shaft = [[170, 180], [150, 179], [130, 180], [100, 180], [80, 180]]
        arrow = [[80, 179], [76, 180], [80, 181], [80, 179]]
        shelf = [[180, 180], [170, 180]]
        for paths in ([shelf, shaft], [shelf, [shaft[0], shaft[1], shaft[-1]]],
                      [[shelf[0], *shaft]], [[*reversed(shaft), shelf[0]]]):
            with self.subTest(paths=paths):
                leaders, marked = part_leaders(labels, [*paths, arrow], 'x')
                self.assertEqual(marked, {0})
                leader, = leaders
                self.assertEqual(leader['textEnd'], shelf[0])
                self.assertEqual(leader['bend'], shelf[1])
                self.assertEqual(leader['arrowEnd'], arrow[1])

    def test_multi_segment_shaft_never_follows_a_branch_or_assigns_a_shared_arrow(self):
        labels = {0: {'text': '1', 'x': 172, 'y': 181}, 1: {'text': '2', 'x': 172, 'y': 193}}
        arrow = [[80, 179], [76, 180], [80, 181], [80, 179]]
        shaft = [[180, 180], [170, 180], [145, 178], [120, 179], [80, 180]]
        shared = [[180, 192], [170, 192], [170, 180]]
        leaders, marked = part_leaders(labels, [shaft, shared, arrow], 'x')
        self.assertEqual(marked, {0, 1})
        self.assertEqual([item['serial'] for item in leaders], ['1'])
        detour = [[180, 180], [170, 180], [145, 120], [120, 179], [80, 180]]
        second = [[180, 192], [170, 192], [145, 187], [80, 180]]
        self.assertEqual(part_leaders(labels, [shaft, second, arrow], 'x'), ([], {0, 1}))
        competing_tip = [[80, 179], [76, 181], [80, 181], [80, 179]]
        for paths in ([detour], [shaft[:3], shaft[2:]], [shaft, competing_tip]):
            with self.subTest(paths=paths):
                self.assertEqual(part_leaders(labels, [*paths, arrow], 'x')[0], [])

    def test_missing_grid_or_header_does_not_invent_a_row(self):
        for options in ({'grid': False}, {'headers': False}):
            with self.subTest(options=options):
                report, _ = scan(**options)
                self.assertNotIn('partEvidence', report)

    def test_identifiers_follow_their_own_headers_and_keep_printed_strings(self):
        for first, second in [('代号', '图号'), ('图号', '代号')]:
            with self.subTest(first=first):
                report, readings = scan(rotation=90, dividers=(141, 193), extra=[
                    (151, 42, first[1]), (142, 42, first[0]), (198, 42, '  '.join(second)),
                    (142, 64, '008'), (198, 64, 'X 04-7'),
                ])
                evidence = report['partEvidence']
                self.assert_pending(evidence)
                row, = evidence['partRows']
                printed = {first: '008', second: 'X 04-7'}
                self.assertEqual((row['partCode'], row['drawingNumber']), (printed['代号'], printed['图号']))
                self.assertEqual([t['text'] for t in row['tokens']], ['1', '阀杆', '008', '304', 'X 04-7', '8'])
                self.assertEqual([item['value'] for item in readings], [8])

    def test_ambiguous_or_missing_identifiers_are_omitted(self):
        value = (198, 64, 'P-02')
        for extra in [
            [value], [(198, 42, '代号')], [(198, 42, '代号/图号'), value],
            [(198, 42, '代号'), (198, 64, '—')], [(198, 42, '图号'), (198, 64, 'P-?')],
            [(198, 42, '图号'), value, (218, 64, 'B')], [(198, 42, '图号'), (193, 64, 'P-02')],
            [(198, 42, '代号'), (142, 42, '代号'), value], [(142, 42, '代'), (198, 42, '号'), value],
            [(198, 35, '代'), (213, 49, '号'), value], [(198, 42, '号'), (213, 42, '图'), value],
            [(198, 42, '图'), (198, 42, '号'), value],
            [(198, 42, '版本'), value, (198, 130, '图号')], [(198, 42, '图号'), (142, 64, 'A-1')],
        ]:
            with self.subTest(extra=extra):
                report, _ = scan(dividers=(141, 193), extra=extra)
                row, = report['partEvidence']['partRows']
                self.assertNotIn('partCode', row)
                self.assertNotIn('drawingNumber', row)
                self.assertEqual((row['name'], row['material'], row['quantity']), ('阀杆', '304', 8))

    def test_drawing_number_requires_a_separate_ruled_column(self):
        for dividers in [(), (193,)]:
            with self.subTest(dividers=dividers):
                report, _ = scan(dividers=dividers, extra=[(198, 42, '图 号'), (198, 64, 'D-01')])
                row, = report['partEvidence']['partRows']
                self.assertNotIn('partCode', row)
                if dividers:
                    self.assertEqual(row['drawingNumber'], 'D-01')
                else:
                    self.assertNotIn('drawingNumber', row)

    def test_adjacent_revision_is_only_retained_as_printed_evidence(self):
        report, _ = scan(dividers=(193, 211), extra=[
            (194, 42, '图号'), (194, 64, '001'), (213, 42, '版次'), (213, 64, 'B'),
        ])
        row, = report['partEvidence']['partRows']
        self.assertEqual(row['drawingNumber'], '001')
        self.assertNotIn('partCode', row)
        self.assertEqual([t['text'] for t in row['tokens']], ['1', '阀杆', '304', '001', 'B', '8'])

    def test_content_and_geometry_change_the_corresponding_fingerprints(self):
        first = scan()[0]['partEvidence']
        self.assertEqual(first, scan()[0]['partEvidence'])
        for field, options in [('partRows', {'quantity': '9'}), ('leaderCandidates', {'tip': 75})]:
            with self.subTest(field=field):
                updated = scan(**options)[0]['partEvidence']
                self.assertNotEqual(first[field][0]['evidenceFingerprint'], updated[field][0]['evidenceFingerprint'])
                self.assertNotEqual(first['evidenceFingerprint'], updated['evidenceFingerprint'])

    @unittest.skipUnless(SAMPLE.is_file(), 'Local Q944F small drawing unavailable')
    def test_q944f_sample_keeps_dimensions_and_assembly_numbers_separate(self):
        report = {}
        readings, _ = pdf_evidence(SAMPLE, [*range(1, 15), 140, 304], report=report)
        self.assertEqual([item['value'] for item in readings], [140])
        evidence = report['partEvidence']
        self.assert_pending(evidence)
        rows = evidence['partRows']
        numbers = [str(n) for n in range(1, 15)]
        self.assertEqual([item['serial'] for item in rows], numbers)
        self.assertEqual([item['serial'] for item in evidence['leaderCandidates']], numbers)
        self.assertEqual([item['name'] for item in rows], [
            '阀盖', '垫片', '阀座', '球体', '阀杆', '轴承', '填料', '螺栓/螺母', '填料压盖',
            '阀体', '连接套', '支架', '电装连接盘', '铜套',
        ])
        self.assertTrue(all(row['quantity'] is None for row in rows))
        self.assertFalse(any('partCode' in row or 'drawingNumber' in row for row in rows))
        self.assertEqual(rows[4]['material'], '2Cr13')
        self.assertEqual(rows[7]['material'], 'A193 B7/A194 2H')
        self.assertEqual(evidence['leaderCandidates'][0]['arrowEnd'], [189.12, 470.73])
        self.assertEqual(len(evidence['closedContours']), 9)
        self.assertEqual(len(report['tableEvidence']['fields']), 8)
        self.assertEqual(report['tableEvidence']['holePattern']['text'], '8-18')

    @unittest.skipUnless(ASSEMBLY.is_file(), 'Local Q944F assembly drawing unavailable')
    def test_q944f_assembly_reads_printed_quantities_and_omits_shared_arrows(self):
        report = {}
        readings, _ = pdf_evidence(ASSEMBLY, [*range(1, 23), 24, 304], report=report)
        evidence = report['partEvidence']
        self.assert_pending(evidence)
        rows = evidence['partRows']
        self.assertEqual([item['serial'] for item in rows], [str(n) for n in range(1, 22)])
        suffixes = {'1': '01', '2': '02', '6': '03', '7': '04', '8': '05', '9': '06',
                    '15': '09', '16': '07', '17': '08', '21': '10'}
        self.assertEqual({row['serial']: row['partCode'] for row in rows if 'partCode' in row},
                         {key: f'DN80 Q944F-40-{suffix}' for key, suffix in suffixes.items()})
        for row in rows:
            self.assertNotIn('drawingNumber', row)
            if 'partCode' in row:
                self.assertEqual(row['tokens'][1]['text'], row['partCode'])
        self.assertEqual((rows[2]['name'], rows[2]['material'], rows[2]['quantity']), ('螺栓 M14X50', 'A193 B7', 8))
        self.assertEqual(rows[4]['name'], '缠绕垫片Ø145XØ133X4')
        self.assertEqual([(t['text'], t['x'], t['y']) for t in rows[4]['tokens'][1:4]],
                         [('缠绕垫片', 204.12, 249.93), ('145X', 204.12, 205.41), ('133X4', 204.12, 180.09)])
        self.assertEqual([row['quantity'] for row in rows],
                         [1, 1, 8, 8, 1, 2, 1, 1, 1, 2, 1, 1, 1, None, 1, 1, 1, 4, 2, 12, 1])
        self.assertEqual({row['serial']: row['name'] for row in rows if 'Ø' in row['name']}, {
            '5': '缠绕垫片Ø145XØ133X4', '6': '阀座Ø84XØ100X9厚', '10': '阀杆垫片Ø29XØ24X2.5',
            '11': 'O型圈外Ø36X2粗', '12': '止推垫Ø36XØ24X1.5', '13': 'O型圈外Ø24X2粗',
            '14': 'V型填料Ø36XØ24', '20': '碟簧Ø25XØ12.2X1.5厚X2.05高',
        })
        self.assertEqual(rows[7]['name'], '阀杆')
        self.assertIsNone(rows[13]['quantity'])
        self.assertEqual(rows[19]['quantity'], 12)
        self.assertEqual([item['serial'] for item in evidence['leaderCandidates']],
                         [str(n) for n in range(1, 22) if n not in (4, 20)])
        leaders = {item['serial']: item for item in evidence['leaderCandidates']}
        for serial, tip in [('3', [96.6, 583.17]), ('5', [105.24, 565.89]),
                            ('14', [228.24, 540.57]), ('19', [267.48, 499.41])]:
            self.assertEqual(leaders[serial]['token']['text'], serial)
            self.assertEqual(leaders[serial]['arrowEnd'], tip)
        self.assertEqual((rows[3]['name'], rows[18]['name']), ('螺母 M14', '外六角螺栓 M12X50'))
        self.assertEqual([item['value'] for item in readings], [24, 2])
        self.assertAlmostEqual(readings[1]['originRatio'][0], 81.24 / 595.276)

    @unittest.skipUnless(CALIBRATED.is_file(), 'Local Q944F calibrated drawing unavailable')
    def test_q944f_calibrated_traces_all_printed_serials_through_split_shafts(self):
        report = {}
        readings, _ = pdf_evidence(CALIBRATED, [*range(1, 15), 140, 304], report=report)
        evidence = report['partEvidence']
        self.assert_pending(evidence)
        leaders = evidence['leaderCandidates']
        self.assertEqual([item['serial'] for item in leaders], [str(n) for n in range(1, 15)])
        self.assertEqual([item['value'] for item in readings], [140])
        self.assertEqual(len(evidence['partRows']), 14)
        expected = [(380.52, 196.2), (387.24, 199.32), (388.32, 215.4), (403.68, 217.32),
                    (411.96, 273.36), (404.04, 288.36), (404.4, 297.12), (369.96, 301.32),
                    (404.28, 307.08), (428.76, 304.56), (406.44, 332.16), (386.04, 355.08),
                    (386.04, 361.8), (403.8, 377.28)]
        for item, (x, y) in zip(leaders, expected, strict=True):
            self.assertAlmostEqual(item['textEnd'][0], 293.52)
            self.assertAlmostEqual(item['bend'][0], 300.72)
            self.assertAlmostEqual(item['arrowEnd'][0], x)
            self.assertAlmostEqual(item['arrowEnd'][1], y)
            self.assertAlmostEqual(item['arrowOriginRatio'][0], x / 842)
            self.assertAlmostEqual(item['arrowOriginRatio'][1], 1 - y / 595)

    @unittest.skipUnless(SAMPLE.is_file() and DXF.is_file(), 'Local Q944F readback pair unavailable')
    def test_readonly_report_keeps_assembly_evidence_outside_geometry_and_dimensions(self):
        digest = sha256(SAMPLE.read_bytes()).hexdigest()
        report = inspect_files(DXF, SAMPLE)
        self.assertEqual(report['pdfSha256'], digest)
        self.assertEqual(sha256(SAMPLE.read_bytes()).hexdigest(), digest)
        self.assertEqual(len(report['partEvidence']['partRows']), 14)
        self.assertNotIn('partEvidence', report['connectionGeometry'])
        self.assertEqual(len(report['dimensions']), 4)
        self.assertEqual([item['value'] for item in report['pdfCandidates']], [140])
        self.assertTrue(all(index == 0 for row in report['dimensions'] for index in row['pdfCandidateIndices']))


if __name__ == '__main__':
    unittest.main()
