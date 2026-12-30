"""从图块变换到对照图的回归，检查放大与旋转不替代原始读数。"""

from io import BytesIO
from math import radians
import unittest

from ezdxf.math import Matrix44
from PIL import Image

from cad_external_transform import planar
from cad_view_preview import comparison
import test_cad_external_detail as fixture


class TransformTests(unittest.TestCase):
    def setUp(self):
        self.case = fixture.ExternalDetailTests()
        self.case.setUp()

    def test_planar_mapping(self):
        for degrees in (-90, 0, 30, 90, 180, 270, 360):
            with self.subTest(degrees=degrees):
                matrix = Matrix44.scale(2, 2, 1) @ Matrix44.z_rotate(radians(degrees))
                scale, rotation = planar(matrix @ Matrix44.translate(50, 60, 7))
                self.assertAlmostEqual(scale, 2)
                self.assertAlmostEqual(rotation, degrees % 360)
        for matrix in [Matrix44.scale(-1, 1, 1), Matrix44.scale(1, 2, 1), Matrix44.x_rotate(0.01),
                       Matrix44.scale(0, 0, 1), Matrix44.translate(float('nan'), 0, 0)]:
            self.assertIsNone(planar(matrix))

    def test_nested_rotation_and_enlargement_preserve_nominal_and_display_direction(self):
        case = self.case
        case.model.delete_entity(case.ref)
        group = case.doc.blocks.new('局部组', base_point=(12, 5))
        nested = group.add_blockref('局部', (12, 5), dxfattribs={'xscale': 2, 'yscale': 2, 'rotation': 30})
        parent = case.model.add_blockref('局部组', (250, 0), dxfattribs={'xscale': 1.5, 'yscale': 1.5, 'rotation': 60})
        case.detail.add_line((6, -5), (6, 5))
        copy = case.model.add_blockref('端视', (400, 0), dxfattribs={'xscale': 2, 'yscale': 2, 'rotation': 135})
        match, = [row for row in case.matches() if 'detail' in row]
        self.assertEqual(match['diameter'], 8)
        self.assertEqual(match['enlargements'], [{'insertPath': [copy.dxf.handle], 'scale': 2}])
        self.assertEqual(match['detail']['scale'], 3)
        self.assertEqual(match['detail']['insertPath'], [parent.dxf.handle, nested.dxf.handle])
        with Image.open(BytesIO(comparison(case.doc, match))) as image:
            # 详图中的右侧竖线旋转到圆上方，必须在中间列横跨圆的上沿。
            column = [image.getpixel((1280, y)) for y in range(40, 75)]
            self.assertTrue(any(max(rgb) < 200 for rgb in column))
        nested.dxf.yscale = 1
        case.assert_no_detail()

    def test_rotated_duplicate_title_is_ambiguous(self):
        case = self.case
        case.model.add_blockref('局部', (330, 0), dxfattribs={'xscale': 3, 'yscale': 3, 'rotation': 45})
        case.assert_no_detail()
