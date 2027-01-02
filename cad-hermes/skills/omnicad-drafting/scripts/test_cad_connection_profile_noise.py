"""Unrelated PDF paths must not weaken the DWG profile checks."""

from itertools import pairwise
import unittest

from cad_connection_profile import aligned_profile


class ProfileNoiseTests(unittest.TestCase):
    def setUp(self):
        self.anchor = {'method': 'vector-hole-pattern', 'pointsPerUnit': 2,
                       'modelCenter': [10, 5], 'pdfCenter': [20, 30]}
        outlines = [
            [(0, 1), (6, 1), (6, 10), (0, 10), (0, 1)],
            [(20, 2), (25, 8), (20, 12), (20, 2)],
        ]
        lines = [edge for points in outlines for edge in pairwise(points)]
        lines.append(((4, 16), (22, 16)))
        self.section = {'segments': [dict(start=a, end=b) for a, b in lines],
                        'regions': [dict(points=points) for points in outlines]}

        def project(point):
            x, y = point
            return 2 * x, 20 + 2 * y

        self.segments = [dict(start=project(a), end=project(b)) for a, b in reversed(lines)]
        self.left, self.right = [dict(points=list(map(project, points)), closed=True)
                                 for points in outlines]
        self.noise = {'points': [(12, 20), (26, 20), (26, 31), (26, 31), (12, 20)]}

    def match(self, *contours):
        return aligned_profile(self.segments, contours, self.anchor, {'sectionView': self.section})

    def test_bad_paths_between_targets_preserve_original_pdf_indices(self):
        for bad in (self.noise, {'points': [(15, 22), (18, 25)]},
                    {'points': [(20, 22), (22, 22), (23, 22), (20, 22)]},
                    {'closed': False, 'points': [(14, 24), (16, 32), (18, 23), (14, 24)]}):
            with self.subTest(bad=bad):
                result = self.match(bad, self.right, self.noise, self.left)
                self.assertEqual(result, (list(reversed(range(len(self.segments)))), [3, 1]))

    def test_target_corruption_is_fatal_even_beside_a_complete_copy(self):
        points = self.left['points']
        for bad in ({'points': points[:-1]}, {'points': points[:2] + points[1:]},
                    dict(self.left, closed=False), dict(self.left, truncated=True),
                    {'points': (points * 52)[:257]}):
            with self.subTest(bad=bad):
                self.assertIsNone(self.match(self.noise, self.right, bad))
                self.assertIsNone(self.match(self.left, self.noise, self.right, bad))

    def test_proximity_uses_projected_vertices_including_tolerance_boundary(self):
        # The only nearby vertex is in the middle and across a grid boundary.
        for offset in (0.19, 0.2, 0.2001):
            bad = {'points': [(-9, 14), (-offset, 22), (-5, 25), (-9, 14)], 'closed': False,
                   'bounds': [100, 100, 110, 110]}
            with self.subTest(offset=offset):
                result = self.match(self.left, bad, self.right)
                if offset <= 0.2:
                    self.assertIsNone(result)
                else:
                    self.assertEqual(result, (list(reversed(range(len(self.segments)))), [0, 2]))

    def test_unknown_location_or_missing_suffix_cannot_prove_separation(self):
        for bad in ({'points': []}, {'points': [(18, float('nan'))]},
                    dict(self.noise, truncated=True), {'points': [(20, 24)] * 257}):
            with self.subTest(bad=bad):
                self.assertIsNone(self.match(self.left, bad, self.right))

    def test_noise_cannot_repair_missing_or_ambiguous_geometry(self):
        self.assertIsNone(self.match(self.noise, self.right))
        reverse = {'points': self.left['points'][::-1]}
        self.assertEqual(self.match(self.noise, self.right, reverse),
                         (list(reversed(range(len(self.segments)))), [2, 1]))
        self.assertIsNone(self.match(self.left, self.noise, self.right, reverse))
        single = self.segments.pop(0)
        self.assertIsNone(self.match(self.left, self.noise, self.right))
        self.segments.extend([single, single])
        self.assertIsNone(self.match(self.left, self.noise, self.right))

    def test_incomplete_dwg_is_always_rejected(self):
        self.section['regions'][1]['truncated'] = True
        self.assertIsNone(self.match(self.left, self.noise, self.right))


if __name__ == '__main__':
    unittest.main()
