"""Attachment-level DXF feature control frames and ambiguous geometry."""

from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

import ezdxf
from ezdxf.enums import TextEntityAlignment
from ezdxf.math import Vec2

from cad_dxf_dimension_candidates import dimension_candidates
from cad_dxf_dimension_frames import match_frames, quadrilateral
from cad_feature_frame import draw_frame
from cad_source_balloons import read_page


def position(space, datums=('D', 'AA'), value='Ø0.075'):
    cells = [dict(symbol='position', width=10), dict(value=value, width=30)]
    cells.extend(dict(datum=datum, width=10) for datum in datums)
    draw_frame(space, dict(insert=(10, 20), height=10, cells=cells), {})


def flatness(space):
    cells = [dict(symbol='flatness', width=6), dict(value='0.0130', width=20)]
    draw_frame(space, dict(insert=(10, 40), height=6, cells=cells), {})


class DimensionFramesTest(unittest.TestCase):
    def setUp(self):
        self.doc = ezdxf.new(setup=True, units=4)
        self.model = self.doc.modelspace()

    def rows(self, bounds=True):
        result = dimension_candidates(self.doc, sheet=(0, 0, 100, 100), include_bounds=bounds)
        self.assertFalse(result['incomplete'])
        return result['candidates']

    def test_value_anchor_full_box_and_same_diameter_outside(self):
        position(self.model)
        flatness(self.model)
        ordinary = self.model.add_text('Ø0.075', height=2).set_placement((12, 15))
        pos, flat, diameter = self.rows()
        self.assertEqual((pos['text'], pos['value']), ('位置度 Ø0.075 D AA', .075))
        self.assertEqual(pos['originRatio'], [.35, .75])
        self.assertEqual(pos['bounds'], dict(left=.1, top=.7, right=.7, bottom=.8))
        self.assertEqual(self.doc.entitydb[pos['handle']].plain_text(), 'Ø0.075')
        self.assertEqual((flat['text'], flat['value']), ('平面度 0.0130', .013))
        self.assertEqual(flat['originRatio'], [.26, .57])
        self.assertEqual(flat['bounds'], dict(left=.1, top=.54, right=.36, bottom=.6))
        self.assertEqual((diameter['text'], diameter['handle']), ('Ø0.075', ordinary.dxf.handle))
        self.assertEqual([{k: v for k, v in row.items() if k != 'bounds'} for row in (pos, flat, diameter)],
                         self.rows(bounds=False))

    def test_rotated_inserts_keep_separate_boxes(self):
        block = self.doc.blocks.new('Tolerance')
        position(block, ('Z', 'B', 'A'), 'Φ0,32')
        for x in (40, 80):
            self.model.add_blockref('Tolerance', (x, 0), dxfattribs={'rotation': 90})
        rows = self.rows()
        self.assertEqual(len({row['evidenceFingerprint'] for row in rows}), 2)
        for row, left in zip(rows, (.1, .5), strict=True):
            self.assertEqual(row['text'], '位置度 Ø0.32 Z B A')
            self.assertAlmostEqual(row['originRatio'][0], left + .05)
            self.assertAlmostEqual(row['originRatio'][1], .65)
            for key, expected in dict(left=left, right=left + .1, top=.2, bottom=.9).items():
                self.assertAlmostEqual(row['bounds'][key], expected)

    def test_geometry_only_with_unsorted_labels(self):
        box, kind, closed = quadrilateral([Vec2(0, 0), Vec2(0, 10), Vec2(50, 10), Vec2(50, 0)], True)
        self.assertEqual(kind, 'outer')
        lines = [(Vec2(x, 10), Vec2(x, 0)) for x in (10, 30, 40)]
        lines.extend([(Vec2(1, 5), Vec2(9, 5)), (Vec2(5, 1), Vec2(5, 9))])
        labels = [(45, 5, dict(handle='last', text='A', height=4)),
                  (20, 5, dict(handle='value', text='⌀0.065', height=4)),
                  (35, 5, dict(handle='first', text='C', height=4))]
        frames = match_frames([(box, closed)], [], labels, lines, [(Vec2(5, 5), 2.5)])
        self.assertEqual(list(frames), ['value'])
        self.assertEqual(frames['value'].text, '位置度 Ø0.065 C A')
        self.assertEqual(frames['value'].center.xy, Vec2(20, 5))

    def test_geometry_only_flatness_and_invalid_polygons(self):
        box, _, closed = quadrilateral([Vec2(0, 0), Vec2(30, 0), Vec2(30, 10), Vec2(0, 10)], True)
        mark = [Vec2(2, 3), Vec2(7, 3), Vec2(9, 7), Vec2(4, 7)]
        slant, kind, _ = quadrilateral(mark, True)
        self.assertEqual(kind, 'flatness')
        self.assertIsNone(quadrilateral(mark, False))
        self.assertIsNone(quadrilateral(mark[:-1], True))
        self.assertIsNone(quadrilateral([*mark[:3], Vec2(2, 7)], True))
        labels = [(20, 5, dict(handle='x', text='0.012', height=3))]
        lines = [(Vec2(10, 0), Vec2(10, 10))]
        frames = match_frames([(box, closed)], [slant], labels, lines, [])
        self.assertEqual(frames['x'].text, '平面度 0.012')

    def test_missing_position_evidence_does_not_release_diameter(self):
        position(self.model, ('K',))
        for entity in self.model:
            if entity.dxftype() == 'TEXT' and entity.dxf.text != 'K':
                continue
            with self.subTest(entity=entity.dxf.handle):
                entity.dxf.invisible = 1
                self.assertEqual(self.rows(), [])
                entity.dxf.invisible = 0

    def test_damaged_outline_and_conflicting_value_cells(self):
        position(self.model)
        outline, = self.model.query('LWPOLYLINE')
        outline.closed = False
        self.assertEqual(self.rows(), [])
        outline.closed = True
        self.model.add_text('Ø0.4', height=3).set_placement((35, 25), align=TextEntityAlignment.MIDDLE_CENTER)
        self.assertEqual(self.rows(), [])

    def test_duplicate_datums_and_shifted_cross_are_ambiguous(self):
        position(self.model, ('J', 'J'))
        self.assertEqual(self.rows(), [])
        self.model.query('TEXT')[-1].dxf.text = 'K'
        self.model.query('LINE')[0].translate(0, 1, 0)
        self.assertEqual(self.rows(), [])

    def test_flatness_needs_closed_parallelogram_and_full_divider(self):
        flatness(self.model)
        outer, symbol = self.model.query('LWPOLYLINE')
        divider, = self.model.query('LINE')
        for entity in (outer, symbol, divider):
            entity.dxf.invisible = 1
            self.assertEqual(self.rows(), [])
            entity.dxf.invisible = 0
        symbol.set_points([(11, 42), (15, 42), (15, 44), (11, 44)])
        self.assertEqual(self.rows(), [])

    def test_table_containing_datum_letter_keeps_real_diameter(self):
        self.model.add_lwpolyline([(10, 10), (70, 10), (70, 20), (10, 20)], close=True)
        for x in (30, 50):
            self.model.add_line((x, 10), (x, 20))
        for x, label in [(20, 'A'), (40, 'Ø12'), (60, 'B')]:
            self.model.add_text(label, height=3).set_placement((x, 15), align=TextEntityAlignment.MIDDLE_CENTER)
        row, = self.rows()
        self.assertEqual(row['text'], 'Ø12')

    def test_standalone_dxf_attachment(self):
        position(self.model, ('B', 'A'), '%%c0.16')
        flatness(self.model)
        with TemporaryDirectory() as folder:
            path = Path(folder) / 'sample.dxf'
            self.doc.saveas(path)
            report = read_page(path, sha256(path.read_bytes()).hexdigest(), 1)
        self.assertEqual([row['text'] for row in report['items']], ['位置度 Ø0.16 B A', '平面度 0.0130'])
        for row in report['items']:
            box = row['bounds']
            self.assertTrue(box['left'] < row['x'] < box['right'])
            self.assertTrue(box['top'] < row['y'] < box['bottom'])


if __name__ == '__main__':
    unittest.main()
