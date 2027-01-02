"""Overprinted values in DWG/DXF valve dimension tables."""

from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

import ezdxf

from cad_dxf_dimension_candidates import dimension_candidates
from cad_source_balloons import read_page
from test_cad_dxf_dimension_candidates import VALUES, label, table


class TableOverlayTest(unittest.TestCase):
    def setUp(self):
        self.doc = ezdxf.new(setup=True, units=4)
        self.model = self.doc.modelspace()

    def rows(self, *, incomplete: bool):
        report = dimension_candidates(self.doc, sheet=(0, 0, 200, 150), include_bounds=True, include_tolerances=True)
        self.assertEqual(report['incomplete'], incomplete)
        return report['candidates']

    def test_numeric_and_marked_copies_keep_one_original_cell_in_each_insert(self):
        view = self.doc.blocks.new('View')
        label(view, 'D 200', 40, 15)
        label(view, '8 x Ø18', 90, 15)
        cells = table(view)
        label(view, '280', 20, 15)
        label(view, '8-∅18', 90, 15)
        for x in (50, 150):
            self.model.add_blockref(view.name, (x, 0), dxfattribs={'rotation': 90})
        rows = self.rows(incomplete=False)
        self.assertEqual(len(rows), 18)
        self.assertTrue(all(r['source'] == 'table' and 'bounds' in r for r in rows))
        self.assertCountEqual([r['handle'] for r in rows], list(cells.values()) * 2)
        self.assertEqual(len({tuple(r['originRatio']) for r in rows}), 18)

    def test_conflicting_value_count_or_limits_do_not_leak_as_free_text(self):
        cells = table(self.model)
        self.doc.entitydb[cells['b']].text = '24±0.1'
        label(self.model, '24±0.2', 70, 15)
        label(self.model, 'D 250', 40, 15)
        label(self.model, '6 x Ø18', 90, 15)
        rows = self.rows(incomplete=True)
        self.assertCountEqual([r['handle'] for r in rows],
                              [handle for name, handle in cells.items() if name not in ('D', 'b', 'Z-d')])
        self.assertTrue(all(r['source'] == 'table' for r in rows))

    def test_same_value_at_different_cell_positions_is_not_an_overprint(self):
        table(self.model)
        label(self.model, '200', 40.75, 15)
        self.assertCountEqual([r.get('field') for r in self.rows(incomplete=True)], set(VALUES) - {'D'})

    def test_equal_limits_count_once_but_mismatched_fields_and_units_are_ambiguous(self):
        cells = table(self.model)
        self.doc.entitydb[cells['b']].text = '24±0.1'
        label(self.model, '24±0.1', 70, 15)
        label(self.model, 'D1 200', 40, 15)
        label(self.model, '140°', 30, 15)
        rows = self.rows(incomplete=True)
        self.assertCountEqual([r.get('field') for r in rows], set(VALUES) - {'D', 'L2'})
        thickness, = [r for r in rows if r['field'] == 'b']
        self.assertTrue(thickness['hasTolerance'])
        self.assertEqual(thickness['handle'], cells['b'])

    def test_complete_insert_cannot_clear_an_earlier_conflict(self):
        table(self.model)
        view = self.doc.blocks.new('Detail')
        cells = table(view)
        self.doc.entitydb[cells['b']].text = '24±0.1'
        label(view, '24±0.1', 70, 15)
        self.model.add_blockref(view.name, (100, 0))
        self.assertEqual(len(self.rows(incomplete=False)), 18)
        label(self.model, '304', 20, 15)
        self.assertEqual(len(self.rows(incomplete=True)), 17)

    def test_dxf_page_retains_other_columns_and_ignores_conflicting_hole_notes(self):
        table(self.model)
        label(self.model, 'D 200', 40, 15)
        label(self.model, '6 x Ø18', 90, 15)
        label(self.model, 'D 200', 120, 45)
        with TemporaryDirectory() as folder:
            path = Path(folder) / 'overlays.dxf'
            self.doc.saveas(path)
            page = read_page(path, sha256(path.read_bytes()).hexdigest(), 1)
        self.assertTrue(page['incomplete'])
        self.assertCountEqual([item['text'] for item in page['items']],
                              ['L 280', 'L2 140', 'D 200', 'D1 160', 'D2 132', 'b 24', 'f 2', 'D 200'])


if __name__ == '__main__':
    unittest.main()
