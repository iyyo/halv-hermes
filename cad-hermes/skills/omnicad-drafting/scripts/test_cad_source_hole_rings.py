"""Geometry checks shared by the PDF and DWG source readers."""

from math import cos, inf, nan, sin, tau
from random import Random
import unittest

from cad_source_hole_rings import hole_rings


def ring(count, *, x=.5, y=.5, pitch=.18, radius=.004, angle=0, aspect=1):
    angles = (angle + i * tau / count for i in range(count))
    return [(x + pitch * cos(a), y + pitch * sin(a) * aspect, radius) for a in angles]


def points(circles):
    return [{'x': x, 'y': y} for x, y, _ in circles]


class HoleRingTests(unittest.TestCase):
    def test_axis_aligned_square_uses_physical_distances_and_source_coordinates(self):
        holes = [(.7, .5, .01), (.5, .9, .01), (.3, .5, .01), (.5, .1, .01)]
        self.assertEqual(hole_rings(holes[::-1], 2), [points(holes)])
        self.assertEqual(hole_rings(holes, 1), [])

    def test_rotated_rings_are_clockwise_from_positive_x(self):
        for count in range(3, 65):
            with self.subTest(count=count):
                holes = ring(count, angle=.034, aspect=.625)
                shuffled = holes.copy()
                Random(count).shuffle(shuffled)
                self.assertEqual(hole_rings(shuffled, .625), [points(holes)])

    def test_pdf_rounding_preserves_each_measured_center(self):
        # Q944F clean PDF. The left two diagonal holes differ in x by 0.12 pt.
        locations = [(211.98, 298.90), (166.98, 298.90), (144.54, 259.90),
                     (166.86, 220.90), (211.98, 220.90), (234.42, 259.90)]
        holes = [(x / 842, y / 595, (4.38 + i % 2 * .05) / 842)
                 for i, (x, y) in enumerate(locations)]
        groups = hole_rings(holes[::-1], 842 / 595)
        self.assertEqual(len(groups), 1)
        start = groups[0].index(points(holes)[0])
        self.assertEqual(groups[0][start:] + groups[0][:start], points(holes))

    def test_concentric_and_separate_views_with_stray_marks(self):
        outer = ring(12, x=.32, angle=.11)
        inner = ring(7, x=.32, pitch=.09, angle=.09)
        second = ring(5, x=.78, pitch=.13, angle=.21, radius=.009)
        marks = [(.32, .5, .21), (.32, .5, .04), (.25, .53, .004), (.86, .27, .004)]
        source = marks + outer + second + inner
        Random(15).shuffle(source)
        self.assertCountEqual(hole_rings(source, 1), [points(outer), points(inner), points(second)])

    def test_duplicate_strokes_and_concentric_outlines_give_one_set_of_seats(self):
        holes = ring(16, angle=.01)
        repeat = [(x + .00002, y, r * 1.01) for x, y, r in holes]
        outlines = [(x, y, r * 1.5) for x, y, r in holes]
        self.assertEqual(hole_rings(holes * 3 + repeat + outlines, 1), [points(holes)])
        self.assertEqual(hole_rings(holes[:2] * 40, 1), [])

    def test_no_subsets_when_a_sector_is_missing(self):
        for count in (6, 8, 12, 24, 64):
            holes = ring(count, angle=.12)
            with self.subTest(count=count):
                self.assertEqual(hole_rings(holes[1:], 1), [])
                self.assertEqual(hole_rings(holes[2:] + holes[3:5], 1), [])
                self.assertEqual(hole_rings(holes[1:] + [(.5, .5, .004)], 1), [])
        complete = ring(8, x=.75, pitch=.12, angle=.02)
        partial = ring(8, x=.25, pitch=.12)[1:]
        self.assertEqual(hole_rings(partial + complete, 1), [points(complete)])

    def test_offset_seed_cannot_hide_the_remaining_three_diagonals(self):
        axes = ring(8)[::2]
        x, y, radius = axes[2]
        axes[2] = (x + .0002, y, radius)
        diagonals = ring(8, pitch=.18114)[1:7:2]
        self.assertEqual(hole_rings(axes + diagonals, 1), [])

    def test_different_diameters_do_not_create_alternating_subsets(self):
        holes = ring(8)
        mixed = [(x, y, r * (1.2 if i % 2 else 1)) for i, (x, y, r) in enumerate(holes)]
        self.assertEqual(hole_rings(mixed, 1), [])
        self.assertEqual(hole_rings(holes[:-1] + mixed[-1:], 1), [])

    def test_nonuniform_spacing_off_pitch_and_touching_circles(self):
        holes = ring(8)
        self.assertEqual(hole_rings(holes[1:] + ring(8, angle=.05)[:1], 1), [])
        self.assertEqual(hole_rings(holes[1:] + ring(8, pitch=.19)[:1], 1), [])
        self.assertEqual(hole_rings(ring(12, pitch=.1, radius=.03), 1), [])

    def test_serial_rows_and_grid_do_not_form_local_squares(self):
        row = [(.1 + .05 * i, .12, .005) for i in range(15)]
        grid = [(x, y + .05 * j, r) for x, y, r in row for j in range(4)]
        self.assertEqual(hole_rings(row, 1), [])
        self.assertEqual(hole_rings(grid, 1), [])

    def test_clipped_and_invalid_circles(self):
        self.assertEqual(hole_rings(ring(6, x=.181), 1), [])
        self.assertEqual(hole_rings(ring(4, y=.362, aspect=2), 2), [])
        holes = ring(4, angle=.05)
        bad = [(nan, .1, .002), (.1, .2, inf), (.5, .4, 0), (.4, .5, -.001)]
        self.assertEqual(hole_rings(holes + bad, 1), [points(holes)])
        for aspect in (0, -1, inf, nan):
            self.assertEqual(hole_rings(holes, aspect), [])

    def test_count_and_page_limits(self):
        self.assertEqual(hole_rings(ring(65), 1), [])
        views = [ring(6, x=.08 + (i % 6) * .16, y=.08 + (i // 6) * .16, pitch=.03, angle=.01)
                 for i in range(36)]
        groups = hole_rings([hole for view in views for hole in view], 1)
        self.assertEqual(len(groups), 32)
        for group in groups:
            self.assertIn(group, [points(view) for view in views])

    def test_dense_page_with_32_complete_64_hole_groups(self):
        views = [ring(64, x=.06 + (i % 8) * .123, y=.09 + (i // 8) * .2, pitch=.044,
                      radius=.001, angle=.014) for i in range(32)]
        groups = hole_rings([hole for view in views for hole in view], 1)
        self.assertCountEqual(groups, [points(view) for view in views])

    def test_oversized_page_does_not_process_a_misleading_prefix(self):
        circles = ring(8) + [(.1, .1, .001)] * 100_000 + ring(8, angle=.07)
        self.assertEqual(hole_rings(circles, 1), [])


if __name__ == '__main__':
    unittest.main()
