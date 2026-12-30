"""跨块径向尺寸只认定义点唯一命中的下级圆实例。"""

import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import ezdxf
from ezdxf.xclip import XClip

from cad_dwg_precision import inspect_files, precision_review
from deliver_drawing import run
from test_cad_section import tool


class SourceCircleTests(unittest.TestCase):
    def setUp(self):
        self.doc = ezdxf.new('R2000', setup=True)
        self.model = self.doc.modelspace()
        self.face = self.doc.blocks.new('face', base_point=(10, 20))
        self.circle = self.face.add_circle((45, 20), 4)
        self.parent = self.doc.blocks.new('assembly')
        self.child = self.parent.add_blockref('face', (15, 10))
        self.root = self.model.add_blockref('assembly', (100, 40))
        self.path = [self.root.dxf.handle, self.child.dxf.handle]

    def diameter(self):
        return self.model.add_diameter_dim(center=(150, 50), radius=4, angle=45).dimension

    def rows(self):
        return precision_review(self.doc)['dimensions']

    def check_source(self, row, dim, path, value):
        self.assertEqual(row['handle'], dim.dxf.handle)
        self.assertEqual(row['circles'], [])
        self.assertEqual(row['sourceCircle'], {
            'insertPath': path, 'handle': self.circle.dxf.handle, 'value': value,
        })

    def test_model_diameter_and_ancestor_radius_distinct_instances(self):
        model_dim = self.diameter()
        self.face.add_circle((45, 30), 4)
        self.face.add_circle((45, 20), 7)
        radius = self.parent.add_radius_dim(center=(50, 10), radius=4, angle=30).dimension
        second = self.model.add_blockref('assembly', (200, 40))
        first_row, model_row, second_row = self.rows()
        self.assertEqual(model_row['insertPath'], [])
        self.check_source(model_row, model_dim, self.path, 8)
        for row, ref in [(first_row, self.root), (second_row, second)]:
            self.assertEqual(row['insertPath'], [ref.dxf.handle])
            self.check_source(row, radius, [ref.dxf.handle, self.child.dxf.handle], 4)

    def test_direct_evidence_preserved_and_blocks_cross_link(self):
        self.diameter()
        direct = self.model.add_circle((150, 50), 4)
        row, = self.rows()
        self.assertEqual(row['circles'], [{'handle': direct.dxf.handle, 'value': 8}])
        self.assertNotIn('sourceCircle', row)

    def test_coincident_insertions_and_duplicate_circles_are_ambiguous(self):
        self.diameter()
        duplicate = self.model.add_blockref('assembly', (100, 40))
        self.assertNotIn('sourceCircle', self.rows()[0])
        duplicate.dxf.invisible = 1
        self.assertNotIn('sourceCircle', self.rows()[0])
        self.model.delete_entity(duplicate)
        self.face.add_circle((45, 20), 4)
        self.assertNotIn('sourceCircle', self.rows()[0])

    def test_sibling_and_ancestor_geometry_cannot_supply_descendant(self):
        other = self.doc.blocks.new('other')
        other.add_radius_dim(center=(150, 50), radius=4, angle=0)
        self.model.add_blockref('other', (0, 0))
        self.assertNotIn('sourceCircle', self.rows()[0])
        self.parent.add_radius_dim(center=(50, 10), radius=4, angle=0)
        self.model.add_circle((150, 50), 4)
        for row in self.rows():
            self.assertNotIn('sourceCircle', row)

    def test_value_alone_or_different_plane_does_not_link(self):
        self.model.add_radius_dim(center=(150.01, 50), radius=4, angle=0, text='R4')
        self.model.add_diameter_dim(center=(150, 50), radius=5, angle=0, text='Ø8')
        linear = self.model.add_linear_dim(base=(150, 65), p1=(146, 50), p2=(154, 50))
        offset, wrong_radius, diameter = self.rows()
        self.assertNotIn('sourceCircle', offset)
        self.assertNotIn('sourceCircle', wrong_radius)
        self.check_source(diameter, linear.dimension, self.path, 8)
        self.diameter()
        self.circle.dxf.center = (45, 20, 1)
        self.assertTrue(all('sourceCircle' not in row for row in self.rows()))

    def test_dashed_circle_disqualifies_radius_and_diameter_but_still_counts(self):
        self.diameter()
        self.parent.add_radius_dim(center=(50, 10), radius=4, angle=30)
        self.doc.layers.add('aux', linetype='DASHED')
        self.circle.dxf.layer = 'aux'
        self.assertTrue(all('sourceCircle' not in row for row in self.rows()))
        self.circle.dxf.linetype = 'CONTINUOUS'
        self.assertEqual([row['sourceCircle']['value'] for row in self.rows()], [4, 8])
        self.face.add_circle((45, 20), 4, dxfattribs={'linetype': 'DASHED'})
        self.assertTrue(all('sourceCircle' not in row for row in self.rows()))

    def test_hidden_layer_entity_and_clipped_path(self):
        dim = self.diameter()
        layer = self.doc.layers.add('hidden')
        layer.off()
        for entity in (dim, self.root, self.child, self.circle):
            with self.subTest(handle=entity.dxf.handle):
                entity.dxf.layer = 'hidden'
                self.assertNotIn('sourceCircle', self.rows()[0])
                entity.dxf.layer = '0'
                entity.dxf.invisible = 1
                self.assertNotIn('sourceCircle', self.rows()[0])
                entity.dxf.invisible = 0
        for ref in (self.child, self.root):
            clip = XClip(ref)
            clip.set_block_clipping_path([(-100, -100), (100, 100)])
            self.assertNotIn('sourceCircle', self.rows()[0])
            clip.disable_clipping()
            self.assertIn('sourceCircle', self.rows()[0])

    def test_transforms_cannot_cancel_or_act_as_sources(self):
        self.diameter()
        self.root.dxf.rotation = 90
        self.child.dxf.rotation = -90
        self.child.dxf.insert = (10, -15)
        self.assertNotIn('sourceCircle', self.rows()[0])
        self.root.dxf.rotation = self.child.dxf.rotation = 0
        self.child.dxf.insert = (15, 10)
        self.child.dxf.zscale = 2
        self.assertNotIn('sourceCircle', self.rows()[0])
        self.child.dxf.zscale = 1
        self.root.dxf.xscale = 2
        self.child.dxf.xscale = .5
        self.child.dxf.insert = (7.5, 10)
        self.assertNotIn('sourceCircle', self.rows()[0])

    def test_scaled_coincident_copy_blocks_unique_result(self):
        self.diameter()
        other = self.doc.blocks.new('small')
        other.add_circle((0, 0), 2)
        self.model.add_blockref('small', (150, 50), dxfattribs={'xscale': 2, 'yscale': 2})
        self.assertNotIn('sourceCircle', self.rows()[0])

    def test_partial_walk_never_claims_uniqueness(self):
        self.diameter()
        self.parent.add_blockref('assembly', (0, 0))
        report = precision_review(self.doc)
        self.assertTrue(report['incomplete'])
        self.assertNotIn('sourceCircle', report['dimensions'][0])

    def test_instance_limit_and_exception_preserve_review_and_flag_views(self):
        self.diameter()
        self.model.add_blockref('assembly', (200, 40))
        with patch('cad_precision_source_circle.MAX_CIRCLE_INSTANCES', 2):
            self.assertIn('sourceCircle', self.rows()[0])
        for failure in (patch('cad_precision_source_circle.MAX_CIRCLE_INSTANCES', 1),
                        patch('cad_dwg_precision.source_circles', side_effect=ValueError('坏圆'))):
            with failure:
                report = precision_review(self.doc)
                self.assertFalse(report['incomplete'])
                self.assertTrue(report['viewMatchesIncomplete'])
                self.assertNotIn('sourceCircle', report['dimensions'][0])
                self.assertAlmostEqual(report['dimensions'][0]['definitionMeasurement'], 8)

    @unittest.skipUnless(tool('dxf2dwg') and tool('dwgread'), '需要 LibreDWG')
    def test_dwg_roundtrip(self):
        diameter = self.model.add_diameter_dim(center=(150, 50), radius=4, angle=45)
        radius = self.parent.add_radius_dim(center=(50, 10), radius=4, angle=90)
        for dim in (diameter, radius):
            dim.render()
        with TemporaryDirectory() as temp, patch.dict(os.environ, HALV_CAD_DWGREAD=tool('dwgread')):
            dxf = Path(temp) / 'source.dxf'
            dwg = Path(temp) / 'source.dwg'
            self.doc.saveas(dxf)
            run(tool('dxf2dwg'), '--as', 'r2000', '-o', str(dwg), str(dxf))
            rows = inspect_files(dwg)['dimensions']
        by_handle = {row['handle']: row for row in rows}
        for dim, value in [(diameter.dimension, 8), (radius.dimension, 4)]:
            self.check_source(by_handle[dim.dxf.handle], dim, self.path, value)


if __name__ == '__main__':
    unittest.main()
