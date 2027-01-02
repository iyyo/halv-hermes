"""Model-space assembly evidence from native DXF entities and the four Q944F drawings."""

from hashlib import sha256
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import ezdxf

from cad_dwg_precision import read_source
from cad_dxf_dimension_candidates import _page_bounds
from cad_dxf_part_evidence import dxf_part_evidence
from cad_valve_connection_pdf_views import _fingerprint
from deliver_drawing import read_dwg
from test_cad_section import tool


DWG_FOLDER = Path.home() / 'Desktop/1202halv/Q944F-40C_DN80_CAD'
DXF = Path(__file__).resolve().parents[3] / '.codex/q944f-current-readback.dxf'
SHEET = (0, 0, 200, 150)
EXPECTED = [
    ('阀盖', 'WCB'), ('垫片', '304+石墨'), ('阀座', 'PTFE+碳纤'), ('球体', '304'),
    ('阀杆', '2Cr13'), ('轴承', '304'), ('填料', 'PTFE'), ('螺栓/螺母', 'A193 B7/A194 2H'),
    ('填料压盖', 'WCB'), ('阀体', 'WCB'), ('连接套', '2Cr13'), ('支架', 'WCB'),
    ('电装连接盘', 'A105'), ('铜套', '铜'),
]


def text(space, value, x, y):
    return space.add_mtext(value, dxfattribs={'insert': (x, y), 'attachment_point': 5, 'char_height': 2})


def table(space, *, grid=True, quantity=True):
    if grid:
        for x in (10, 30, 90, 130, 170):
            space.add_line((x, 10), (x, 60))
    for x, value in [(20, '序号'), (60, '名称及规格'), (110, '材  料')]:
        text(space, value, x, 20)
    if quantity:
        text(space, '数 量', 150, 20)
    for x, value in [(20, '1'), (60, '垫片 Ø24X2'), (110, '304'), (150, '8')]:
        text(space, value, x, 35)
    text(space, '2', 20, 50)
    text(space, '阀座', 60, 50)
    text(space, 'PTFE', 110, 50)


def identifier_table(space, *, quantity=True):
    table(space, quantity=quantity)
    for x in (48, 75):
        space.add_line((x, 10), (x, 60))


def callout(space, tip=104):
    text(space, '1', 25, 102)
    space.add_lwpolyline([(20, 100), (30, 100), (100, 100)])
    if tip is not None:
        return space.add_solid([(100, 99), (tip, 100), (100, 101)])


class DxfPartEvidenceTests(unittest.TestCase):
    def setUp(self):
        self.doc = ezdxf.new()
        self.model = self.doc.modelspace()

    def test_quantity_specification_and_printed_arrow_have_separate_positions(self):
        table(self.model)
        callout(self.model)
        text(self.model, '2', 130, 125)
        text(self.model, '8', 150, 125)
        evidence = dxf_part_evidence(self.doc, sheet=SHEET)
        first, second = evidence['partRows']
        self.assertEqual((first['name'], first['material'], first['quantity']), ('垫片 Ø24X2', '304', 8))
        self.assertEqual([t['text'] for t in first['tokens']], ['1', '垫片 Ø24X2', '304', '8'])
        self.assertIsNone(second['quantity'])
        leader, = evidence['leaderCandidates']
        self.assertEqual(leader['serial'], '1')
        self.assertEqual(leader['token']['originRatio'], [25 / 200, 48 / 150])
        self.assertEqual(leader['arrowOriginRatio'], [104 / 200, 50 / 150])
        self.assertEqual(first['tokens'][0]['originRatio'], [20 / 200, 115 / 150])
        self.assertEqual(evidence, dxf_part_evidence(self.doc, sheet=SHEET))

    def test_two_independent_identifiers_follow_the_headers_in_a_rotated_block(self):
        block = self.doc.blocks.new('parts')
        identifier_table(block)
        self.model.add_blockref('parts', (200, 0), dxfattribs={'rotation': 90})
        left = text(block, '代 号', 39, 20)
        right = text(block, '图号', 82, 20)
        text(block, '008', 39, 35)
        text(block, 'X 04-7', 82, 35)
        text(block, 'D_01.2', 82, 50)
        original = None
        for left_field, right_field in [('partCode', 'drawingNumber'), ('drawingNumber', 'partCode')]:
            evidence = dxf_part_evidence(self.doc, sheet=(0, 0, 250, 200))
            first, second = evidence['partRows']
            self.assertEqual((first[left_field], first[right_field]), ('008', 'X 04-7'))
            self.assertEqual([t['text'] for t in first['tokens']], ['1', '008', '垫片 Ø24X2', 'X 04-7', '304', '8'])
            self.assertAlmostEqual(first['tokens'][1]['originRatio'][0], 165 / 250)
            self.assertAlmostEqual(first['tokens'][3]['originRatio'][1], 1 - 82 / 200)
            self.assertNotIn(left_field, second)
            self.assertEqual(second[right_field], 'D_01.2')
            self.assertIsNone(second['quantity'])
            for item in (evidence, first, second):
                self.assertEqual(item['evidenceFingerprint'], _fingerprint(item))
            if original:
                self.assertNotEqual(first['evidenceFingerprint'], original['partRows'][0]['evidenceFingerprint'])
                self.assertNotEqual(evidence['evidenceFingerprint'], original['evidenceFingerprint'])
            original = evidence
            left.text, right.text = '图号', '代号'

    def test_identifier_requires_one_complete_aligned_source_token(self):
        for values in [[], [('—', 39, 35)], [('A?', 39, 35)], [('A', 36, 35), ('01', 42, 35)],
                       [('A-1', 39, 35), ('A-1', 39, 35)], [('A-1', 39, 35), ('B-2', 39, 35)],
                       [('A-1', 47.5, 35)], [('A-1', 39, 39)], [('A-1', 39, 42.5)]]:
            with self.subTest(values=values):
                doc = ezdxf.new()
                model = doc.modelspace()
                identifier_table(model, quantity=False)
                text(model, '代号', 39, 20)
                text(model, '图号', 82, 20)
                text(model, 'P-004', 82, 35)
                for value in values:
                    text(model, *value)
                first, second = dxf_part_evidence(doc, sheet=SHEET)['partRows']
                self.assertNotIn('partCode', first)
                self.assertNotIn('partCode', second)
                self.assertEqual(first['drawingNumber'], 'P-004')
                self.assertEqual((first['name'], first['material'], first['quantity']), ('垫片 Ø24X2', '304', None))

    def test_missing_combined_duplicate_and_displaced_headers_do_not_supply_identifiers(self):
        for labels in [[], [('代号/图号', 39, 20)], [('代号', 39, 20), ('代号', 82, 20)],
                       [('图号', 39, 24)], [('图号', 47.5, 20)], [('代', 39, 20), ('号', 82, 20)],
                       [('版次', 39, 20), ('图号', 39, 100)], [('图号', 82, 20)]]:
            with self.subTest(labels=labels):
                doc = ezdxf.new()
                model = doc.modelspace()
                identifier_table(model)
                for value in labels:
                    text(model, *value)
                text(model, '008', 39, 35)
                first, second = dxf_part_evidence(doc, sheet=SHEET)['partRows']
                for item in (first, second):
                    self.assertNotIn('partCode', item)
                    self.assertNotIn('drawingNumber', item)
                self.assertEqual(first['quantity'], 8)

    def test_no_grid_missing_column_or_invisible_header(self):
        for options in ({'grid': False}, {'quantity': False}, {}):
            with self.subTest(options=options):
                doc = ezdxf.new()
                table(doc.modelspace(), **options)
                if not options:
                    doc.layers.add('hidden').off()
                    doc.modelspace().query('MTEXT')[1].dxf.layer = 'hidden'
                evidence = dxf_part_evidence(doc, sheet=SHEET)
                if options.get('quantity') is False:
                    self.assertTrue(all(row['quantity'] is None for row in evidence['partRows']))
                else:
                    self.assertIsNone(evidence)

    def test_overprints_do_not_duplicate_text_or_select_a_conflicting_value(self):
        table(self.model)
        original = dxf_part_evidence(self.doc, sheet=SHEET)
        text(self.model, '304', 110, 35)
        self.assertEqual(original, dxf_part_evidence(self.doc, sheet=SHEET))
        text(self.model, '316', 110, 35)
        self.assertIsNone(dxf_part_evidence(self.doc, sheet=SHEET))

    def test_conflicting_left_aligned_materials_have_different_centers(self):
        table(self.model)
        material, = [e for e in self.model.query('MTEXT') if e.plain_text() == '304']
        material.dxf.attachment_point = 4
        text(self.model, 'WCB', 110, 35).dxf.attachment_point = 4
        self.assertIsNone(dxf_part_evidence(self.doc, sheet=SHEET))

    def test_incomplete_ambiguous_or_invisible_arrows_stay_unlinked(self):
        for kind in ('missing', 'reversed', 'hidden', 'competing', 'curved', 'outline', 'collinear'):
            with self.subTest(kind=kind):
                doc = ezdxf.new()
                model = doc.modelspace()
                table(model)
                tip = {'missing': None, 'reversed': 96, 'outline': None, 'collinear': None}.get(kind, 104)
                arrow = callout(model, tip)
                if kind == 'hidden':
                    arrow.dxf.invisible = 1
                elif kind == 'competing':
                    model.add_solid([(100, 99), (105, 100), (100, 101)])
                elif kind == 'curved':
                    model.query('LWPOLYLINE')[0][1] = (30, 100, 0, 0, 0.3)
                elif kind == 'outline':
                    model.add_lwpolyline([(100, 99), (104, 100), (100, 101)], close=True)
                elif kind == 'collinear':
                    model.add_solid([(99.9, 100), (104, 100), (100.1, 100)])
                evidence = dxf_part_evidence(doc, sheet=SHEET)
                self.assertEqual(len(evidence['partRows']), 2)
                self.assertEqual(evidence['leaderCandidates'], [])

    def test_rotated_block_instance_uses_model_coordinates_and_never_joins_siblings(self):
        block = self.doc.blocks.new('parts')
        table(block)
        self.model.add_blockref('parts', (200, 0), dxfattribs={'rotation': 90})
        callout(self.model)
        bounds = (0, 0, 250, 200)
        self.assertEqual(dxf_part_evidence(self.doc, sheet=bounds)['leaderCandidates'], [])
        callout(block)
        evidence = dxf_part_evidence(self.doc, sheet=bounds)
        leader, = evidence['leaderCandidates']
        self.assertEqual(leader['arrowEnd'], [100, 104])
        self.assertEqual(leader['arrowOriginRatio'], [0.4, 0.48])
        self.assertAlmostEqual(evidence['partRows'][0]['tokens'][0]['originRatio'][0], 165 / 250)
        self.model.add_blockref('parts', (0, 0))
        self.assertIsNone(dxf_part_evidence(self.doc, sheet=bounds))

    def test_optional_path_is_projected_as_a_whole_through_the_block_transform(self):
        block = self.doc.blocks.new('parts')
        table(block)
        callout(block)
        self.model.add_blockref('parts', (240, 0), dxfattribs={'rotation': 90, 'xscale': 2, 'yscale': 2})
        start, bend, tip = [20, 100], [30, 100], [104, 100]

        def read(**fields):
            raw = dict(serial='1', token={'index': 0}, textEnd=start, bend=bend, arrowEnd=tip, **fields)
            with patch('cad_dxf_part_evidence.part_leaders', return_value=([raw], set())):
                leader, = dxf_part_evidence(self.doc, sheet=(0, 0, 300, 400))['leaderCandidates']
            self.assertNotIn('pathPoints', leader)
            self.assertEqual(leader['evidenceFingerprint'], _fingerprint(leader))
            return leader

        original = read()
        self.assertNotIn('pathOriginRatios', original)
        longest = [start, bend, *[[30 + i / 2, 100] for i in range(1, 126)], tip]
        for path in ([start, bend, tip], [start, bend, [55, 102], tip], longest):
            leader = read(pathPoints=path)
            ratios = leader['pathOriginRatios']
            self.assertEqual(ratios[-1], leader['arrowOriginRatio'])
            for (x, y), (u, v) in zip(path, ratios, strict=True):
                self.assertAlmostEqual(u, (240 - 2 * y) / 300)
                self.assertAlmostEqual(v, 1 - 2 * x / 400)
        for path in (None, [start, tip], [*longest[:-1], [98, 100], tip], [start, bend, [55, 125], tip],
                     [start, bend, [55, float('nan')], tip], [start, bend, [55], tip],
                     [start, bend, [55, True], tip], [start, bend, ['55', 100], tip],
                     [bend, start, tip], [start, bend, [101, 100]]):
            self.assertEqual(read(pathPoints=path), original)

    def test_missing_table_and_off_sheet_labels_have_no_spurious_candidates(self):
        callout(self.model)
        self.assertIsNone(dxf_part_evidence(self.doc, sheet=SHEET))
        table(self.model)
        self.assertIsNone(dxf_part_evidence(self.doc, sheet=(0, 80, 200, 150)))
        self.assertEqual(dxf_part_evidence(self.doc, sheet=(0, 0, 200, 90))['leaderCandidates'], [])
        with patch('cad_dxf_part_evidence.MAX_TEXTS', 3):
            self.assertIsNone(dxf_part_evidence(self.doc, sheet=SHEET))

    def test_partial_geometry_and_incomplete_inserts_cannot_establish_one_table(self):
        table(self.model)
        with patch('cad_dxf_part_evidence.MAX_EDGES', 4):
            self.assertIsNone(dxf_part_evidence(self.doc, sheet=SHEET))
        polyline = self.model.add_lwpolyline([(i, 80) for i in range(2001)])
        self.assertIsNone(dxf_part_evidence(self.doc, sheet=SHEET))
        self.model.delete_entity(polyline)
        self.doc.blocks.new('bolt').add_circle((0, 0), 1)
        self.model.add_blockref('bolt', (0, 0), dxfattribs={'row_count': 2, 'row_spacing': 10})
        self.assertIsNone(dxf_part_evidence(self.doc, sheet=SHEET))

    def check_original(self, source, calibrated=False):
        digest = sha256(source.read_bytes()).hexdigest()
        with TemporaryDirectory() as tmp:
            doc, actual = read_source(source, Path(tmp), read_dwg, digest)
            evidence = dxf_part_evidence(doc)
        self.assertEqual(actual, digest)
        self.assertEqual(sha256(source.read_bytes()).hexdigest(), digest)
        self.assertEqual(json.loads(json.dumps(evidence, allow_nan=False)), evidence)
        rows, leaders = evidence['partRows'], evidence['leaderCandidates']
        serials = [str(n) for n in range(1, 15)]
        self.assertEqual([row['serial'] for row in rows], serials)
        self.assertEqual([(row['name'], row['material']) for row in rows], EXPECTED)
        self.assertTrue(all(row['quantity'] is None and len(row['tokens']) == 3 for row in rows))
        self.assertFalse(any('partCode' in row or 'drawingNumber' in row for row in rows))
        self.assertEqual([leader['serial'] for leader in leaders], serials)
        self.assertEqual(len({tuple(leader['arrowEnd']) for leader in leaders}), 14)
        self.assertNotIn('sharedLeaderCandidates', evidence)
        self.assertEqual(evidence['closedContours'], [])
        for item in [evidence, *rows, *leaders]:
            self.assertEqual((item['page'], item['status'], item['needsConfirmation']), (1, 'candidate', True))
            self.assertEqual(item['evidenceFingerprint'], _fingerprint(item))
        # All four files retain the same source handles, including the calibrated split shafts.
        tips = ['1208', '120A', '120C', '120E', '1210', '1212', '1214', '1216', '1218',
                '121A', '121C', '12FB', '12FE', '1301']
        left, bottom, right, top = _page_bounds(doc, None)

        def ratio(point):
            x, y = point
            return [(x - left) / (right - left), (top - y) / (top - bottom)]

        for leader, handle in zip(leaders, tips, strict=True):
            solid = doc.entitydb[handle]
            self.assertEqual(solid.dxftype(), 'SOLID')
            self.assertEqual(leader['token']['text'], leader['serial'])
            self.assertEqual(leader['arrowEnd'], list(solid.wcs_vertices()[1])[:2])
            self.assertTrue(all(0 <= v <= 1 for v in leader['arrowOriginRatio']))
            self.assertNotIn('pathPoints', leader)
            path = leader['pathOriginRatios']
            self.assertEqual(path[:2], [ratio(leader['textEnd']), ratio(leader['bend'])])
            self.assertEqual(path[-1], leader['arrowOriginRatio'])
            self.assertTrue(3 <= len(path) <= 128 and all(0 <= v <= 1 for point in path for v in point))
        # The source stores the eighth shaft backwards, with extra vertices on the calibrated sheet.
        vertices = doc.entitydb['1204'].get_points('xy')[::-1]
        self.assertEqual(leaders[7]['pathOriginRatios'][:-1], [ratio(p) for p in vertices])
        expected = [-732.85004, 465.65859] if calibrated else [-170.33875, 103.37800]
        self.assertEqual([round(x, 5) for x in leaders[7]['arrowEnd']], expected)

    @unittest.skipUnless(DXF.is_file(), 'Local Q944F DXF readback unavailable')
    def test_q944f_dxf(self):
        self.check_original(DXF)

    @unittest.skipUnless(DWG_FOLDER.is_dir() and tool('dwgread'), 'Local Q944F DWGs and LibreDWG required')
    def test_q944f_four_dwg_originals(self):
        with patch.dict(os.environ, HALV_CAD_DWGREAD=tool('dwgread')):
            for suffix in ('', '_clean', '_full', '_尺寸校准'):
                with self.subTest(suffix=suffix):
                    self.check_original(DWG_FOLDER / f'Q944F-40C_DN80{suffix}.dwg', suffix == '_尺寸校准')


if __name__ == '__main__':
    unittest.main()
