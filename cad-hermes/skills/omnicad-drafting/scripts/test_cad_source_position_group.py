"""Verify that a position leader selects a complete, unambiguous flange group."""

from math import cos, inf, nan, pi, sin
import unittest

from cad_source_position_group import match_group
from test_cad_source_hole_rings import points, ring


def _edge(circle, angle=0, aspect=1):
    x, y, radius = circle
    return x + radius * cos(angle), y + radius * sin(angle) * aspect


_BODY = [(.5, .5, .09), (.5, .5, .24)]


class PositionGroupTests(unittest.TestCase):
    def test_three_sizes_on_one_pitch_with_duplicate_strokes(self):
        for aspect in (.6, 1, 1.8):
            with self.subTest(aspect=aspect):
                primary = ring(4, radius=.018, aspect=aspect)
                pair = ring(2, radius=.012, angle=pi / 4, aspect=aspect)
                single = ring(1, radius=.008, angle=7 * pi / 4, aspect=aspect)
                pitch = [(.5, .5, .18)] * 3
                circles = _BODY + pitch + primary + pair + single + pair
                self.assertEqual(match_group(circles, _edge(single[0]), 1, aspect), [])
                for holes in (pair, primary):
                    tip = _edge(holes[-1], .41, aspect)
                    self.assertEqual(match_group(circles[::-1], tip, len(holes), aspect), points(holes))
                    self.assertEqual(match_group(circles, tip, len(holes) + 1, aspect), [])

    def test_rounded_strokes_retain_measured_coordinates(self):
        holes = ring(7, angle=.35, radius=.012)
        x, y, radius = holes[4]
        holes[4] = x + .0001, y - .0002, radius * 1.01
        self.assertEqual(match_group(_BODY + holes, _edge(holes[3]), 7, 1), points(holes))

    def test_leader_must_hit_exactly_one_perimeter(self):
        holes = ring(4, radius=.02)
        circles = _BODY + holes
        for tip in (None, (), holes[0][:2], (.69, .5), (.71, .5), (.59, .5), (.74, .5), (nan, .5)):
            with self.subTest(tip=tip):
                self.assertEqual(match_group(circles, tip, 4, 1), [])
        self.assertEqual(match_group(circles + [(.71, .5, .01)], (.7, .5), 4, 1), [])

    def test_concentric_boundaries_must_enclose_holes(self):
        holes = ring(4, radius=.02)
        tip = _edge(holes[0])
        for body in ([], _BODY[:1], _BODY[1:], [(.49, .5, .09), _BODY[1]],
                     [(.5, .5, .18), _BODY[1]], [_BODY[0], (.5, .5, .19)]):
            with self.subTest(body=body):
                self.assertEqual(match_group(body + holes, tip, 4, 1), [])

    def test_no_subset_of_larger_or_incomplete_pattern(self):
        holes = ring(6, radius=.012)
        tip = _edge(holes[0])
        for subset, count in ((holes, 3), (holes[:-1], 6), (holes[:-1], 5),
                              (holes[:2], 2), ([holes[0], holes[3], holes[1]], 2)):
            with self.subTest(count=count):
                self.assertEqual(match_group(_BODY + subset, tip, count, 1), [])

    def test_independent_pitches_and_overlapping_holes(self):
        target = ring(5, angle=.21, radius=.012)
        tip = _edge(target[2])
        other = ring(5, pitch=.13, angle=.21, radius=.012)
        circles = _BODY + other + target
        self.assertEqual(match_group(circles, tip, 5, 1), points(target))
        x, y, _ = target[0]
        self.assertEqual(match_group(circles + [(x + .01, y, .006)], tip, 5, 1), [])

    def test_invalid_inputs_and_page_limit(self):
        holes = ring(4)
        circles = _BODY + holes
        tip = _edge(holes[0])
        for count in (False, True, 0, -1, 4.0, '4', None):
            self.assertEqual(match_group(circles, tip, count, 1), [])
        for aspect in (0, -1, inf, nan):
            self.assertEqual(match_group(circles, tip, 4, aspect), [])
        self.assertEqual(match_group(circles * 400, tip, 4, 1), [])
