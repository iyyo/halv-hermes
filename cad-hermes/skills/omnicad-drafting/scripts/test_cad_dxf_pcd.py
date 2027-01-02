"""Pitch-circle readings require an explicit printed dimension, scoped to its anchor."""

import unittest

import ezdxf

from cad_dxf_dimension_candidates import dimension_candidates


class PitchCircleTest(unittest.TestCase):
    def setUp(self):
        self.doc = ezdxf.new('R2010', setup=True, units=4)
        self.model = self.doc.modelspace()

    def candidates(self, *, tolerances=False):
        report = dimension_candidates(self.doc, sheet=(0, 0, 300, 200), include_bounds=True,
                                      include_tolerances=tolerances)
        self.assertFalse(report['incomplete'])
        return report['candidates']

    def test_native_pitch_labels_remain_distinct_and_notes_do_not_repeat_them(self):
        for y in (80, 100):
            self.model.add_linear_dim((20, y), (20, 40), (116, 40), text='PCD Ø96',
                                      dimstyle='Standard').render()
        self.model.add_text('6×Ø11', height=3).set_placement((20, 60))
        self.model.add_text('30°', height=3).set_placement((20, 70))
        notes = ['G5  6×通孔 Ø11', '分度圆 Ø96，首孔 30°，逆时针均布',
                 'G5  6 孔  PCD Ø96  首孔 30°', 'G5 首孔 30°（+X 起算）逆时针排孔']
        for i, text in enumerate(notes):
            self.model.add_text(text, height=3).set_placement((20, 110 + 10 * i))

        for enabled in (False, True):
            rows = self.candidates(tolerances=enabled)
            self.assertEqual([r['text'] for r in rows], ['PCD Ø96', 'PCD Ø96', '6×Ø11', '30°'])
            self.assertNotEqual(rows[0]['originRatio'], rows[1]['originRatio'])
            for row in rows[:2]:
                self.assertEqual((row['source'], row['field'], row['value']), ('dimension', 'PCD', 96))
                self.assertEqual(row['definitionMeasurement'], 96)
                self.assertIn('bounds', row)
                self.assertNotIn('overrideConflict', row)

    def test_explicit_text_aliases_and_tolerance(self):
        self.model.add_text('PCD %%c72.5', height=3).set_placement((20, 80))
        self.model.add_mtext('D1 / PCD: ⌀72.5 mm').set_location((20, 60))
        self.model.add_text('pcdφ72,5±0,1 mm', height=3).set_placement((20, 40))
        self.assertEqual(len(self.candidates()), 2)
        rows = self.candidates(tolerances=True)
        self.assertEqual([(r['field'], r['value']) for r in rows],
                         [('PCD', 72.5), ('D1', 72.5), ('PCD', 72.5)])
        self.assertTrue(all('bounds' in row for row in rows))
        self.assertTrue(rows[-1]['hasTolerance'])
        self.assertEqual(rows[-1]['text'], 'pcdφ72,5±0,1 mm')

    def test_unmarked_diameter_and_partial_or_invalid_labels(self):
        self.model.add_circle((100, 100), 42)
        for i, text in enumerate(['Ø84', 'PCD', 'PCD Ø', 'PCD Ø0', 'PCD Ø-84', 'PCD Ø84°',
                                  'PCD 84°', 'PCD R84', 'PCD Ø84 REF', 'G2  PCD Ø84']):
            self.model.add_text(text, height=3).set_placement((30, 20 + 10 * i))
        row, = self.candidates(tolerances=True)
        self.assertEqual(row['text'], 'Ø84')
        self.assertNotIn('field', row)
