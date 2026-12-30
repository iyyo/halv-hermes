"""成套旋转视图的跨块尺寸，按完整实例路径放行。"""

import unittest

import ezdxf
from ezdxf.xclip import XClip

from cad_dwg_precision import precision_review
from cad_precision_source_circle import _rigid, _translation, source_circles
from cad_precision_source_linear import source_linear


class RotatedSourceTests(unittest.TestCase):
    def setUp(self):
        self.doc = ezdxf.new('R2000', setup=True)
        self.model = self.doc.modelspace()
        self.parent = self.doc.blocks.new('assembly', base_point=(10, 20))
        face = self.doc.blocks.new('face', base_point=(5, 6))
        face.add_circle((5, 6), 45)
        face.add_circle((5, 6), 28)
        self.hole = face.add_circle((40, 6), 4)
        side = self.doc.blocks.new('side')
        for x in (-45, 45):
            side.add_line((x, 0), (x, 12))
        for x in (-28, 28):
            side.add_line((x, 12), (x, 18))
        self.poly = side.add_lwpolyline([(31, 0), (39, 0), (39, 12), (31, 12)], close=True)
        self.front = self.parent.add_blockref('face', (10, 20))
        self.back = self.parent.add_blockref('side', (10, -80))
        self.root = self.model.add_blockref('assembly', (100, 200), dxfattribs={'rotation': 90})
        self.face_path = (self.root.dxf.handle, self.front.dxf.handle)
        self.side_path = (self.root.dxf.handle, self.back.dxf.handle)
        self.paired = {self.face_path, self.side_path}

    def sources(self, paths=None):
        report = precision_review(self.doc)
        args = self.doc, report['inserts'], report['dimensions']
        radial = source_circles(*args, rotated_paths=paths)
        linear = source_linear(*args, rotated_paths=paths)
        return {**{row['handle']: source for row, source in radial},
                **{row['handle']: source for row, _, source in linear}}

    def dimensions(self):
        radius = self.parent.add_radius_dim(center=(45, 20), radius=4, angle=30)
        diameter = self.model.add_diameter_dim(center=(100, 235), radius=4, angle=45)
        local = self.parent.add_linear_dim(base=(45, 35), p1=(41, 20), p2=(49, 20))
        model = self.model.add_linear_dim(base=(120, 235), p1=(100, 231), p2=(100, 239), angle=90)
        width = self.parent.add_linear_dim(base=(45, -60), p1=(41, -78), p2=(49, -70))
        reverse = self.model.add_linear_dim(base=(210, 235), p1=(192, 239), p2=(198, 231), angle=90)
        return [item.dimension.dxf.handle for item in (radius, diameter, local, model, width, reverse)]

    def test_model_and_rotated_ancestor_measurements(self):
        radius, diameter, local, model, width, reverse = self.dimensions()
        self.assertTrue(_rigid(self.doc, self.face_path[:1]))
        self.assertFalse(_translation(self.doc, self.face_path[:1]))
        result = self.sources(self.paired)
        circle = {'insertPath': list(self.face_path), 'handle': self.hole.dxf.handle, 'value': 8}
        self.assertEqual(result[radius], {**circle, 'value': 4})
        for handle in (diameter, local, model):
            self.assertEqual(result[handle], circle)
        for handle, segments in ((width, [4, 2]), (reverse, [2, 4])):
            source = result[handle]
            self.assertEqual(source['insertPath'], list(self.side_path))
            self.assertEqual(source['handles'], [self.poly.dxf.handle] * 2)
            self.assertEqual(source['segments'], segments)
            self.assertAlmostEqual(source['value'], 8)

    def test_only_complete_authorized_paths_can_supply_geometry(self):
        handles = self.dimensions()
        for paths in (None, set(), {self.face_path[:1]}, {self.face_path[1:]}):
            self.assertFalse(self.sources(paths))
        self.assertEqual(set(self.sources({self.face_path})), set(handles[:4]))
        self.assertEqual(set(self.sources({self.side_path})), set(handles[4:]))
        other = self.model.add_blockref('assembly', (500, 200), dxfattribs={'rotation': 90})
        for source in self.sources(self.paired).values():
            self.assertNotIn(other.dxf.handle, source['insertPath'])
        other.dxf.insert = self.root.dxf.insert
        other.dxf.invisible = 1
        self.assertFalse(self.sources(self.paired))

    def test_ancestor_axis_rotates_but_wrong_axis_does_not_link(self):
        self.parent.add_linear_dim(base=(45, 35), p1=(41, 20), p2=(49, 20), angle=90)
        self.parent.add_linear_dim(base=(45, -60), p1=(41, -78), p2=(49, -70), angle=90)
        self.assertFalse(self.sources(self.paired))

    def test_non_rigid_or_invisible_parent_never_authorized(self):
        self.dimensions()
        for field, value in [('rotation', 45), ('xscale', -1), ('zscale', 2), ('invisible', 1)]:
            with self.subTest(field=field):
                previous = getattr(self.root.dxf, field)
                setattr(self.root.dxf, field, value)
                self.assertFalse(self.sources(self.paired))
                setattr(self.root.dxf, field, previous)
        self.root.dxf.xscale = self.root.dxf.yscale = 2
        self.assertFalse(self.sources(self.paired))
        self.root.dxf.xscale = self.root.dxf.yscale = 1
        XClip(self.root).set_block_clipping_path([(-10, -10), (10, 10)])
        self.assertFalse(self.sources(self.paired))

    def test_child_turns_keep_model_axis_and_reject_cancelled_scaling(self):
        self.root.dxf.rotation = 0
        self.front.dxf.rotation = -90
        self.model.add_radius_dim(center=(100, 165), radius=4, angle=0)
        self.model.add_linear_dim(base=(120, 165), p1=(100, 161), p2=(100, 169), angle=90)
        self.assertEqual(len(self.sources(self.paired)), 2)
        self.root.dxf.xscale = self.root.dxf.yscale = 2
        self.front.dxf.xscale = self.front.dxf.yscale = .5
        self.assertFalse(self.sources(self.paired))


if __name__ == '__main__':
    unittest.main()
