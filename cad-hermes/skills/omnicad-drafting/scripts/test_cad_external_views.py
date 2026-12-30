"""外部原图端视圆与侧视实体边的跨块关联。"""

import os
from pathlib import Path
import unittest
from unittest.mock import patch

import ezdxf
from ezdxf.xclip import XClip

from cad_dwg_precision import inspect_files, precision_review
from test_cad_section import tool


REFERENCE = (Path(__file__).resolve().parents[4] / '.codex' /
             'valve-references-20261227' / 'UC_001_07_04.dwg')
READER = tool('dwgread')


class ExternalViewTests(unittest.TestCase):
    def setUp(self):
        self.doc = ezdxf.new()
        self.end = self.doc.blocks.new('A')
        self.side = self.doc.blocks.new('B')
        model = self.doc.modelspace()
        self.end_ref = model.add_blockref('A', (0, 0))
        self.side_ref = model.add_blockref('B', (0, -100))
        self.outer = self.end.add_circle((0, 0), 45)
        self.step = self.end.add_circle((0, 0), 28)
        self.hole = self.end.add_circle((30, 0), 4)
        self.outer_edges = self.vertical_pair(-45, 45, 0, 12)
        self.step_edges = self.vertical_pair(-28, 28, 12, 18)
        self.hole_edges = self.vertical_pair(26, 34, 0, 12)

    def vertical_pair(self, left, right, bottom, top):
        return [self.side.add_line((x, bottom), (x, top), dxfattribs={'linetype': 'CONTINUOUS'})
                for x in (left, right)]

    def assert_matches(self, expected):
        report = precision_review(self.doc)
        self.assertFalse(report.get('viewMatchesIncomplete'))
        matches = report['viewMatches']
        self.assertCountEqual([row['circleHandle'] for row in matches], expected.keys())
        for row in matches:
            self.assertEqual(row['insertPath'], [self.end_ref.dxf.handle])
            projection, = row['projections']
            self.assertEqual(projection['insertPath'], [self.side_ref.dxf.handle])
            self.assertEqual(projection['axis'], 'x')
            edges = expected[row['circleHandle']]
            self.assertCountEqual(projection['edgeHandles'], [edge.dxf.handle for edge in edges])

    def test_unannotated_through_hole_with_two_concentric_references(self):
        self.assert_matches({
            self.outer.dxf.handle: self.outer_edges,
            self.step.dxf.handle: self.step_edges,
            self.hole.dxf.handle: self.hole_edges,
        })

    def test_closed_polylines_keep_distinct_edge_numbers_and_skip_arc_chords(self):
        for edge in self.hole_edges:
            self.side.delete_entity(edge)
        points = [(26, 0), (34, 0), (34, 12), (26, 12)]
        for create in (self.side.add_lwpolyline, self.side.add_polyline2d):
            with self.subTest(kind=create.__name__):
                poly = create(points, close=True)
                matches = precision_review(self.doc)['viewMatches']
                hole, = [row for row in matches if row['circleHandle'] == self.hole.dxf.handle]
                link, = hole['projections']
                self.assertEqual(link['edgeHandles'], [poly.dxf.handle, poly.dxf.handle])
                self.assertEqual(link['edgeSegments'], [4, 2])
                if poly.dxftype() == 'LWPOLYLINE':
                    poly[1] = (34, 0, 0, 0, 0.5)
                else:
                    poly.vertices[1].dxf.bulge = 0.5
                self.assert_matches({self.outer.dxf.handle: self.outer_edges, self.step.dxf.handle: self.step_edges})
                self.side.delete_entity(poly)

    def test_open_polyline_and_line_preserve_mixed_evidence(self):
        self.side.delete_entity(self.hole_edges[1])
        poly = self.side.add_lwpolyline([(34, 0), (34, 12), (26, 12)])
        matches = precision_review(self.doc)['viewMatches']
        hole, = [row for row in matches if row['circleHandle'] == self.hole.dxf.handle]
        link, = hole['projections']
        self.assertEqual(link['edgeHandles'], [self.hole_edges[0].dxf.handle, poly.dxf.handle])
        self.assertEqual(link['edgeSegments'], [None, 1])

    def test_equal_holes_at_same_projected_x_are_both_ambiguous(self):
        self.end.add_circle((30, 15), 4)
        self.assert_matches({
            self.outer.dxf.handle: self.outer_edges,
            self.step.dxf.handle: self.step_edges,
        })

    def test_one_shared_width_cannot_establish_view_alignment(self):
        for edge in self.step_edges:
            self.side.delete_entity(edge)
        self.assert_matches({})

    def test_rotated_insert_is_unsupported(self):
        self.side_ref.dxf.rotation = 180
        self.assert_matches({})

    def test_short_or_shifted_edges_are_not_through_holes(self):
        for low, high in [(0, 2), (1, 13)]:
            with self.subTest(low=low, high=high):
                for edge in self.hole_edges:
                    x = edge.dxf.start.x
                    edge.dxf.start, edge.dxf.end = (x, high), (x, low)
                self.assert_matches({self.outer.dxf.handle: self.outer_edges,
                                     self.step.dxf.handle: self.step_edges})

    def test_detached_step(self):
        for edge in self.step_edges:
            edge.translate(0, 15, 0)
        self.assert_matches({})

    def test_remote_or_misaligned_side(self):
        for offset in [(0, -1000000), (2.2, -100)]:
            with self.subTest(offset=offset):
                self.side_ref.dxf.insert = offset
                self.assert_matches({})

    def test_stray_line_cannot_bridge_remote_views(self):
        self.side_ref.dxf.insert = (0, -1000)
        self.side.add_line((0, 900), (0, 910), dxfattribs={'linetype': 'CONTINUOUS'})
        self.assert_matches({})

    def test_incomplete_traversal_flags_missing_views(self):
        self.side_ref.dxf.column_count = 2
        self.side_ref.dxf.column_spacing = 120
        report = precision_review(self.doc)
        self.assertTrue(report['incomplete'])
        self.assertTrue(report.get('viewMatchesIncomplete'))
        self.assertEqual(report['viewMatches'], [])

    def test_nonuniform_insert_is_unsupported(self):
        self.side_ref.dxf.yscale = 2
        self.assert_matches({})

    def test_enlargement_keeps_original_diameter_and_instance(self):
        detail = self.doc.modelspace().add_blockref('A', (250, 0), dxfattribs={'xscale': 2, 'yscale': 2})
        matches = precision_review(self.doc)['viewMatches']
        hole, = [row for row in matches if row['circleHandle'] == self.hole.dxf.handle]
        self.assertEqual(hole['diameter'], 8)
        self.assertEqual(hole['enlargements'], [{'insertPath': [detail.dxf.handle], 'scale': 2}])
        self.doc.modelspace().add_blockref('a', (600, 0))
        self.assert_no_enlargements()

    def assert_no_enlargements(self):
        matches = precision_review(self.doc)['viewMatches']
        self.assertEqual(len(matches), 3)
        for row in matches:
            self.assertNotIn('enlargements', row)

    def test_clipped_detail_and_clipped_parent(self):
        model = self.doc.modelspace()
        detail = model.add_blockref('a', (250, 0), dxfattribs={'xscale': 2, 'yscale': 2})
        hole = next(row for row in precision_review(self.doc)['viewMatches']
                    if row['circleHandle'] == self.hole.dxf.handle)
        self.assertEqual(hole['enlargements'][0]['insertPath'], [detail.dxf.handle])
        XClip(detail).set_block_clipping_path([(-10, -10), (10, 10)])
        self.assert_no_enlargements()
        parent = self.doc.blocks.new('parent')
        parent.add_blockref('A', (0, 0))
        ref = model.add_blockref('parent', (450, 0), dxfattribs={'xscale': 2, 'yscale': 2})
        XClip(ref).set_block_clipping_path([(-10, -10), (10, 10)])
        self.assert_no_enlargements()

    def assert_views_incomplete(self):
        report = precision_review(self.doc)
        self.assertFalse(report['incomplete'])
        self.assertTrue(report.get('viewMatchesIncomplete'))
        self.assertEqual(report['viewMatches'], [])

    def test_oversized_duplicate_cannot_make_side_unique(self):
        duplicate = self.doc.blocks.new('duplicate')
        for edge in self.side:
            duplicate.add_entity(edge.copy())
        duplicate.add_point((0, 0))
        self.doc.modelspace().add_blockref('duplicate', (0, -200))
        with patch('cad_external_views.MAX_ENTITIES', 6):
            self.assert_views_incomplete()

    def test_view_and_circle_limits(self):
        with patch('cad_external_views.MAX_VIEWS', 1):
            self.assert_views_incomplete()
        with patch('cad_external_views.MAX_CIRCLES', 2):
            self.assert_views_incomplete()
        self.doc.modelspace().add_blockref('A', (250, 0))
        with patch('cad_external_views.MAX_CIRCLES', 5):
            self.assert_views_incomplete()

    def test_invalid_coordinates(self):
        self.hole_edges[0].dxf.end = (26, float('nan'))
        self.assert_views_incomplete()

    def test_matcher_failure_preserves_dimension_review(self):
        doc = ezdxf.new(setup=True)
        doc.modelspace().add_diameter_dim(center=(0, 0), radius=4, angle=0, text='7').render()
        expected = precision_review(doc)
        self.assertEqual(expected['conflictCount'], 1)
        with patch('cad_dwg_precision.view_matches', side_effect=RuntimeError('bad geometry')):
            self.assertEqual(precision_review(doc), {**expected, 'viewMatchesIncomplete': True})

    def test_hidden_side_and_duplicate_views(self):
        other = self.doc.modelspace().add_blockref('B', (0, -200))
        self.assert_matches({})
        other.dxf.invisible = 1
        self.assertEqual(len(precision_review(self.doc)['viewMatches']), 3)
        self.side_ref.dxf.invisible = 1
        self.assert_matches({})

    @unittest.skipUnless(REFERENCE.is_file() and READER, '需要 RX 原图和 LibreDWG 读取器')
    def test_rx_only_two_central_circles_match_both_side_views(self):
        with patch.dict(os.environ, HALV_CAD_DWGREAD=READER):
            report = inspect_files(REFERENCE)
        self.assertFalse(report.get('viewMatchesIncomplete'))
        matches = report['viewMatches']
        expected = {
            '8B': {'DC': ('y', ['157', '158']), '16A': ('x', ['171', '172'])},
            '90': {'DC': ('y', ['153', '154']), '16A': ('x', ['16D', '16E'])},
        }
        self.assertCountEqual([row['circleHandle'] for row in matches], expected.keys())
        for row in matches:
            self.assertEqual(row['insertPath'], ['7E'])
            views = expected[row['circleHandle']]
            self.assertCountEqual([p['insertPath'] for p in row['projections']], [[key] for key in views])
            for projection in row['projections']:
                side, = projection['insertPath']
                axis, edges = views[side]
                self.assertEqual(projection['axis'], axis)
                self.assertCountEqual(projection['edgeHandles'], edges)


if __name__ == '__main__':
    unittest.main()
