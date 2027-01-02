"""Balloon selection across repeated DWG/DXF block instances."""

from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

import ezdxf

from cad_dxf_dimension_candidates import _page_bounds, dimension_candidates
from cad_source_balloons import read_page
from test_cad_dxf_dimension_candidates import label, table


class SourceDxfInstancesTest(unittest.TestCase):
    def read_items(self, doc):
        with TemporaryDirectory() as folder:
            path = Path(folder) / 'mixed.dxf'
            doc.saveas(path)
            return read_page(path, sha256(path.read_bytes()).hexdigest(), 1)['items']

    def test_mixed_dimensions_follow_local_columns_and_keep_native_evidence(self):
        doc = ezdxf.new(setup=True, units=4)
        view = doc.blocks.new('Schedule')
        cells = table(view)
        doc.entitydb[cells['b']].text = '31'
        # Exchange b and D1, then mirror the insert so page X also gives the wrong order.
        for entity in view.query('MTEXT'):
            point = entity.dxf.insert
            if point.x in (50, 70):
                entity.dxf.insert = (120 - point.x, point.y)
        view.add_linear_dim((0, 90), (0, 80), (31, 80), text='b 31', dimstyle='Standard').render()
        doc.modelspace().add_blockref(view.name, (150, 0), dxfattribs={'xscale': -1})
        report = dimension_candidates(doc, include_bounds=True, include_tolerances=True)
        native, = [row for row in report['candidates'] if row['source'] == 'dimension']
        self.assertEqual(native['definitionMeasurement'], 31)
        items = self.read_items(doc)
        self.assertEqual([row['text'] for row in items],
                         ['L 280', 'L2 140', 'D 200', 'b 31', 'D2 132', 'D1 160', 'f 2', 'Z-d 8-∅18'])
        self.assertEqual([items[3]['x'], items[3]['y']], native['originRatio'])
        self.assertEqual(items[3]['bounds'], native['bounds'])

    def test_multiple_tables_keep_native_first_across_inserts(self):
        doc = ezdxf.new(setup=True, units=4)
        view = doc.blocks.new('Schedule')
        table(view)
        view.add_linear_dim((0, 90), (0, 80), (24, 80), text='b 24', dimstyle='Standard').render()
        for x in (0, 150):
            doc.modelspace().add_blockref(view.name, (x, 0))
        items = self.read_items(doc)
        remaining = ['L 280', 'L2 140', 'D 200', 'D1 160', 'D2 132', 'f 2', 'Z-d 8-∅18']
        self.assertEqual([row['text'] for row in items], ['b 24', 'b 24'] + remaining * 2)

    def test_coincident_native_duplicates_do_not_authorize_reordering(self):
        doc = ezdxf.new(setup=True, units=4)
        model = doc.modelspace()
        table(model)
        for _ in range(2):
            model.add_linear_dim((0, 90), (0, 80), (24, 80), text='b 24', dimstyle='Standard').render()
        self.assertEqual([row['text'] for row in self.read_items(doc)],
                         ['b 24', 'L 280', 'L2 140', 'D 200', 'D1 160', 'D2 132', 'f 2', 'Z-d 8-∅18'])

    def test_late_replacement_cell_keeps_its_printed_column_number(self):
        doc = ezdxf.new(setup=True, units=4)
        model = doc.modelspace()
        cells = table(model)
        model.delete_entity(doc.entitydb[cells['L2']])
        label(model, '140', 30, 15)
        with TemporaryDirectory() as folder:
            path = Path(folder) / 'redrawn.dxf'
            doc.saveas(path)
            page = read_page(path, sha256(path.read_bytes()).hexdigest(), 1)
        self.assertEqual([row['text'] for row in page['items']],
                         ['L 280', 'L2 140', 'D 200', 'D1 160', 'D2 132', 'b 24', 'f 2', 'Z-d 8-∅18'])

    def test_same_block_keeps_separate_callouts_but_counts_each_printed_position_once(self):
        doc = ezdxf.new(setup=True, units=4)
        view = doc.blocks.new('View')
        table(view)
        view.add_text('D 200   8 x %%c18', height=2).set_placement((0, 35))
        for x in (20, 90):
            label(view, 'D 200', x, 60)
            label(view, '8 x Ø18', x, 70)
        label(view, 'D 200', 20, 60)
        label(view, '8-∅18', 20, 70)
        view.add_linear_dim((0, 90), (0, 80), (24, 80), text='b 24', dimstyle='Standard').render()
        label(view, 'b=24', 12, 90)
        label(view, 'b 24', 75, 90)
        doc.modelspace().add_blockref(view.name, (0, 0))

        with TemporaryDirectory() as folder:
            path = Path(folder) / 'same-block.dxf'
            doc.saveas(path)
            page = read_page(path, sha256(path.read_bytes()).hexdigest(), 1)

        self.assertFalse(page['incomplete'])
        self.assertEqual(len(page['items']), 13)
        left, bottom, right, top = _page_bounds(doc, None)
        positions = [(item['text'], round(left + item['x'] * (right - left)), round(top - item['y'] * (top - bottom)))
                     for item in page['items']]
        self.assertCountEqual([row for row in positions if row[0] in ('D 200', '8 x Ø18', 'Z-d 8-∅18', 'b 24')], [
            ('D 200', 40, 15), ('D 200', 20, 60), ('D 200', 90, 60),
            ('Z-d 8-∅18', 90, 15), ('8 x Ø18', 20, 70), ('8 x Ø18', 90, 70),
            ('b 24', 12, 90), ('b 24', 75, 90),
        ])
        self.assertIn('bounds', page['items'][0])

    def test_schedule_only_replaces_repeated_notes_in_its_own_instance(self):
        doc = ezdxf.new(setup=True, units=4)
        sheet = doc.blocks.new('Sheet')
        schedule = doc.blocks.new('Schedule')
        table(schedule)
        schedule.add_text('D 200   8 x %%c18', height=2).set_placement((30, 45))
        sheet.add_blockref(schedule.name, (0, 0))

        detail = doc.blocks.new('Detail')
        label(detail, 'D 200', 10, 20)
        label(detail, '8 x Ø18', 10, 30)
        detail.add_linear_dim((0, 50), (0, 40), (24, 40), text='b 24', dimstyle='Standard').render()
        # Two coincident copies and a separate view under the same mirrored parent.
        for x in (220, 220, 340):
            sheet.add_blockref(detail.name, (x, 0), dxfattribs={'rotation': 90, 'xscale': 2, 'yscale': 2})
        doc.modelspace().add_blockref(sheet.name, (400, 50), dxfattribs={'xscale': -1})

        with TemporaryDirectory() as folder:
            path = Path(folder) / 'views.dxf'
            doc.saveas(path)
            page = read_page(path, sha256(path.read_bytes()).hexdigest(), 1)

        evidence = dimension_candidates(doc)
        self.assertEqual(evidence['nativeDimensionCount'], 3)
        self.assertEqual(len(evidence['candidates']), 20)
        self.assertFalse(page['incomplete'])
        self.assertEqual(len(page['items']), 14)
        left, bottom, right, top = _page_bounds(doc, None)
        for text, expected in {
            'D 200': [(100, 70), (220, 70), (360, 65)],
            '8 x Ø18': [(120, 70), (240, 70)],
            'b 24': [(160, 74), (280, 74), (330, 65)],
            'Z-d 8-∅18': [(310, 65)],
        }.items():
            with self.subTest(text=text):
                points = sorted((item['x'], item['y']) for item in page['items'] if item['text'] == text)
                self.assertEqual(len(points), len(expected))
                for (x, y), (mx, my) in zip(points, expected):
                    self.assertAlmostEqual(left + x * (right - left), mx)
                    self.assertAlmostEqual(top - y * (top - bottom), my)


if __name__ == '__main__':
    unittest.main()
