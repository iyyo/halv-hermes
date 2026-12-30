"""Independent A-A fixture for a radius-five drill cut three millimetres off axis."""

from math import asin, degrees, sqrt
import unittest

import ezdxf

from cad_group_sections import _tip_profile, check_section, extra_material_loss
from cad_section import draw_hatch


def recipe_for(face='front', tip=2, thickness=20):
    group = dict(id='g2', holeCount=1, holeDiameter=10, pitchDiameter=110,
                 direction='clockwise', startAngleDegrees=degrees(asin(3 / 55)),
                 blindHole=dict(face=face, depth=8, tipDepth=tip))
    return dict(outerDiameter=200, boreDiameter=60, thickness=thickness, holeCount=1,
                holeDiameter=12, pitchDiameter=160, startAngleDegrees=0, additionalGroups=[group])


def section_fixture(face='front', mutate=None):
    # Known dyadic abscissas for r=5, offset=3, tip=2. Both end points are shoulders.
    right = [.25, .5, .75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3, 3.5, 4]
    positions = [-u for u in reversed(right)] + [0] + right
    x = sqrt(55 ** 2 - 3 ** 2)
    bottom = [[x + u, 8 + 2 * (1 - sqrt(9 + u * u) / 5)] for u in positions]
    web = [[30, 0], [x - 4, 0], *bottom, [x + 4, 0], [74, 0], [74, 20], [30, 20]]
    if face == 'back':
        web = [[a, 20 - b] for a, b in web]
    space = ezdxf.new('R2000').modelspace()
    axis = dict(id='section-axis-hole-0-of-1', type='line', layer='CENTER', start=[80, -5], end=[80, 25])
    space.add_line(axis['start'], axis['end'], dxfattribs={'layer': 'CENTER'})
    for layer in ('SECTION', 'HATCH'):
        points = [p.copy() for p in web]
        if mutate:
            mutate(layer, points)
        for loop in ([[-100, 0], [-30, 0], [-30, 20], [-100, 20]],
                     [[86, 0], [100, 0], [100, 20], [86, 20]], points):
            attrs = {'layer': layer}
            if layer == 'SECTION':
                space.add_lwpolyline(loop, close=True, dxfattribs=attrs)
            else:
                # The native reader may rotate or reverse a closed boundary.
                draw_hatch(space, (loop[3:] + loop[:3])[::-1], attrs, 1)
    return space, {axis['id']: axis}, recipe_for(face), 0, 20


class GroupSectionTests(unittest.TestCase):
    def test_independent_profile_area_and_faces(self):
        for face in ('front', 'back'):
            with self.subTest(face=face):
                check_section(*section_fixture(face))
                gaps, loss = extra_material_loss(recipe_for(face))
                self.assertEqual(gaps, 0)
                self.assertAlmostEqual(loss, 64 + 4.038599565304993, places=11)

    def test_axial_flat_tangent_and_rotated_cuts(self):
        recipe = recipe_for()
        group = recipe['additionalGroups'][0]
        group['startAngleDegrees'] = 0
        self.assertEqual(extra_material_loss(recipe), (0, 90))
        self.assertEqual(_tip_profile(5, 0, 5, 2), [(-5, 0), (0, 2), (5, 0)])
        self.assertEqual(_tip_profile(5, 3, 4, 0), [(-4, 0), (4, 0)])
        self.assertAlmostEqual(extra_material_loss(recipe_for(tip=0))[1], 64)
        group['startAngleDegrees'] = degrees(asin(5 / 55))
        self.assertEqual(extra_material_loss(recipe), (0, 0))
        recipe['startAngleDegrees'] = 179
        group.update(holeCount=2, startAngleDegrees=179 + degrees(asin(3 / 55)) - 360)
        self.assertAlmostEqual(extra_material_loss(recipe)[1], 2 * 68.038599565304993, places=10)

    def test_segment_limit_and_interpolation_error(self):
        profile = _tip_profile(5, 3, 4, 70)
        self.assertEqual(len(profile), 121)
        self.assertEqual(profile[0], (-4, 0))
        self.assertEqual(profile[-1], (4, 0))
        self.assertEqual(sum(u == 0 for u, _ in profile), 1)
        for (a, ha), (b, hb) in zip(profile, profile[1:]):
            self.assertLess(a, b)
            for i in range(1, 16):
                u = a + (b - a) * i / 16
                error = 70 * (1 - sqrt(9 + u * u) / 5) - (ha + (hb - ha) * i / 16)
                self.assertLessEqual(error, 0.005)
        with self.assertRaisesRegex(ValueError, '60 segments'):
            extra_material_loss(recipe_for(tip=72, thickness=100))

    def test_rejects_changed_tip_even_if_area_is_preserved(self):
        for target in ('SECTION', 'HATCH', 'both'):
            def tamper(layer, points):
                if target in (layer, 'both'):
                    points[13][1] += 0.01
                    points[15][1] -= 0.01

            with self.subTest(target=target), self.assertRaisesRegex(ValueError, 'hole wall'):
                check_section(*section_fixture('back', tamper))

    def test_rejects_triangle_and_missing_subdivision(self):
        def triangle(layer, points):
            points[3:26] = [[sqrt(55 ** 2 - 9), 10]]

        def missing(layer, points):
            points.pop(10)

        for mutate in (triangle, missing):
            with self.subTest(mutate=mutate), self.assertRaisesRegex(ValueError, 'hole wall'):
                check_section(*section_fixture(mutate=mutate))

    def test_rejects_unrelated_material_loss_and_oversized_region(self):
        def thin_web(layer, points):
            points[-1][1] -= 0.1

        def too_many(layer, points):
            if layer == 'SECTION':
                points[-1:-1] = [[74 - i * 0.25, 20] for i in range(1, 99)]

        with self.assertRaisesRegex(ValueError, 'material area'):
            check_section(*section_fixture(mutate=thin_web))
        with self.assertRaisesRegex(ValueError, '128 vertices'):
            check_section(*section_fixture(mutate=too_many))


if __name__ == '__main__':
    unittest.main()
