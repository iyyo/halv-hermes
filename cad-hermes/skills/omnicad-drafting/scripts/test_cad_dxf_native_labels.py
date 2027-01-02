"""Read fitted diameters and parenthesized references from printed DIMENSION labels."""

from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

import ezdxf

from cad_dxf_dimension_candidates import dimension_candidates
from cad_source_balloons import read_page


class NativeLabelTest(unittest.TestCase):
    def setUp(self):
        self.doc = ezdxf.new('R2010', setup=True, units=4)
        self.model = self.doc.modelspace()

    def linear(self, text, y, length=35):
        self.model.add_linear_dim((10, y), (10, y - 5), (10 + length, y - 5),
                                  text=text, dimstyle='Standard').render()

    def test_attachment_preserves_fit_and_parentheses_without_nominal_duplicates(self):
        self.linear('Ø35 js10 mm', 20)
        self.linear('35', 40)
        self.linear('(135)', 60, 135)
        self.model.add_radius_dim(center=(50, 80), radius=3.625, angle=45,
                                  text='(R3.625)', dimstyle='Standard').render()
        self.assertEqual([r['text'] for r in dimension_candidates(self.doc)['candidates']], ['35'])
        report = dimension_candidates(self.doc, include_tolerances=True, include_bounds=True)
        self.assertFalse(report['incomplete'])
        fit, plain, total, radius = report['candidates']
        self.assertEqual(fit['value'], 35)
        self.assertTrue(fit['hasTolerance'])
        self.assertFalse(plain.get('reference'))
        self.assertTrue(total['reference'] and radius['reference'])
        self.assertEqual((total['value'], radius['value']), (135, 3.625))
        with TemporaryDirectory() as folder:
            path = Path(folder) / 'stem.dxf'
            self.doc.saveas(path)
            page = read_page(path, sha256(path.read_bytes()).hexdigest(), 1)
        self.assertFalse(page['incomplete'])
        self.assertNotIn('overrides', page)
        self.assertEqual([item['text'] for item in page['items']], ['Ø35 js10 mm', '35', '(135)', '(R3.625)'])
        self.assertTrue(all('bounds' in item for item in page['items']))

    def test_only_fitted_diameter_reports_a_literal_override(self):
        self.linear('Ø38 k6', 20)
        self.linear('(38)', 40)
        self.linear('Ø35,0h7', 60)
        fit, reference, close_fit = dimension_candidates(self.doc, include_tolerances=True)['candidates']
        self.assertEqual(fit['overrideConflict'], {'expected': 35, 'shown': 38})
        self.assertNotIn('overrideConflict', reference)
        self.assertEqual(reference['text'], '(38)')
        self.assertEqual((close_fit['text'], close_fit['value']), ('Ø35,0h7', 35))

    def test_unsupported_combinations_and_non_native_notes_are_excluded(self):
        invalid = ['35 k6', 'Ø35 k6 参考', 'Ø35 k6±0.1', 'Ø35 mm2', 'Ø35 h99', 'Ø0 k6',
                   'Ø35 x6', 'Ø35 h7/k6', '(35', '35)', '(35) REF', '(M8)', '(R3.5) 35']
        for i, text in enumerate(invalid):
            self.linear(text, 15 * (i + 1))
        self.model.add_text('Ø35 k6', height=3).set_placement((20, 200))
        self.model.add_text('(35)', height=3).set_placement((20, 210))
        self.assertEqual(dimension_candidates(self.doc, include_tolerances=True)['candidates'], [])
