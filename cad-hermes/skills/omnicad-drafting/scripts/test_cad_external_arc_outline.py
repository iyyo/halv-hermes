"""直弧混合图框的解析边界、余量、映射与跨类型包含。"""

from math import acos, cos, inf, nan, pi, sin, sqrt, tan, tau
import unittest

from ezdxf.math import Vec2

from cad_external_arc_outline import ArcOutline
from cad_external_outline import Outline


def circle(x, y, r):
    return ArcOutline(((x - r, y), (x + r, y)), (1, 1))


class ArcOutlineTests(unittest.TestCase):
    def setUp(self):
        self.disk = circle(0, 0, 5)
        self.notch = ArcOutline(((0, 0), (20, 0), (20, 12), (9, 12), (3, 12), (0, 12)),
                                (0, 0, 0, -1, 0, 0))

    def test_two_semicircles_in_both_directions(self):
        for sign in (1, -1):
            disk = ArcOutline(((-5, 0), (5, 0)), (sign, sign))
            self.assertEqual(disk.bounds, (-5, -5, 5, 5))
            self.assertAlmostEqual(disk.area, 25 * pi)
            self.assertTrue(disk.contains((0, 0), 5))
            self.assertTrue(disk.contains((3, 4)))
            self.assertFalse(disk.contains((3, 4), .001))
            self.assertTrue(disk.contains_segment((-3, 0), (3, 0), 2))
            self.assertFalse(disk.contains_segment((-3, 0), (3, 0), 2.001))
            self.assertFalse(disk.overlaps((6, 8), 5))
            self.assertTrue(disk.overlaps((6, 8), 5.001))
            self.assertFalse(disk.overlaps((0, 0), 0))
            self.assertTrue(disk.overlaps((0, 0), .01))

    def test_major_arc_and_closing_chord(self):
        arc = ArcOutline(((-4, 0), (4, 0)), (2, 0))
        self.assertEqual(arc.bounds, (-5, -8, 5, 0))
        self.assertAlmostEqual(arc.area, 25 * (pi - acos(.6)) + 12)
        self.assertTrue(arc.contains((0, -3), 3))
        self.assertTrue(arc.contains_segment((-4, 0), (4, 0)))
        self.assertFalse(arc.contains((0, .001)))
        self.assertTrue(arc.contains((4.99, -3)))
        self.assertFalse(arc.contains((4.99, -4)))
        self.assertTrue(arc.contains_outline(arc))

    def test_two_arcs_with_centers_outside_or_on_same_side(self):
        lens = ArcOutline(((-4, 0), (4, 0)), (.5, .5))
        self.assertEqual(lens.bounds, (-4, -2, 4, 2))
        self.assertTrue(lens.contains((0, 0), 2))
        self.assertFalse(lens.contains((0, 0), 2.01))
        crescent = ArcOutline(((-4, 0), (4, 0)), (1, -.5))
        self.assertTrue(crescent.contains((0, -3), 1))
        self.assertFalse(crescent.contains((0, 0)))
        self.assertFalse(crescent.contains_segment((-4, 0), (4, 0)))

    def test_concave_arc_chord_is_outside_and_leader_midpoint_misses_notch(self):
        frame = self.notch
        self.assertAlmostEqual(frame.area, 240 - 4.5 * pi)
        self.assertFalse(frame.contains((6, 12)))
        self.assertTrue(frame.contains((6, 9)))
        self.assertFalse(frame.overlaps((6, 12), 3))
        self.assertTrue(frame.overlaps((6, 12), 3.01))
        self.assertTrue(frame.contains((10, 11)))
        self.assertFalse(frame.contains_segment((1, 11), (19, 11)))
        self.assertTrue(frame.contains_segment((1, 9), (19, 9)))
        self.assertTrue(frame.contains_segment((2, 8), (18, 8), 1))
        self.assertFalse(frame.contains_segment((2, 8), (18, 8), 1.001))
        self.assertTrue(frame.contains_segment((6, 9), (6, 9)))
        self.assertFalse(frame.contains_segment((3, 12), (9, 12)))

    def test_cross_type_containment_checks_arc_interior_not_just_endpoints(self):
        diamond = Outline(((5, 0), (0, 5), (-5, 0), (0, -5)))
        self.assertTrue(self.disk.contains_outline(diamond))
        self.assertFalse(diamond.contains_outline(self.disk))
        self.assertTrue(Outline.rectangle(self.disk.bounds).contains_outline(self.disk))
        self.assertTrue(ArcOutline.rectangle(self.disk.bounds).contains_outline(self.disk))
        self.assertTrue(self.notch.contains_outline(Outline.rectangle((0, 0, 20, 9))))
        self.assertFalse(self.notch.contains_outline(Outline.rectangle((1, 1, 19, 10))))
        self.assertTrue(self.notch.contains_outline(circle(6, 5, 4)))
        self.assertFalse(self.notch.contains_outline(circle(6, 5, 4.01)))
        self.assertFalse(self.disk.contains_outline(circle(0, 2, 4)))
        self.assertTrue(self.disk.contains_outline(circle(0, 1, 4)))

    def test_coincident_arcs_with_different_subdivision(self):
        k = sqrt(2) - 1
        quarters = ArcOutline(((5, 0), (0, -5), (-5, 0), (0, 5)), (-k,) * 4)
        self.assertTrue(quarters.contains_outline(self.disk))
        self.assertTrue(self.disk.contains_outline(quarters))
        self.assertTrue(self.disk.contains_outline(ArcOutline(((-5, 0), (5, 0)), (0, 1))))

    def test_similarity_and_mirror_keep_vertex_order(self):
        def mirror(point):
            x, y = point
            return Vec2(100 - 2 * y, 30 - 2 * x)

        frame = self.notch.mapped(mirror)
        self.assertEqual(frame.points, tuple(tuple(mirror(p)) for p in self.notch.points))
        self.assertEqual(frame.bulges, (0, 0, 0, 1, 0, 0))
        self.assertAlmostEqual(frame.area, 4 * self.notch.area)
        self.assertFalse(frame.contains_segment(mirror((1, 11)), mirror((19, 11))))
        rotated = frame.mapped(lambda p: Vec2(p).rotate_deg(34.5))
        self.assertEqual(rotated.bulges, frame.bulges)
        self.assertTrue(rotated.contains_outline(rotated))
        with self.assertRaises(ValueError):
            frame.mapped(lambda p: (p[0], 2 * p[1]))

    def test_oblique_diameter_and_shallow_bulge(self):
        disk = ArcOutline(((-3, -4), (3, 4)), (1, 1))
        self.assertEqual(disk.bounds, (-5, -5, 5, 5))
        self.assertTrue(disk.contains((0, 0), 5))
        shallow = ArcOutline(((0, 0), (1000, 0)), (1e-6, 0))
        self.assertAlmostEqual(shallow.area, 1 / 3)
        self.assertTrue(shallow.contains((500, -.00049)))
        self.assertFalse(shallow.contains((500, -.00051)))
        points = ((0, 0), (1000, 0), (1000, 100), (0, 100))
        outer = ArcOutline(points, (1e-9, 0, 0, 0))
        self.assertAlmostEqual(outer.bounds[1], -5e-7, places=12)
        self.assertTrue(outer.contains((500, -5e-7)))
        inner = ArcOutline(points, (-1e-8, 0, 0, 0))
        self.assertFalse(inner.contains_segment((10, 4.5e-6), (700, 4.5e-6)))

    def test_limit_and_invalid_contours(self):
        for count in (256, 257):
            points = tuple((cos(i * tau / count), sin(i * tau / count)) for i in range(count))
            bulges = (tan(pi / (2 * count)),) * count
            if count == 256:
                self.assertAlmostEqual(ArcOutline(points, bulges).area, pi)
            else:
                with self.assertRaises(ValueError):
                    ArcOutline(points, bulges)
        for points, bulges in [
            ((), ()), (((0, 0), (1, 0)), (1,)), (((0, 0), (0, 0)), (1, 1)),
            (((0, 0), (2, 0)), (0, 0)), (((0, 0), (2, 0)), (1, -1)),
            (((0, 0), (1, 0)), (nan, 1)), (((0, 0), (inf, 0)), (1, 1)),
            (((0, 0), (1, 0)), (1e100, 1)), (((0, 0), (1, 0)), (1e-10, 0)),
            (((0, 0), (10, 0), (10, 3), (0, 3)), (-1, 0, 0, 0)),
            (((0, 0), (10, 0), (10, 8), (0, 8)), (-1, 0, -1, 0)),
            (((0, 0), (10, 0), (10, 10), (0, 10)), (-1, 0, -1, 0)),
            (((0, 0), (8, 0), (2, 0), (2, 5)), (0, 0, 0, 1)),
        ]:
            with self.subTest(points=points, bulges=bulges), self.assertRaises(ValueError):
                ArcOutline(points, bulges)
