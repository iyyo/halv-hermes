"""凹图框的圆盘、线段、共边与无效几何回归。"""

from math import cos, inf, nan, sin, tau
import unittest

from ezdxf.math import Vec2

from cad_external_outline import Outline


NOTCH = ((0, 0), (10, 0), (10, 10), (6, 10), (6, 4), (4, 4), (4, 10), (0, 10))


class OutlineTests(unittest.TestCase):
    def setUp(self):
        self.frame = Outline(NOTCH)

    def test_area_bounds_and_reflected_mapping(self):
        for points in (NOTCH, NOTCH[::-1]):
            frame = Outline(points)
            self.assertEqual(frame.points, points)
            self.assertEqual(frame.area, 88)
            self.assertEqual(frame.bounds, (0, 0, 10, 10))
            mapped = frame.mapped(lambda p: Vec2(100 - 2 * p[1], 30 - 2 * p[0]))
            self.assertEqual(mapped.bounds, (80, 10, 100, 30))
            self.assertEqual(mapped.area, 352)
            self.assertFalse(mapped.contains((86, 20)))
            self.assertTrue(mapped.contains((92, 20)))
            self.assertFalse(mapped.contains_segment((86, 12), (86, 28)))

    def test_large_model_offset_keeps_narrow_notch(self):
        offset = 10 ** 10
        frame = self.frame.mapped(lambda p: (offset + p[0], offset + p[1]))
        self.assertEqual(frame.area, 88)
        self.assertFalse(frame.contains((offset + 5, offset + 8)))
        self.assertFalse(frame.contains_segment((offset + 2, offset + 8), (offset + 8, offset + 8)))
        self.assertTrue(frame.contains_outline(frame))

    def test_small_triangle_outside_point_and_area_overflow(self):
        triangle = Outline(((0, 0), (1e-5, 0), (0, 1e-5)))
        self.assertFalse(triangle.contains((9e-6, 9e-6)))
        self.assertFalse(triangle.overlaps((9e-6, 9e-6), 2e-6))
        self.assertTrue(triangle.contains((5e-6, 5e-6)))
        with self.assertRaises(ValueError):
            Outline.rectangle((0, 0, 1.4e154, 1.4e154))

    def test_disk_contains_tangent_and_reflex_corner(self):
        for point in NOTCH:
            self.assertTrue(self.frame.contains(point))
        self.assertTrue(self.frame.contains((2, 7), 2))
        self.assertFalse(self.frame.contains((2, 7), 2.001))
        self.assertFalse(self.frame.contains((5, 7)))
        self.assertTrue(self.frame.contains((3.4, 3.2), 1))
        self.assertFalse(self.frame.contains((3.4, 3.2), 1.001))

    def test_positive_area_overlap_inside_notch_and_beyond_outer_corner(self):
        self.assertFalse(self.frame.overlaps((2, 2), 0))
        self.assertTrue(self.frame.overlaps((2, 2), .01))
        self.assertTrue(self.frame.overlaps((4, 4), .1))
        self.assertTrue(self.frame.overlaps((5, 8), 100))
        for point, radius in [((5, 7), 1), ((13, 14), 5), ((-4, 7), 4), ((5, 10.75), 1.25)]:
            with self.subTest(point=point):
                self.assertFalse(self.frame.overlaps(point, radius))
                self.assertTrue(self.frame.overlaps(point, radius + .001))

    def test_convex_oblique_and_rectangle_paths(self):
        triangle = Outline(((0, 0), (6, 0), (0, 8)))
        self.assertTrue(triangle.contains((2, 2), 2))
        self.assertFalse(triangle.contains((2, 2), 2.001))
        self.assertFalse(triangle.overlaps((4, 4), .8))
        self.assertTrue(triangle.overlaps((4, 4), .801))
        self.assertTrue(triangle.contains_segment((6, 0), (0, 8)))
        self.assertFalse(triangle.contains_outline(Outline.rectangle((0, 0, 4, 4))))
        rect = Outline.rectangle((-2, -3, 6, 8))
        self.assertTrue(rect.contains_outline(triangle))
        self.assertTrue(rect.contains_segment((0, 1), (4, 6), 2))
        self.assertFalse(rect.contains_segment((0, 1), (4, 6), 2.001))
        self.assertFalse(rect.overlaps((9, 12), 5))

    def test_segment_through_notch_and_shared_edges(self):
        self.assertFalse(self.frame.contains_segment((1, 8), (9, 8)))
        self.assertFalse(self.frame.contains_segment((4, 10), (6, 10)))
        self.assertFalse(self.frame.contains_segment((0, 10), (10, 10)))
        self.assertTrue(self.frame.contains_segment((1, 4), (9, 4)))
        self.assertTrue(self.frame.contains_segment((4, 4), (4, 10)))
        self.assertTrue(self.frame.contains_segment((1, 7), (7, 1)))
        self.assertTrue(self.frame.contains_segment((1, 1), (1, 1), 1))
        self.assertFalse(self.frame.contains_segment((5, 7), (5, 7)))

    def test_interior_clearance_and_intersections_away_from_midpoint(self):
        self.assertTrue(self.frame.contains_segment((2, 3), (8, 3), 1))
        self.assertFalse(self.frame.contains_segment((2, 3), (8, 3), 1.01))
        self.assertFalse(self.frame.contains_segment((2, 7), (8, 7), 1))
        # 两个端点、整段中点均在内部，线段仍穿越两个狭窄凹槽。
        frame = Outline(((0, 0), (100, 0), (100, 10), (93, 10), (93, 3), (92.9, 3),
                         (92.9, 10), (8, 10), (8, 3), (7.9, 3), (7.9, 10), (0, 10)))
        self.assertFalse(frame.contains_segment((1, 5), (99, 5)))
        self.assertFalse(frame.contains_segment((99, 5), (1, 5), .5))
        self.assertTrue(frame.contains_segment((1, 2), (99, 2), 1))

    def test_outline_sharing_boundary_and_bridging_cutout(self):
        self.assertTrue(self.frame.contains_outline(Outline(NOTCH[::-1])))
        self.assertTrue(self.frame.contains_outline(Outline.rectangle((0, 0, 10, 4))))
        self.assertTrue(self.frame.contains_outline(Outline.rectangle((0, 0, 4, 10))))
        self.assertFalse(self.frame.contains_outline(Outline.rectangle((4, 4, 6, 10))))
        self.assertFalse(self.frame.contains_outline(Outline.rectangle((1, 1, 9, 9))))
        self.assertFalse(self.frame.contains_outline(Outline.rectangle((-1, 0, 1, 1))))

    def test_invalid_contours_and_forward_collinear_splits(self):
        split = Outline(((0, 0), (1, 0), (2, 0), (2, 2), (0, 2)))
        self.assertEqual(split.area, 4)
        for points in (
            (), ((0, 0), (1, 1)), NOTCH + (NOTCH[0],),
            ((0, 0), (2, 0), (0, 2), (2, 0), (2, 3)),
            ((0, 0), (2, 0), (3, 0)),
            ((0, 0), (4, 0), (1, 0), (1, 3), (0, 3)),
            ((0, 0), (4, 0), (4, 4), (2, 0), (0, 4)),
            ((0, 0), (4, 4), (0, 4), (3, 0)),
            ((0, 0), (4, 0), (4, 3), (1, 3), (1, 0), (2, 0), (2, 2), (0, 2)),
            ((0, 0), (0, 1), (inf, 0)), ((0, 0), (nan, 1), (1, 0)),
        ):
            with self.subTest(points=points), self.assertRaises(ValueError):
                Outline(points)
        for bounds in ((0, 1, 2, 1), (3, 0, 2, 2), (0, 0, inf, 1)):
            with self.assertRaises(ValueError):
                Outline.rectangle(bounds)
        with self.assertRaises(ValueError):
            self.frame.mapped(lambda p: (0, p[1]))

    def test_vertex_limit_and_query_validation(self):
        for count in (256, 257):
            points = tuple((cos(tau * i / count), sin(tau * i / count)) for i in range(count))
            if count == 256:
                self.assertTrue(Outline(points).contains((0, 0), .9))
            else:
                with self.assertRaises(ValueError):
                    Outline(points)
        for invalid in (nan, -1, inf):
            with self.assertRaises(ValueError):
                self.frame.contains((1, 1), invalid)
            with self.assertRaises(ValueError):
                self.frame.contains_segment((1, 1), (2, 2), invalid)
            with self.assertRaises(ValueError):
                self.frame.overlaps((1, 1), invalid)
        with self.assertRaises(ValueError):
            self.frame.contains((nan, 3))
