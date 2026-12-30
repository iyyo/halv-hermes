"""端视旋转后的原圆、标注和纸面边界共用同一个模型映射。"""
from math import cos, radians, sin
from types import SimpleNamespace
import unittest

from ezdxf.math import Vec2

from cad_external_frame_view import drawing_projection, model_to_local
from cad_external_layout import WIDTH


class ObliqueSheetTests(unittest.TestCase):
    def test_rotated_extrema_and_paper_alignment(self):
        origin = Vec2(85, -16)
        circle = SimpleNamespace(center=Vec2(12, 9), radius=45)
        for angle in (37.5, 45, 135, 222.75, 315):
            view = SimpleNamespace(rotation=angle, scale=0.5)
            model_center = origin + circle.center.rotate_deg(angle) * view.scale
            for twist in (0, 90, 180, 270):
                with self.subTest(angle=angle, twist=twist):
                    rotation = (angle + twist) % 360
                    mark = circle.center + Vec2(0, 75).rotate_deg(-rotation)
                    pixel, scale = drawing_projection([mark], [circle], 100, 632, rotation)
                    self.assertAlmostEqual(scale, 5)
                    self.assertAlmostEqual(pixel(mark)[1], 116)
                    x, y = pixel(circle.center)
                    self.assertAlmostEqual(x, WIDTH / 2)
                    self.assertAlmostEqual(y + scale * circle.radius, 716)
                    point = model_to_local(model_center + Vec2(10, 0), origin, view)
                    px, py = pixel(point)
                    self.assertAlmostEqual(px - x, 100 * cos(radians(twist)))
                    self.assertAlmostEqual(py - y, -100 * sin(radians(twist)))
                    hx, hy = pixel(circle.center + Vec2(35, 0))
                    self.assertAlmostEqual(hx - x, 175 * cos(radians(rotation)))
                    self.assertAlmostEqual(hy - y, -175 * sin(radians(rotation)))
