"""Displayed values for parameter-prefixed linear DIMENSION labels."""

import os
from pathlib import Path
import unittest
from unittest.mock import patch

import ezdxf

from cad_dwg_precision import inspect_files, precision_review
from test_cad_section import tool


Q944F = Path.home() / 'Desktop/1202halv/Q944F-40C_DN80_CAD/Q944F-40C_DN80.dwg'
VALUES = {'L 280': 280, 'L2 140': 140, 'b 24': 24, 'f 2': 2}


class ParameterLabelTests(unittest.TestCase):
    def setUp(self):
        self.doc = ezdxf.new(setup=True, units=4)
        self.model = self.doc.modelspace()

    def linear(self, text, length, factor=1):
        dim = self.model.add_linear_dim((0, 10), (0, 0), (length, 0), text=text,
                                        dimstyle='Standard', override={'dimlfac': factor})
        dim.render()
        return dim.dimension

    def test_parameter_is_not_part_of_the_displayed_number(self):
        for text, value in VALUES.items():
            self.linear(text, value)
        rows = precision_review(self.doc)['dimensions']
        self.assertEqual({r['labels'][0]['text']: r['labels'][0]['value'] for r in rows}, VALUES)
        self.assertEqual([r['status'] for r in rows], ['一致'] * 4)

    def test_display_conflict_and_native_conflict_keep_their_priority(self):
        self.linear('L2 141', 140)
        self.linear('b 24', 24).dxf.actual_measurement = 25
        self.linear('f 3', 2).dxf.actual_measurement = 4
        report = precision_review(self.doc)
        self.assertEqual(report['conflictCount'], 3)
        self.assertEqual([r['status'] for r in report['dimensions']],
                         ['显示值差异', '原生测量与定义点不符', '原生测量与定义点不符'])

    def test_unset_linear_cache_is_not_a_negative_measurement(self):
        matching = self.linear('50', 50)
        matching.dxf.actual_measurement = -1
        self.linear('51', 50).dxf.actual_measurement = -1
        self.linear('Ø40 k6', 40).dxf.actual_measurement = -1
        self.linear('40', 40).dxf.actual_measurement = -2
        report = precision_review(self.doc)
        rows = report['dimensions']
        self.assertEqual([row['nativeMeasurement'] for row in rows], [None, None, None, -2])
        self.assertEqual([row['status'] for row in rows], ['一致', '显示值差异', '待核', '原生测量与定义点不符'])
        self.assertEqual(report['conflictCount'], 2)
        self.assertEqual(matching.dxf.actual_measurement, -1)

    def test_ambiguous_and_non_linear_labels_stay_pending(self):
        for text in ('L2', 'L2140', 'L 2 140', 'L2 140 ±0.5', 'L 140/280', 'L 140°',
                     'L3 140', 'DN 140', 'B 140', '8×Ø140', 'PCD Ø140'):
            self.linear(text, 140)
        self.linear('b 24', 24).get_geometry_block().add_text('f 2')
        self.model.add_diameter_dim(center=(0, 0), radius=12, angle=0, text='b 24').render()
        for row in precision_review(self.doc)['dimensions']:
            with self.subTest(labels=row['labels']):
                self.assertEqual(row['status'], '待核')
                self.assertIsNone(row['labels'][0]['value'])

    def test_parameter_gate_preserves_legacy_readings_and_scaling(self):
        for factor in (0, -1, 2, 0.5):
            self.linear('L 280', 140, factor)
        self.linear('280', 140, 2)
        self.linear('Ø24', 24)
        self.linear('R 2,5', 2.5)
        self.linear('+140', 140)
        rows = precision_review(self.doc)['dimensions']
        self.assertEqual([r['status'] for r in rows], ['待核'] * 4 + ['一致'] * 4)
        self.assertEqual([r['labels'][0]['value'] for r in rows], [None] * 4 + [280, 24, 2.5, 140])

    @unittest.skipUnless(Q944F.is_file() and tool('dwgread'), '需要 Q944F 原图和 LibreDWG')
    def test_original_dwg_labels_match_native_definition_and_edges(self):
        with patch.dict(os.environ, HALV_CAD_DWGREAD=tool('dwgread')):
            report = inspect_files(Q944F)
        self.assertEqual(report['conflictCount'], 0)
        self.assertCountEqual([r['labels'][0]['text'] for r in report['dimensions']], VALUES.keys())
        for row in report['dimensions']:
            label, = row['labels']
            expected = VALUES[label['text']]
            self.assertEqual(row['linearFactor'], 1)
            self.assertEqual(label['value'], expected)
            self.assertAlmostEqual(row['nativeMeasurement'], expected)
            self.assertAlmostEqual(row['definitionMeasurement'], expected)
            self.assertAlmostEqual(row['linearEdges']['value'], expected)
            self.assertEqual(row['status'], '一致')


if __name__ == '__main__':
    unittest.main()
