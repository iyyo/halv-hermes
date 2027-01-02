"""Explicit tolerances on printed DWG/DXF balloon candidates."""

from io import StringIO
import unittest

import ezdxf
from ezdxf import bbox

from cad_dwg_precision import precision_review
from cad_dxf_dimension_candidates import dimension_candidates
from test_cad_dxf_dimension_candidates import glyph_box, label, table


SHEET = (0, 0, 200, 100)


class DimensionLimitsTest(unittest.TestCase):
    def setUp(self):
        self.doc = ezdxf.new(setup=True, units=4)
        self.model = self.doc.modelspace()

    def candidates(self, *, bounds=True):
        result = dimension_candidates(self.doc, sheet=SHEET, include_bounds=bounds, include_tolerances=True)
        self.assertFalse(result['incomplete'])
        return result['candidates']

    def assert_box(self, row, entity):
        anchor = bbox.extents([entity]).center
        self.assertAlmostEqual(row['originRatio'][0], anchor.x / 200)
        self.assertAlmostEqual(row['originRatio'][1], 1 - anchor.y / 100)
        box = glyph_box(entity)
        self.assertAlmostEqual(row['bounds']['left'], box.extmin.x / 200)
        self.assertAlmostEqual(row['bounds']['right'], box.extmax.x / 200)
        self.assertAlmostEqual(row['bounds']['top'], 1 - box.extmax.y / 100)
        self.assertAlmostEqual(row['bounds']['bottom'], 1 - box.extmin.y / 100)

    def test_dxf_round_trip_keeps_printed_decimals_signs_and_text_extents(self):
        self.model.add_text('%%c40%%p0.020 mm', height=2, rotation=30).set_placement((50, 10))
        label(self.model, 'Ø40 +0.018/+0.002', 50, 30)
        label(self.model, '8-Ø18 +0.03/-0.01', 50, 50)
        label(self.model, '90%%d%%p0.5%%d', 50, 70)
        stream = StringIO()
        self.doc.write(stream)
        stream.seek(0)
        self.doc = ezdxf.read(stream)
        self.assertEqual(dimension_candidates(self.doc, sheet=SHEET, include_bounds=True)['candidates'], [])
        rows = self.candidates()
        self.assertEqual([(r['text'], r['value'], r.get('count')) for r in rows], [
            ('Ø40±0.020 mm', 40, None), ('Ø40 +0.018/+0.002', 40, None),
            ('8-Ø18 +0.03/-0.01', 18, 8), ('90°±0.5°', 90, None),
        ])
        for row in rows:
            self.assertEqual(row['source'], 'text')
            self.assertTrue(row['hasTolerance'])
            self.assert_box(row, self.doc.entitydb[row['handle']])
        self.assertEqual([{k: v for k, v in r.items() if k != 'bounds'} for r in rows], self.candidates(bounds=False))

    def test_native_dimension_supplies_evidence_for_a_bare_printed_override(self):
        dim = self.model.add_linear_dim((50, 70), (50, 35), (70, 35), text='40±0.020', dimstyle='Standard')
        dim.render()
        label(self.model, '40±0.020', 50, 30)
        label(self.model, '40 +0.018/+0.002', 50, 20)
        row, = self.candidates()
        self.assertEqual((row['source'], row['handle']), ('dimension', dim.dimension.dxf.handle))
        self.assertEqual((row['text'], row['value'], row['definitionMeasurement']), ('40±0.020', 40, 20))
        self.assertEqual(self.doc.entitydb[row['labelHandle']].plain_text(), row['text'])
        self.assertTrue(row['hasTolerance'])
        self.assertEqual(row['overrideConflict'], {'expected': 20, 'shown': 40})
        printed, = [e for e in dim.dimension.virtual_entities() if e.dxftype() in ('TEXT', 'MTEXT')]
        self.assert_box(row, printed)

    def linear(self, length, text, **style):
        dim = self.model.add_linear_dim((10, 60), (10, 35), (10 + length, 35),
                                        text=text, dimstyle='Standard', override=style)
        dim.render()
        return dim.dimension

    def test_literal_override_without_tolerance_is_opt_in_and_keeps_the_raw_measurement(self):
        dim = self.linear(180, '250')
        dim.dxf.actual_measurement = 0
        original, = dimension_candidates(self.doc, sheet=SHEET, include_bounds=True)['candidates']
        self.assertNotIn('overrideConflict', original)
        row, = self.candidates()
        self.assertEqual(row['overrideConflict'], {'expected': 180, 'shown': 250})
        self.assertNotIn('hasTolerance', row)
        self.assertEqual(row['definitionMeasurement'], 180)
        self.assertEqual(row['text'], original['text'])
        self.assertEqual(row['bounds'], original['bounds'])
        self.assertEqual(row['originRatio'], original['originRatio'])

    def test_linear_factor_applies_before_display_precision_and_rounding_increment(self):
        self.linear(20, '40±0.020', dimlfac=2)
        self.linear(80, '40', dimlfac=.5)
        self.linear(20.024, '40.0', dimlfac=2, dimdec=1)
        self.linear(19.6, '20', dimdec=0)
        self.linear(20.004, '20±0.020', dimdec=2)
        self.linear(20.13, '20.25', dimrnd=.25, dimdec=2)
        self.linear(20, '20', dimlfac=100)
        self.linear(20, '42', dimlfac=2)
        self.linear(20.006, '20', dimdec=2)
        rows = self.candidates()
        self.assertEqual(len(rows), 9)
        self.assertEqual([r['overrideConflict'] for r in rows if 'overrideConflict' in r],
                         [{'expected': 40, 'shown': 42}, {'expected': 20.006, 'shown': 20}])

    def test_automatic_prefixes_and_stale_display_cache_do_not_prove_an_override(self):
        for text in ('<>', '', 'Ø<>±0.1', 'L <>', '250'):
            dim = self.linear(20, text)
            printed, = dim.get_geometry_block().query('MTEXT')
            printed.text = 'Ø40±0.1'
        self.linear(20, '40').dxf.actual_measurement = 40
        rows = self.candidates()
        self.assertEqual(len(rows), 6)
        self.assertTrue(all('overrideConflict' not in r for r in rows))

    def test_angles_and_uncertain_units_keep_only_the_printed_evidence(self):
        self.model.add_angular_dim_3p(base=(20, 20), center=(10, 10), p1=(15, 10), p2=(10, 15),
                                      text='70°±0.5°', dimstyle='Standard').render()
        self.linear(20, '90°±0.5°')
        self.linear(20, '40', dimlunit=4)
        self.linear(20, '40', dimalt=1)
        self.linear(20, '40', dimlfac=-2)
        rows = self.candidates()
        self.assertEqual(len(rows), 5)
        self.assertTrue(all('overrideConflict' not in r for r in rows))
        self.linear(20, '40±0.1 mm')
        for units in (0, 1):
            self.doc.units = units
            row = self.candidates()[-1]
            self.assertEqual(row['text'], '40±0.1 mm')
            self.assertNotIn('overrideConflict', row)

    def test_scaled_block_uses_the_instance_path_before_reporting_a_conflict(self):
        part = self.doc.blocks.new('Part')
        part.add_linear_dim((0, 10), (0, 0), (20, 0), text='40', dimstyle='Standard').render()
        scaled = self.model.add_blockref('Part', (20, 10), dxfattribs={'xscale': 2, 'yscale': 2})
        direct = self.model.add_blockref('Part', (80, 10))
        rows = {r['insertPath'][0]: r for r in self.candidates()}
        self.assertNotIn('overrideConflict', rows[scaled.dxf.handle])
        self.assertEqual(rows[direct.dxf.handle]['overrideConflict'], {'expected': 20, 'shown': 40})

    def test_model_space_dimension_over_a_half_scale_view_uses_source_geometry(self):
        face = self.doc.blocks.new('Face')
        side = self.doc.blocks.new('Profile')
        for radius, height in ((45, 0), (28, 12)):
            face.add_circle((0, 0), radius)
            for x in (-radius, radius):
                side.add_line((x, height), (x, height + 12))
        face.add_circle((35, 0), 4)
        side.add_lwpolyline([(31, 0), (39, 0), (39, 12), (31, 12)], close=True)
        for block, y in ((face, 50), (side, 0)):
            self.model.add_blockref(block.name, (50, y), dxfattribs={'xscale': .5, 'yscale': .5})
        self.model.add_linear_dim((65.5, 65), (65.5, 50), (69.5, 50), text='8', dimstyle='Standard').render()
        evidence, = precision_review(self.doc)['dimensions']
        self.assertEqual(evidence['sourceCircle']['value'], 8)
        row, = self.candidates()
        self.assertEqual((row['definitionMeasurement'], row['value']), (4, 8))
        self.assertNotIn('overrideConflict', row)

    def test_unpaired_scale_only_explains_dimensions_located_on_that_insert(self):
        part = self.doc.blocks.new('Single')
        part.add_circle((0, 0), 20)
        self.model.add_blockref(part.name, (50, 50), dxfattribs={'xscale': .5, 'yscale': .5})
        self.model.add_linear_dim((40, 65), (40, 50), (60, 50), text='40', dimstyle='Standard').render()
        self.model.add_diameter_dim(center=(50, 50), radius=10, angle=0, text='Ø40', dimstyle='Standard').render()
        self.model.add_linear_dim((120, 65), (120, 50), (140, 50), text='40', dimstyle='Standard').render()
        inside, diameter, outside = self.candidates()
        self.assertNotIn('overrideConflict', inside)
        self.assertNotIn('overrideConflict', diameter)
        self.assertEqual(outside['overrideConflict'], {'expected': 20, 'shown': 40})

    def test_nominal_values_keep_their_original_evidence_and_table_can_overlap_text(self):
        table(self.model)
        label(self.model, 'Ø40', 90, 40)
        label(self.model, '90°', 90, 50)
        self.model.add_linear_dim((50, 70), (50, 35), (70, 35), dimstyle='Standard').render()
        original = dimension_candidates(self.doc, sheet=SHEET, include_bounds=True)['candidates']
        self.assertEqual(self.candidates(), original)
        self.assertTrue(all('hasTolerance' not in row for row in original))
        self.assertEqual(sum(row['source'] == 'table' for row in original), 9)
        label(self.model, 'D1 160±0.10 mm', 120, 40)
        label(self.model, '8-Ø18 +0.03/-0.01', 120, 50)
        rows = self.candidates()
        self.assertEqual(rows[:-2], original)
        self.assertEqual((rows[-2]['field'], rows[-2]['value']), ('D1', 160))
        self.assertEqual((rows[-1]['count'], rows[-1]['value']), (8, 18))

    def test_toleranced_cells_keep_the_whole_verified_row_and_column_meanings(self):
        cells = table(self.model)
        self.doc.entitydb[cells['L']].text = '280±0.2'
        self.doc.entitydb[cells['Z-d']].text = '8-18 +0.03/-0.01'
        rows = self.candidates()
        self.assertEqual({r['field']: r['handle'] for r in rows if r['source'] == 'table'}, cells)
        marked = [r for r in rows if r.get('hasTolerance')]
        self.assertEqual([(r['field'], r['text'], r['value']) for r in marked],
                         [('L', '280±0.2', 280), ('Z-d', '8-18 +0.03/-0.01', 18)])
        self.assertEqual(marked[1]['count'], 8)
        for row in marked:
            self.assert_box(row, self.doc.entitydb[row['handle']])

    def test_only_complete_runs_of_marked_labels_split_into_separate_anchors(self):
        text = 'D 200   Ø20 ＋ 0.015 ／ − 0.010   8 x Ø18 -0.005/-0.020'
        self.model.add_text(text, height=2).set_placement((20, 40))
        self.model.add_text('备注  Ø40±0.2 mm', height=2).set_placement((20, 60))
        rows = self.candidates()
        self.assertEqual([r['text'] for r in rows], text.split('   '))
        self.assertEqual([r['value'] for r in rows], [200, 20, 18])
        self.assertEqual([r.get('hasTolerance') for r in rows], [None, True, True])
        xs = [r['originRatio'][0] for r in rows]
        self.assertEqual(xs, sorted(set(xs)))
        self.assertTrue(all('bounds' not in r for r in rows))

    def test_units_on_nominal_or_deviations_are_dimension_evidence(self):
        texts = ['40±.02 mm', '40 mm ± 0.02', '90° +0.2° / -0.10°', '45±1°', 'R5±0.1']
        for i, text in enumerate(texts):
            label(self.model, text, 50, 10 + 10 * i)
        self.assertEqual([r['text'] for r in self.candidates()], texts)

    def test_notes_incomplete_pairs_mixed_units_and_multiline_text_are_excluded(self):
        texts = [
            '未注公差 ±0.1 mm', '公差：Ø40±0.020 mm', 'Ø40±0.1 参照图纸', '材料 8-Ø18 +0.03/-0.01',
            '±0.1 mm', '+0.018/+0.002', '8-18 +0.03/-0.01', 'Ø40 +0.2', 'Ø40 +0.2/0', 'Ø40 ±-0.1',
            'Ø40 -0.020/-0.005', 'Ø40±0.1±0.2', 'Ø40±0.1%', 'Ø40±1°', '90°±0.5 mm',
            '90° +0.2°/-0.1 mm', r'Ø40\P±0.02 mm', r'Ø40 +0.018/\P+0.002', 'Ø40 H7±0.1',
        ]
        for i, text in enumerate(texts):
            label(self.model, text, 70, 5 + 4 * i)
        self.assertEqual(self.candidates(), [])

    def test_table_shaped_bom_layers_and_visibility_still_exclude_marked_text(self):
        for y, columns in [(70, ('序号', '零件名称', '材料')), (75, ('1', 'Ø40±0.020 mm', '304')),
                           (80, ('2', '8-Ø18 +0.03/-0.01', '316'))]:
            for x, text in zip((10, 30, 60), columns):
                label(self.model, text, x, y)
        label(self.model, 'Ø40±0.020 mm', 110, 40, layer='BOM_ITEMS')
        label(self.model, 'R5±0.1', 100, 40, layer='零件表')
        label(self.model, 'Ø50±0.10', 100, 60).dxf.invisible = 1
        label(self.model, 'Ø40±0.020 mm', 210, 80)
        label(self.doc.layout(), 'Ø40±0.020 mm', 80, 40)
        self.assertEqual(self.candidates(), [])

    def test_native_labels_on_bom_layers_or_cut_off_before_a_note_are_excluded(self):
        self.linear(20, 'Ø40±0.020 mm').dxf.layer = 'BOM'
        dim = self.linear(20, '40±0.02')
        printed, = dim.get_geometry_block().query('MTEXT')
        printed.dxf.layer = '零件表'
        reading = 'Ø40' + ' ' * 150 + '±0.0200'
        self.linear(20, reading + ' 备注')
        self.linear(20, reading)
        row, = self.candidates()
        self.assertEqual(row['text'], reading)


if __name__ == '__main__':
    unittest.main()
