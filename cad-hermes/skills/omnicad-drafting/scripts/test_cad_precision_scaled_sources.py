"""跨块尺寸在模型空间关联，结果仍使用目标块内的原始尺寸。"""

import unittest

from ezdxf.xclip import XClip

from cad_dwg_precision import precision_review
from cad_precision_source_circle import source_circles
from cad_precision_source_linear import source_linear
import test_cad_precision_rotated_sources as rotated


class ScaledSourceTests(unittest.TestCase):
    def setUp(self):
        fixture = rotated.RotatedSourceTests()
        fixture.setUp()
        self.part = fixture
        self.doc = fixture.doc
        self.paths = fixture.paired
        fixture.root.dxf.xscale = fixture.root.dxf.yscale = 3
        fixture.root.dxf.zscale = 2
        for ref in (fixture.front, fixture.back):
            ref.dxf.xscale = ref.dxf.yscale = .5

    def dimensions(self):
        # 祖先中的半径为 2，组合比例 1.5，模型中的半径为 6，源圆半径为 4。
        parent, model = self.part.parent, self.part.model
        radius = parent.add_radius_dim(center=(27.5, 20), radius=2, angle=30)
        diameter = model.add_diameter_dim(center=(100, 252.5), radius=6, angle=45)
        local = parent.add_linear_dim(base=(30, 30), p1=(25.5, 20), p2=(29.5, 20))
        vertical = model.add_linear_dim(base=(120, 250), p1=(100, 246.5), p2=(100, 258.5), angle=90)
        width = parent.add_linear_dim(base=(30, -60), p1=(25.5, -79), p2=(29.5, -75))
        reverse = model.add_linear_dim(base=(410, 250), p1=(385, 258.5), p2=(397, 246.5), angle=90)
        return [item.dimension.dxf.handle for item in (radius, diameter, local, vertical, width, reverse)]

    def sources(self, scaled_paths, rotated_paths=None):
        report = precision_review(self.doc)
        args = self.doc, report['inserts'], report['dimensions'], rotated_paths, scaled_paths
        result = {row['handle']: source for row, source in source_circles(*args)}
        for row, key, source in source_linear(*args):
            self.assertEqual(key, 'sourceEdges' if 'handles' in source else 'sourceCircle')
            result[row['handle']] = source
        return result

    def test_nested_scales_rotation_and_offsets_return_local_values(self):
        radius, diameter, local, vertical, width, reverse = self.dimensions()
        result = self.sources(self.paths)
        circle = {'insertPath': list(self.part.face_path), 'handle': self.part.hole.dxf.handle, 'value': 8}
        self.assertEqual(result[radius], {**circle, 'value': 4})
        for handle in (diameter, local, vertical):
            self.assertEqual(result[handle], circle)
        for handle, segments in ((width, [4, 2]), (reverse, [2, 4])):
            self.assertEqual(result[handle], {'insertPath': list(self.part.side_path),
                                             'handles': [self.part.poly.dxf.handle] * 2,
                                             'segments': segments, 'value': 8})

    def test_review_grants_scaled_paths_only_with_matching_projection(self):
        handles = self.dimensions()
        report = precision_review(self.doc)
        self.assertFalse(report.get('viewMatchesIncomplete'))
        values = {row['handle']: (row.get('sourceCircle') or row.get('sourceEdges'))['value']
                  for row in report['dimensions']}
        self.assertEqual(values, dict(zip(handles, (4, 8, 8, 8, 8, 8))))
        self.part.parent.delete_entity(self.part.back)
        report = precision_review(self.doc)
        self.assertFalse(report.get('viewMatchesIncomplete'))
        self.assertFalse(report['viewMatches'])
        self.assertTrue(all('sourceCircle' not in row and 'sourceEdges' not in row
                            for row in report['dimensions']))

    def test_only_scaled_full_path_authorizes_each_target(self):
        handles = self.dimensions()
        for paths in (None, set(), {self.part.face_path[:1]}, {self.part.side_path[1:]}):
            self.assertFalse(self.sources(paths, self.paths))
        self.assertEqual(set(self.sources({self.part.face_path})), set(handles[:4]))
        self.assertEqual(set(self.sources({self.part.side_path})), set(handles[4:]))

    def test_shrunk_unrotated_assembly_and_wrong_local_size(self):
        root = self.part.root
        root.dxf.rotation = 0
        root.dxf.xscale = root.dxf.yscale = .5
        model = self.part.model
        radius = model.add_radius_dim(center=(108.75, 200), radius=1, angle=0)
        model.add_radius_dim(center=(108.75, 200), radius=4, angle=0)
        model.add_linear_dim(base=(110, 210), p1=(104.75, 200), p2=(112.75, 200))
        width = model.add_linear_dim(base=(110, 160), p1=(107.75, 151), p2=(109.75, 152))
        result = self.sources(self.paths)
        self.assertEqual({key: source['value'] for key, source in result.items()},
                         {radius.dimension.dxf.handle: 4, width.dimension.dxf.handle: 8})

    def test_unapproved_coincident_geometry_still_prevents_assignment(self):
        self.dimensions()
        other = self.doc.blocks.new('duplicate')
        other.add_circle((0, 0), 3)
        for y in (-3, 3):
            other.add_line((141, y), (150, y))
        self.part.model.add_blockref(other.name, (100, 252.5),
                                     dxfattribs={'xscale': 2, 'yscale': 2, 'invisible': 1})
        self.assertFalse(self.sources(self.paths))

    def test_ineligible_transform_or_clip_at_any_level(self):
        self.dimensions()
        root = self.part.root
        for field, value in [('rotation', 45), ('xscale', -3), ('yscale', 2), ('zscale', -1), ('invisible', 1)]:
            with self.subTest(field=field):
                previous = getattr(root.dxf, field)
                setattr(root.dxf, field, value)
                self.assertFalse(self.sources(self.paths))
                setattr(root.dxf, field, previous)
        XClip(root).set_block_clipping_path([(-50, -50), (50, 50)])
        self.assertFalse(self.sources(self.paths))

    def test_cancelled_non_uniform_scaling_is_not_authorized(self):
        self.part.root.dxf.xscale = 6
        self.part.front.dxf.xscale = .25
        self.part.back.dxf.xscale = .25
        self.part.model.add_diameter_dim(center=(100, 252.5), radius=6, angle=0)
        self.part.model.add_linear_dim(base=(410, 250), p1=(385, 258.5), p2=(397, 246.5), angle=90)
        self.assertFalse(self.sources(self.paths))


if __name__ == '__main__':
    unittest.main()
