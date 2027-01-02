"""Position group evidence from the attachment alone, in source-preview coordinates."""

from math import cos, sin, tau
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import ezdxf
from ezdxf.math import Vec3

import cad_dwg_precision as precision
from cad_dxf_dimension_candidates import _page_bounds, dimension_candidates
from cad_dxf_dimension_frames import dimension_frames
from cad_feature_frame import draw_frame
from cad_source_dxf_position import position_groups


def flange(space, count=4, group='G17'):
    space.add_circle((0, 0), 90)
    space.add_circle((0, 0), 43)
    holes = []
    for index in range(count):
        angle = tau * index / count
        holes.append(space.add_circle((66 * cos(angle), 66 * sin(angle)), 2))
    cells = [dict(symbol='position', width=10), dict(value='Ø0.137', width=30),
             dict(datum='D', width=10), dict(datum='AA', width=10)]
    draw_frame(space, dict(insert=(105, -5), height=10, cells=cells), {})
    note = space.add_text(f'{group}  {count} 孔', height=5).set_placement((105, 7.5))
    leader = space.add_leader([(68, 0), (97, 0), (105, 0)])
    return note, leader, holes


def readings(doc):
    rows = dimension_candidates(doc, include_bounds=True, include_tolerances=True)['candidates']
    return [dict(text=row['text'], x=row['originRatio'][0], y=row['originRatio'][1], bounds=row['bounds'])
            for row in rows if row['source'] == 'frame']


class PositionGroupsTest(unittest.TestCase):
    def setUp(self):
        self.doc = ezdxf.new(setup=True, units=4)
        self.space = self.doc.modelspace()
        self.note, self.leader, self.holes = flange(self.space)

    def groups(self):
        items = readings(self.doc)
        self.assertEqual(len(items), 1)
        return position_groups(self.doc, items)

    def test_only_the_exact_position_item_is_returned_without_changing_it(self):
        item, = readings(self.doc)
        original = {key: item[key] for key in ('x', 'y', 'text')}
        other = [dict(item, text='平面度 0.137'), dict(item, text='Ø0.137'),
                 dict(item, text='位置度 Ø0.137 AA D'), dict(item, x=item['x'] + .01)]
        self.assertEqual(position_groups(self.doc, other), [])
        self.assertEqual(position_groups(self.doc, [item, item]), [])
        group, = position_groups(self.doc, [*other, item])
        self.assertEqual(group, {**original, 'group': 'G17', 'holes': group['holes']})
        self.assertEqual(position_groups(self.doc, [original]), [group])
        self.assertNotIn('group', item)
        self.assertEqual(len(group['holes']), 4)
        left, bottom, right, top = _page_bounds(self.doc, None)
        centers = {(round(left + p['x'] * (right - left), 6), round(top - p['y'] * (top - bottom), 6))
                   for p in group['holes']}
        self.assertEqual(centers, {(66, 0), (0, 66), (-66, 0), (0, -66)})

    def test_diametric_pair_with_other_sizes_and_datum_inside_rim(self):
        self.note.dxf.text = 'G32  2 孔'
        for hole in self.holes[1::2]:
            hole.dxf.radius = 4
        self.space.add_circle((0, 66), 1)
        self.space.add_text('B', height=4).set_placement((35, 43))
        group, = self.groups()
        self.assertEqual(group['group'], 'G32')
        first, second = group['holes']
        self.assertAlmostEqual(first['y'], second['y'])
        self.assertNotEqual(first['x'], second['x'])

    def test_group_note_must_be_explicit_adjacent_and_visible(self):
        for text in ('G1', '4 孔', 'G04 4 孔', 'G0 4 孔', 'G1000 4 孔', 'G1 4 孔，分度圆 Ø132', 'G1  2 孔'):
            with self.subTest(text=text):
                self.note.dxf.text = text
                self.assertEqual(self.groups(), [])
        self.note.dxf.text = 'G1 4孔'
        self.note.set_placement((105, 40))
        self.assertEqual(self.groups(), [])
        self.note.set_placement((105, 7.5))
        self.note.dxf.invisible = 1
        self.assertEqual(self.groups(), [])
        self.note.dxf.invisible = 0
        self.assertEqual(self.groups()[0]['group'], 'G1')
        self.space.add_text('G2 4 孔', height=5).set_placement((105, 7.5))
        self.assertEqual(self.groups(), [])

    def test_missing_disconnected_reversed_or_ambiguous_leader(self):
        self.leader.dxf.has_arrowhead = 0
        self.assertEqual(self.groups(), [])
        self.leader.dxf.has_arrowhead = 1
        self.leader.dxf.invisible = 1
        self.assertEqual(self.groups(), [])
        self.space.delete_entity(self.leader)
        self.assertEqual(self.groups(), [])
        for points in ([(68, 0), (102, 0)], [(66, 0), (105, 0)], [(105, 0), (68, 0)],
                       [(68, 0), (68, 0), (105, 0)], [(68, 0), (165, 0)]):
            with self.subTest(points=points):
                leader = self.space.add_leader(points)
                self.assertEqual(self.groups(), [])
                self.space.delete_entity(leader)
        self.space.add_leader([(68, 0), (105, 0)])
        self.space.add_leader([(0, 68), (100, 0), (105, 0)])
        self.assertEqual(self.groups(), [])

    def test_broken_ring_wrong_diameter_and_extra_same_size_hole(self):
        self.holes[2].dxf.invisible = 1
        self.assertEqual(self.groups(), [])
        self.holes[2].dxf.invisible = 0
        self.holes[2].dxf.radius = 3
        self.assertEqual(self.groups(), [])
        self.holes[2].dxf.radius = 2
        self.holes[2].dxf.center = (-65, 6)
        self.assertEqual(self.groups(), [])
        self.holes[2].dxf.center = (-66, 0)
        self.space.add_circle((39.6, 52.8), 2)
        self.assertEqual(self.groups(), [])

    def test_nested_rotation_and_scale_keep_the_leader_with_its_instance(self):
        doc = ezdxf.new(setup=True)
        block = doc.blocks.new('Flange')
        flange(block, 3)
        inner = doc.blocks.new('Assembly')
        inner.add_blockref(block.name, (7, 9), dxfattribs={'rotation': 90})
        ref = doc.modelspace().add_blockref(inner.name, (200, -87), dxfattribs={'xscale': 2, 'yscale': 2})
        item, = readings(doc)
        group, = position_groups(doc, [item])
        self.assertEqual(len(group['holes']), 3)
        left, bottom, right, top = _page_bounds(doc, None)
        center = ref.matrix44().transform(Vec3(7, 75))
        expected = (center.x - left) / (right - left), (top - center.y) / (top - bottom)
        self.assertTrue(any(abs(p['x'] - expected[0]) < 1e-9 and abs(p['y'] - expected[1]) < 1e-9
                            for p in group['holes']))

    def test_hole_and_group_number_limits(self):
        for count in (1, 2, 64, 65):
            with self.subTest(count=count):
                doc = ezdxf.new(setup=True)
                flange(doc.modelspace(), count, 'G999')
                groups = position_groups(doc, readings(doc))
                if count in (2, 64):
                    self.assertEqual(groups[0]['group'], 'G999')
                    self.assertEqual(len(groups[0]['holes']), count)
                else:
                    self.assertEqual(groups, [])

    def test_at_most_32_valid_frames_in_original_item_order(self):
        doc = ezdxf.new(setup=True)
        block = doc.blocks.new('Flange')
        flange(block)
        for index in range(33):
            doc.modelspace().add_blockref(block.name, (index * 300, 0))
        items = readings(doc)[::-1]
        self.assertEqual(len(items), 33)
        groups = position_groups(doc, items)
        self.assertEqual([g['x'] for g in groups], [item['x'] for item in items[:32]])


class PrecisionBalloonTests(unittest.TestCase):
    def setUp(self):
        self.doc = ezdxf.new(setup=True, units=4)
        self.doc.styles.new('CADSymbols')
        self.space = self.doc.modelspace()

    def inspect(self):
        with TemporaryDirectory() as folder:
            path = Path(folder) / 'source.dxf'
            self.doc.saveas(path)
            return precision.inspect_files(path)

    def test_single_review_and_frame_pass_match_nested_balloon_groups(self):
        block = self.doc.blocks.new('Flange')
        flange(block, 2, 'G19')
        assembly = self.doc.blocks.new('Assembly')
        assembly.add_blockref(block.name, (7, 9), dxfattribs={'rotation': 90})
        self.space.add_blockref(assembly.name, (200, -87), dxfattribs={'xscale': 2, 'yscale': 2})
        expected = position_groups(self.doc, readings(self.doc))
        self.assertEqual(len(expected[0]['holes']), 2)
        with (
            patch.object(precision, 'precision_review', wraps=precision.precision_review) as review,
            patch('cad_dxf_dimension_candidates.precision_review') as repeated,
            patch('cad_dxf_dimension_candidates._page_bounds', wraps=_page_bounds) as bounds,
            patch('cad_dxf_dimension_frames.dimension_frames', wraps=dimension_frames) as frames,
            patch('cad_source_dxf_position._paper_transforms') as traversal,
        ):
            report = self.inspect()
        review.assert_called_once()
        repeated.assert_not_called()
        traversal.assert_not_called()
        bounds.assert_called_once()
        self.assertEqual(frames.call_count, 3)
        self.assertIs(report['hasBalloonReadings'], True)
        self.assertEqual(report['positionGroups'], expected)
        self.assertNotIn('candidates', report)

    def test_table_and_inline_tolerance_without_native_dimensions(self):
        from test_cad_dxf_dimension_candidates import table

        table(self.space)
        report = self.inspect()
        self.assertEqual(report['dimensions'], [])
        self.assertIs(report['hasBalloonReadings'], True)
        self.assertNotIn('positionGroups', report)
        self.space.delete_all_entities()
        self.space.add_text('Ø40±0.020 mm', height=3).set_placement((10, 5))
        self.assertIs(self.inspect()['hasBalloonReadings'], True)

    def test_geometry_dn_hidden_text_and_notes_do_not_enable_balloons(self):
        self.space.add_circle((0, 0), 5)
        with patch('cad_dxf_dimension_candidates._page_bounds') as bounds:
            self.assertNotIn('hasBalloonReadings', self.inspect())
        bounds.assert_not_called()
        self.space.add_text('DN 80').set_placement((10, 10))
        self.space.add_text('备注 Ø8').set_placement((10, 20))
        self.space.add_text('Ø12', dxfattribs={'invisible': 1}).set_placement((10, 30))
        report = self.inspect()
        self.assertNotIn('hasBalloonReadings', report)
        self.assertNotIn('positionGroups', report)

    def test_readable_frame_without_leader_does_not_claim_holes(self):
        _, leader, _ = flange(self.space)
        self.space.delete_entity(leader)
        report = self.inspect()
        self.assertIs(report['hasBalloonReadings'], True)
        self.assertNotIn('positionGroups', report)

    def test_incomplete_walk_and_failed_optional_scan_preserve_precision(self):
        flange(self.space)
        with patch('cad_dxf_dimension_candidates.dimension_candidates', side_effect=ValueError):
            report = self.inspect()
        self.assertFalse(report['incomplete'])
        self.assertNotIn('hasBalloonReadings', report)
        self.assertNotIn('positionGroups', report)
        block = self.doc.blocks.new('Array')
        self.space.add_blockref(block.name, (0, 0), dxfattribs={'column_count': 2, 'column_spacing': 20})
        with patch('cad_dxf_dimension_candidates.dimension_candidates') as candidates:
            report = self.inspect()
        candidates.assert_not_called()
        self.assertTrue(report['incomplete'])
        self.assertNotIn('hasBalloonReadings', report)
        self.assertNotIn('positionGroups', report)
