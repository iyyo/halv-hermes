"""任意角度成套视图的轴、实例授权及原始尺寸回归。"""

import unittest

from ezdxf.math import Vec3
from ezdxf.xclip import XClip

from cad_dwg_precision import precision_review
from cad_external_transform import orthogonal_ref, planar_ref
from cad_precision_callouts import scan_callouts
from cad_precision_source_circle import source_circles
from cad_precision_source_linear import source_linear
from test_cad_external_viewport import round_trip
from test_cad_section import tool
import test_cad_precision_rotated_sources as fixture


class PlanarProjectionTests(unittest.TestCase):
    def setUp(self):
        self.part = fixture.RotatedSourceTests()
        self.part.setUp()
        self.doc = self.part.doc
        self.root = self.part.root
        self.root.dxf.rotation = -32.7

    def add_sources(self):
        part = self.part
        model = part.model
        transform = self.root.matrix44().transform
        scale = self.root.dxf.xscale
        angle = self.root.dxf.rotation
        model.add_diameter_dim(center=transform((45, 20)), radius=4 * scale, angle=angle)
        model.add_linear_dim(base=transform((45, -60)), p1=transform((41, -78)),
                             p2=transform((49, -70)), angle=angle)
        part.parent.add_radius_dim(center=(45, 20), radius=4, angle=30)
        part.parent.add_linear_dim(base=(45, 35), p1=(41, 20), p2=(49, 20))
        model.add_leader([transform((49, 20)), transform((60, 30))])
        part.parent.add_leader([(49, 20), (60, 30)])

    def test_local_axes_and_model_angles(self):
        side = self.doc.blocks.new('second')
        for y in (-45, 45):
            side.add_line((0, y), (12, y))
        for y in (-28, 28):
            side.add_line((12, y), (18, y))
        self.part.parent.add_blockref('second', (110, 20))
        for angle in (-32.7, 22.125, 137, 390.1):
            with self.subTest(angle=angle):
                self.root.dxf.rotation = angle
                self.assertTrue(planar_ref(self.doc, self.part.face_path[:1]))
                self.assertFalse(orthogonal_ref(self.doc, self.part.face_path[:1]))
                match = precision_review(self.doc)['viewMatches'][0]
                self.assertEqual(match['blockTransform'], {'rotation': round(angle % 360, 10), 'scale': 1})
                self.assertEqual([(p['axis'], p['axisAngle']) for p in match['projections']],
                                 [('x', round(angle % 180, 10)), ('y', round((angle + 90) % 180, 10))])
        self.root.dxf.rotation = 270
        first, second = precision_review(self.doc)['viewMatches'][0]['projections']
        self.assertEqual((first['axis'], second['axis']), ('y', 'x'))
        self.assertNotIn('axisAngle', first)
        self.assertNotIn('axisAngle', second)

    def test_scaled_sources_and_legacy_path_arguments(self):
        self.root.dxf.xscale = self.root.dxf.yscale = 1.5
        self.add_sources()
        report = precision_review(self.doc)
        self.assertFalse(report.get('viewMatchesIncomplete'))
        self.assertEqual([r['diameter'] for r in report['viewMatches']], [90, 56, 8])
        self.assertEqual(report['viewMatches'][0]['blockTransform'], {'rotation': 327.3, 'scale': 1.5})
        rows = report['dimensions']
        self.assertEqual([r['sourceCircle']['value'] for r in rows if 'sourceCircle' in r], [4, 8, 8])
        edge, = [r['sourceEdges'] for r in rows if 'sourceEdges' in r]
        self.assertEqual(edge['segments'], [4, 2])
        self.assertEqual(edge['value'], 8)
        self.assertEqual([r['sourceCircle']['insertPath'] for r in report['callouts']],
                         [list(self.part.face_path)] * 2)
        for paths in (self.part.paired, {self.part.face_path[:1]}):
            args = self.doc, report['inserts'], rows, paths, paths
            self.assertFalse(source_circles(*args))
            self.assertFalse(source_linear(*args))
            self.assertFalse(scan_callouts(self.doc, report['inserts'], paths, paths)[0])
        self.part.back.dxf.rotation = .01
        self.assert_unpaired()

    def assert_unpaired(self):
        report = precision_review(self.doc)
        self.assertFalse(report.get('viewMatchesIncomplete'))
        self.assertFalse(report['viewMatches'])
        self.assertFalse(report['callouts'])
        self.assertFalse(any('sourceCircle' in r or 'sourceEdges' in r for r in report['dimensions']))

    def test_cancelled_rotation_still_needs_pair(self):
        part = self.part
        self.root.dxf.rotation = 30
        part.front.dxf.rotation = part.back.dxf.rotation = -30
        part.back.dxf.insert = Vec3(10, 20) + Vec3(0, -100).rotate_deg(-30)
        part.model.add_radius_dim(center=(135, 200), radius=4, angle=0)
        part.model.add_leader([(139, 200), (150, 210)])
        report = precision_review(self.doc)
        self.assertNotIn('blockTransform', report['viewMatches'][0])
        self.assertEqual(report['dimensions'][0]['sourceCircle']['value'], 4)
        self.assertEqual(len(report['callouts']), 1)
        part.parent.delete_entity(part.back)
        self.assert_unpaired()

    def test_invalid_layers_cannot_cancel(self):
        self.add_sources()
        for key, outer, inner in [('xscale', -1, -1), ('xscale', 2, .5), ('zscale', -1, -1),
                                  ('extrusion', (0, 1, 1), (0, 0, 1)), ('invisible', 1, 0)]:
            with self.subTest(key=key):
                for ref, value in ((self.root, outer), (self.part.front, inner), (self.part.back, inner)):
                    setattr(ref.dxf, key, value)
                self.assert_unpaired()
                for ref in (self.root, self.part.front, self.part.back):
                    ref.dxf.discard(key)
        XClip(self.root).set_block_clipping_path([(-10, -10), (10, 10)])
        self.assert_unpaired()

    def test_enlarged_copy_and_unpaired_sibling_are_not_sources(self):
        part = self.part
        copy = part.model.add_blockref('assembly', (600, 0),
                                       dxfattribs={'rotation': 22, 'xscale': 2, 'yscale': 2})
        sibling = part.parent.add_blockref('face', (500, 20))
        part.parent.add_blockref('side', (750, -80))
        for ref, scale in [(copy, 2), (sibling, 1)]:
            matrix = ref.matrix44()
            point = (45, 20)
            if ref is sibling:
                matrix = matrix @ self.root.matrix44()
                point = (40, 6)
            center = matrix.transform(point)
            part.model.add_radius_dim(center=center, radius=4 * scale, angle=0)
            part.model.add_leader([center + Vec3(4 * scale, 0), center + Vec3(15, 10)])
        report = precision_review(self.doc)
        self.assertEqual(len(report['viewMatches']), 3)
        self.assertFalse(report['callouts'])
        self.assertTrue(all('sourceCircle' not in row for row in report['dimensions']))

    def test_rotated_ancestor_and_plain_child_do_not_inherit_authorization(self):
        part = self.part
        part.parent.add_circle((90, 20), 3)
        child = self.doc.blocks.new('extra')
        child.add_circle((0, 0), 3)
        part.parent.add_blockref('extra', (100, 20))
        for x in (90, 100):
            center = self.root.matrix44().transform((x, 20))
            part.model.add_radius_dim(center=center, radius=3, angle=0)
            part.model.add_leader([center + Vec3(3, 0), center + Vec3(8, 10)])
        report = precision_review(self.doc)
        self.assertEqual(len(report['viewMatches']), 3)
        self.assertFalse(report['callouts'])
        self.assertTrue(all('sourceCircle' not in row for row in report['dimensions']))

    @unittest.skipUnless(tool('dxf2dwg') and tool('dwgread'), '需要 LibreDWG')
    def test_dwg_round_trip(self):
        self.root.dxf.xscale = self.root.dxf.yscale = 1.5
        self.add_sources()
        before = precision_review(self.doc)
        after = precision_review(round_trip(self.doc))
        self.assertEqual(after['viewMatches'], before['viewMatches'])
        self.assertEqual(after['callouts'], before['callouts'])
        self.assertFalse(after.get('viewMatchesIncomplete'))
