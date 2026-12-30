"""模型及祖先线性标注按定义点定位唯一的图块直径或边对。"""

import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import ezdxf
from ezdxf.xclip import XClip

from cad_dwg_precision import inspect_files, precision_review
from cad_precision_title import TitleScan
from deliver_drawing import run
from test_cad_section import tool


class LinearSourceTests(unittest.TestCase):
    def setUp(self):
        self.doc = ezdxf.new('R2000', setup=True)
        self.model = self.doc.modelspace()
        self.face = self.doc.blocks.new('part', base_point=(10, 20))
        self.parent = self.doc.blocks.new('assembly')
        self.child = self.parent.add_blockref('part', (20, 30))
        self.root = self.model.add_blockref('assembly', (100, 50))
        self.path = [self.root.dxf.handle, self.child.dxf.handle]

    def lines(self):
        return [self.face.add_line((x, 15), (x, 25)) for x in (6, 14)]

    def dimension(self, p1=(116, 80), p2=(124, 80), angle=0):
        return self.model.add_linear_dim(base=(120, 95), p1=p1, p2=p2, angle=angle)

    def rows(self):
        report = precision_review(self.doc)
        self.assertFalse(report.get('viewMatchesIncomplete'))
        return report['dimensions']

    def assert_unlinked(self):
        rows = self.rows()
        self.assertTrue(rows)
        for row in rows:
            self.assertNotIn('sourceEdges', row)
            self.assertNotIn('sourceCircle', row)

    def test_linear_diameter_axis_and_repeated_ancestor(self):
        circle = self.face.add_circle((10, 20), 5)
        self.face.add_circle((20, 20), 5)
        self.face.add_circle((10, 20), 3)
        dim = self.parent.add_linear_dim(base=(30, 30), p1=(20, 35), p2=(20, 25), angle=90)
        other = self.model.add_blockref('assembly', (200, 50))
        rows = self.rows()
        self.assertEqual(len(rows), 2)
        for row, root in zip(rows, (self.root, other)):
            self.assertEqual(row['handle'], dim.dimension.dxf.handle)
            self.assertEqual(row['insertPath'], [root.dxf.handle])
            self.assertEqual(row['sourceCircle'], {
                'insertPath': [root.dxf.handle, self.child.dxf.handle], 'handle': circle.dxf.handle, 'value': 10})
            self.assertNotIn('sourceEdges', row)

    def test_off_axis_diameter_chord_and_equal_value_do_not_match(self):
        self.face.add_circle((10, 20), 5)
        self.dimension((117, 76), (123, 84))
        self.dimension((117, 84), (123, 84))
        self.dimension((115, 81), (125, 81))
        self.dimension((115, 80, 1), (125, 80, 1))
        self.assert_unlinked()

    def test_diameter_and_tangent_pair_are_ambiguous(self):
        self.face.add_circle((10, 20), 4)
        self.lines()
        self.dimension()
        self.assert_unlinked()

    def test_reverse_order_and_offset_points_on_finite_edges(self):
        left, right = self.lines()
        self.dimension((124, 75), (116, 84))
        row, = self.rows()
        self.assertIsNone(row['linearEdges'])
        self.assertEqual(row['insertPath'], [])
        self.assertEqual(row['sourceEdges'], {
            'insertPath': self.path, 'handles': [right.dxf.handle, left.dxf.handle], 'value': 8})

    def test_oblique_axis_perpendicular_edges(self):
        for x, y in [(7, 16), (13, 24)]:
            self.face.add_line((x - 4, y + 3), (x + 4, y - 3))
        self.dimension((117, 76), (123, 84), 53.13010235415598)
        row, = self.rows()
        self.assertAlmostEqual(row['sourceEdges']['value'], 10)

    def test_closed_polyline_segment_ids_and_mixed_edge_types(self):
        shape = [(6, 15), (14, 15), (14, 25), (6, 25)]
        self.dimension()
        for add in (self.face.add_lwpolyline, self.face.add_polyline2d):
            poly = add(shape, close=True)
            row, = self.rows()
            self.assertEqual(row['sourceEdges'], {
                'insertPath': self.path, 'handles': [poly.dxf.handle] * 2, 'segments': [4, 2], 'value': 8})
            self.face.delete_entity(poly)
        first = self.face.add_line((6, 15), (6, 25))
        second = self.face.add_lwpolyline(shape[:3])
        row, = self.rows()
        self.assertEqual(row['sourceEdges'], {
            'insertPath': self.path, 'handles': [first.dxf.handle, second.dxf.handle],
            'segments': [None, 2], 'value': 8})

    def test_extension_arc_chord_and_skew_edges_do_not_match(self):
        self.dimension()
        self.face.add_line((6, 15), (6, 25))
        self.face.add_line((14, 21), (14, 25))
        self.face.add_line((13, 15), (15, 25))
        self.face.add_lwpolyline([(14, 15, .1), (14, 25, 0)], format='xyb')
        self.assert_unlinked()

    def test_duplicate_edge_direct_line_and_duplicate_instance(self):
        self.lines()
        self.dimension()
        for space, a, b in [(self.model, (116, 75), (116, 85)), (self.face, (6, 15), (6, 25))]:
            duplicate = space.add_line(a, b)
            self.assert_unlinked()
            duplicate.dxf.invisible = 1
            self.assert_unlinked()
            space.delete_entity(duplicate)
        self.model.add_blockref('assembly', (100, 50))
        self.assert_unlinked()

    def test_local_edges_remain_local(self):
        self.lines()
        self.dimension()
        direct = [self.model.add_line((x, 75), (x, 85)) for x in (116, 124)]
        self.assert_unlinked()
        self.assertEqual(self.rows()[0]['linearEdges'], {'handles': [line.dxf.handle for line in direct], 'value': 8})

    def test_cannot_join_separate_blocks_or_use_sibling(self):
        self.face.add_line((6, 15), (6, 25))
        second = self.doc.blocks.new('second')
        second.add_line((124, 75), (124, 85))
        self.model.add_blockref('second', (0, 0))
        self.dimension()
        self.assert_unlinked()
        self.model.delete_entity(self.model.query('DIMENSION')[0])
        self.face.add_line((14, 15), (14, 25))
        second.add_linear_dim(base=(120, 90), p1=(116, 80), p2=(124, 80))
        self.assert_unlinked()

    def test_visibility_clips_and_cancelling_transform(self):
        left, right = self.lines()
        dim = self.dimension().dimension
        layer = self.doc.layers.add('hidden')
        layer.freeze()
        for entity in (self.root, self.child, left, right, dim):
            entity.dxf.layer = 'hidden'
            self.assert_unlinked()
            entity.dxf.layer = '0'
        clip = XClip(self.root)
        clip.set_block_clipping_path([(0, 0), (100, 100)])
        self.assert_unlinked()
        clip.disable_clipping()
        self.root.dxf.xscale = 2
        self.child.dxf.xscale = .5
        self.child.dxf.insert = (10, 30)
        self.assert_unlinked()

    def test_circle_hidden_and_direct_coincidence(self):
        circle = self.face.add_circle((10, 20), 4)
        self.dimension()
        circle.dxf.invisible = 1
        self.assert_unlinked()
        circle.dxf.invisible = 0
        self.model.add_circle((120, 80), 4)
        self.assert_unlinked()

    def test_dashed_diameter_circle_blocks_selection_and_coincident_match(self):
        self.dimension()
        circle = self.face.add_circle((10, 20), 4, dxfattribs={'linetype': 'DASHED'})
        self.assert_unlinked()
        self.face.add_circle((10, 20), 4)
        self.assert_unlinked()
        self.face.delete_entity(circle)
        self.assertEqual(self.rows()[0]['sourceCircle']['value'], 8)

    def test_dashed_line_and_polyline_still_participate_in_ambiguity(self):
        self.dimension()
        self.doc.layers.add('aux', linetype='DASHED')
        left = self.face.add_line((6, 15), (6, 25), dxfattribs={'layer': 'aux'})
        right = self.face.add_lwpolyline([(14, 15), (14, 25)])
        self.assert_unlinked()
        left.dxf.linetype = 'CONTINUOUS'
        right.dxf.linetype = 'DASHED'
        self.assert_unlinked()
        duplicate = self.face.add_line((14, 15), (14, 25))
        self.assert_unlinked()
        self.face.delete_entity(right)
        self.assertEqual(self.rows()[0]['sourceEdges']['handles'], [left.dxf.handle, duplicate.dxf.handle])
        self.face.add_line((6, 15), (6, 25), dxfattribs={'linetype': 'DASHED'})
        self.assert_unlinked()

    def test_edge_instance_limit_counts_each_copy(self):
        self.lines()
        self.dimension()
        self.model.add_blockref('assembly', (200, 50))
        with patch('cad_precision_source_linear.MAX_EDGE_INSTANCES', 3):
            report = precision_review(self.doc)
        self.assertTrue(report['viewMatchesIncomplete'])
        self.assertFalse(report['incomplete'])
        self.assertNotIn('sourceEdges', report['dimensions'][0])

    def test_pdf_targets_include_exact_edge_and_circle_values(self):
        self.lines()
        self.dimension((116, 80), (124.00000004, 80))
        self.face.add_circle((30, 20), 5)
        self.dimension((135, 80), (145.000000006, 80))
        candidates = [{'page': 1, 'value': value, 'text': str(value)} for value in (8, 10)]
        with (patch('cad_dwg_precision._stage', return_value='0' * 64),
              patch('cad_dwg_precision.read_dwg', return_value=self.doc),
              patch.dict(os.environ, HALV_CAD_DWGREAD='reader'),
              patch('cad_pdf_evidence.pdf_evidence', return_value=(candidates, TitleScan())) as lookup):
            rows = inspect_files(Path('part.dwg'), Path('part.pdf'))['dimensions']
        for index, value in enumerate((8, 10)):
            self.assertNotEqual(rows[index]['definitionMeasurement'], value)
            self.assertIn(value, lookup.call_args.args[1])
            self.assertEqual(rows[index]['pdfCandidateIndices'], [index])

    @unittest.skipUnless(tool('dxf2dwg') and tool('dwgread'), '需要 LibreDWG')
    def test_roundtrip_model_circle_and_ancestor_edge_segments(self):
        self.face.add_circle((10, 20), 4)
        self.dimension().render()
        self.face.add_lwpolyline([(20, 15), (32, 15), (32, 25), (20, 25)], close=True)
        self.parent.add_linear_dim(base=(30, 45), p1=(30, 30), p2=(42, 30)).render()
        with TemporaryDirectory() as temp, patch.dict(os.environ, HALV_CAD_DWGREAD=tool('dwgread')):
            dxf = Path(temp) / 'source.dxf'
            dwg = Path(temp) / 'source.dwg'
            self.doc.saveas(dxf)
            run(tool('dxf2dwg'), '--as', 'r2000', '-o', str(dwg), str(dxf))
            rows = inspect_files(dwg)['dimensions']
        ancestor, model = sorted(rows, key=lambda row: len(row['insertPath']), reverse=True)
        self.assertEqual(ancestor['insertPath'], self.path[:1])
        self.assertEqual(ancestor['sourceEdges']['insertPath'], self.path)
        self.assertEqual(ancestor['sourceEdges']['segments'], [4, 2])
        self.assertEqual(ancestor['sourceEdges']['value'], 12)
        self.assertEqual(model['sourceCircle']['insertPath'], self.path)
        self.assertEqual(model['sourceCircle']['value'], 8)


if __name__ == '__main__':
    unittest.main()
