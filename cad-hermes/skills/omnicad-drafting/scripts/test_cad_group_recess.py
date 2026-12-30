"""Native B102 counterbores and countersinks with an independent two-degree A-A fixture."""

from copy import deepcopy
from math import asin, cos, degrees, hypot, radians, sin, sqrt
import unittest

from ezdxf.lldxf.const import DIM_ANGULAR_3P

from cad_flange_groups import check_flange_groups, validate_groups
from cad_group_sections import extra_material_loss
from cad_readback import dimension_readings
from cad_section import dimension_label
import test_cad_flange_groups as groups
from test_cad_raised_face import dimension


def _region(items, name, points):
    items.append(dict(id=name + '-section', type='polyline', layer='SECTION', closed=True, points=points))
    items.append(dict(id=name + '-hatch', type='hatch', layer='HATCH', points=deepcopy(points)))


def _section(items, cone):
    # The six dyadic intervals are fixed fixture data, independent of the Python subdivision.
    offset, center = 55 * sin(radians(2)), 55 * cos(radians(2))
    a, b = sqrt(16 - offset ** 2), sqrt(64 - offset ** 2)
    entry, far = (-220, -200) if cone else (-200, -220)
    for axis in (-center, center):
        for sign in (-1, 1):
            edge = sign * (74 if axis * sign > 0 else -30)
            points = [[edge, entry]]
            if cone:
                for ratio in (1, .75, .5, .375, .25, .125, 0):
                    u = a + ratio * (b - a)
                    points.append([axis + sign * u, entry + 8 - hypot(u, offset)])
            else:
                points.extend([[axis + sign * b, entry], [axis + sign * b, entry - 5],
                               [axis + sign * a, entry - 5]])
            points.extend([[axis + sign * a, far], [edge, far]])
            _region(items, f'web-{edge}', points)


def fixture(cone=False):
    request = groups.sample()
    group = request['flange']['recipe']['additionalGroups'][0]
    group.pop('blindHole')
    group['startAngleDegrees'] = 2
    kind = 'countersink' if cone else 'counterbore'
    group[kind] = (dict(face='front', diameter=16, angleDegrees=90) if cone
                   else dict(face='back', diameter=16, depth=5))
    request['layers']['RECESS_REAR'] = {'linetype': 'DASHED'}
    request['layers']['RECESS_EXTRA'] = {'linetype': 'CONTINUOUS'}
    items = [item for item in request['entities'] if not item['id'].startswith(
        ('g2-blind-', 'g2-detail-', 'g2-hole-dimension', '-74-', '30-'))]
    request['entities'] = items
    holes = [item for item in items if item['layer'] == 'HOLES_REAR']
    for index, hole in enumerate(holes):
        angle = radians(2 - 60 * index)
        center = [55 * cos(angle), 55 * sin(angle)]
        hole.update(center=center, layer='HOLES_EXTRA')
        items.append(dict(id='g2-' + kind + '-' + hole['id'][3:], type='circle', center=center.copy(),
                          layer='RECESS_EXTRA' if cone else 'RECESS_REAR', radius=8, throughHoleId=hole['id']))
    x, y = holes[0]['center']
    items.append(dimension('g2-hole', [x - 4, y], [x + 4, y], [x, y + 22], 0, 8))
    pattern = next(item for item in items if item['id'] == 'g2-pattern-note')
    pattern['text'] = '分度圆 Ø110，首孔 2°，顺时针均布'
    note = 'G2  6×通孔 Ø8 正面锥形沉孔 Ø16×90°' if cone else 'G2  6×通孔 Ø8 背面圆柱沉孔 Ø16 深5'
    items.append(dict(id='g2-' + kind + '-note', type='text', layer='NOTES', height=5, insert=[-100, -315], text=note))
    items.append(dict(id='g2-detail-axis', type='line', layer='CENTER', start=[0, -395], end=[0, -365]))
    entry, far, shoulder = (-390, -370, -386) if cone else (-370, -390, -375)
    for side, sign in [('left', -1), ('right', 1)]:
        points = [[18 * sign, entry], [8 * sign, entry]]
        if not cone:
            points.append([8 * sign, shoulder])
        points.extend([[4 * sign, shoulder], [4 * sign, far], [18 * sign, far]])
        _region(items, 'g2-detail-' + side, points)
    items.append(dimension('g2-' + kind + '-diameter', [-8, entry], [8, entry], [0, entry - 32], 0, 16))
    if cone:
        items.append(dict(id='g2-countersink-angle-dimension', type='angular_dimension', layer='DIMENSIONS',
                          center=[0, -382], start=[-8, entry], end=[8, entry], base=[0, -404], height=4, expected=90))
    else:
        items.append(dimension('g2-counterbore-depth', [8, entry], [8, shoulder], [33, entry], 90, 5))
    _section(items, cone)
    return request


class GroupRecessTests(unittest.TestCase):
    def test_native_dimensions_and_circle_pairing(self):
        for cone in (False, True):
            request = fixture(cone)
            drawing = groups.FlangeGroupsTests.round_trip(request)
            request['entities'].reverse()
            check_flange_groups(request, drawing)
            dims = [item for item in request['entities'] if item['type'].endswith('_dimension')]
            native = {r['dimensionId']: drawing.entitydb[r['handle']] for r in dimension_readings(dims, drawing)}
            kind = 'countersink' if cone else 'counterbore'
            diameter = native[f'g2-{kind}-diameter-dimension']
            self.assertEqual(dimension_label(diameter)[:3], ('<>', 'Ø<>', ('Ø16',)))
            if cone:
                angle = native['g2-countersink-angle-dimension']
                self.assertEqual(angle.dimtype, DIM_ANGULAR_3P)
                self.assertEqual(dimension_label(angle)[2], ('90°',))
                angle.dxf.actual_measurement = 90
            else:
                depth = native['g2-counterbore-depth-dimension']
                self.assertEqual(dimension_label(depth)[2], ('5',))
                depth.dxf.text = '5'
            with self.assertRaises(ValueError):
                check_flange_groups(request, drawing)

    def test_rejects_wrong_layer_linetype_link_and_count(self):
        request = fixture()
        drawing = groups.FlangeGroupsTests.round_trip(request)
        space = drawing.modelspace()
        mouth = next(item for item in request['entities'] if item['layer'] == 'RECESS_REAR')
        mouth['throughHoleId'] = 'g2-hole-1-of-6'
        with self.assertRaisesRegex(ValueError, 'throughHoleId'):
            check_flange_groups(request, drawing)
        del mouth['throughHoleId']
        check_flange_groups(request, drawing)
        circle = space.query('CIRCLE[layer=="RECESS_REAR"]').first
        circle.dxf.layer = 'RECESS_EXTRA'
        with self.assertRaisesRegex(ValueError, 'circle'):
            check_flange_groups(request, drawing)
        circle.dxf.layer = 'RECESS_REAR'
        circle.dxf.linetype = 'CONTINUOUS'
        with self.assertRaisesRegex(ValueError, 'linetype'):
            check_flange_groups(request, drawing)
        space.delete_entity(circle)
        with self.assertRaisesRegex(ValueError, 'circle'):
            check_flange_groups(request, drawing)

    def test_independent_area_and_tangencies(self):
        for cone, cut, tangent, pocket in [(False, 182.94401409318212, 69.28203230275508, 62.44997998398398),
                                           (True, 157.65206692948263, 34.342582322126276, 23.77509812547274)]:
            recipe = fixture(cone)['flange']['recipe']
            group = recipe['additionalGroups'][0]
            for start, gaps, area in [(2, 2, cut), (degrees(asin(4 / 55)), 0, tangent),
                                      (degrees(asin(5 / 55)), 0, pocket), (degrees(asin(8 / 55)), 0, 0)]:
                group['startAngleDegrees'] = start
                count, loss = extra_material_loss(recipe)
                self.assertEqual(count, gaps)
                self.assertAlmostEqual(loss, 2 * area, places=10)

    def test_rejects_wrong_detail_and_cut_profiles(self):
        for key in ('g2-detail-left-section', 'g2-detail-right-hatch', 'web-74-section', 'web--30-hatch'):
            for cone in (False, True):
                request = fixture(cone)
                item = next(item for item in request['entities'] if item['id'] == key)
                item['points'][2][1] -= .05
                with self.subTest(key=key, cone=cone), self.assertRaises(ValueError):
                    groups.FlangeGroupsTests.round_trip(request)

    def test_rejects_wrong_note_and_moved_native_dimensions(self):
        for key in ('g2-countersink-note', 'g2-counterbore-depth-dimension', 'g2-countersink-angle-dimension'):
            request = fixture('countersink' in key)
            item = next(item for item in request['entities'] if item['id'] == key)
            if key.endswith('note'):
                item['text'] = item['text'].replace('正面', '背面')
            else:
                for point in ('start', 'end', 'center', 'base'):
                    if point in item:
                        item[point][0] += 1
            with self.subTest(key=key), self.assertRaises(ValueError):
                groups.FlangeGroupsTests.round_trip(request)

    def test_rejects_conflicts_and_impossible_dimensions(self):
        recipe = fixture()['flange']['recipe']
        group = recipe['additionalGroups'][0]
        for change in (dict(depth=20), dict(diameter=8), dict(face='side')):
            with self.assertRaises(ValueError):
                validate_groups(recipe, [dict(group, counterbore={**group['counterbore'], **change})])
        for change in (dict(blindHole={}), dict(countersink={})):
            with self.assertRaisesRegex(ValueError, 'Conflicting'):
                validate_groups(recipe, [{**group, **change}])
        cone = fixture(True)['flange']['recipe']['additionalGroups'][0]
        cone['countersink']['angleDegrees'] = 10
        with self.assertRaisesRegex(ValueError, 'thickness'):
            validate_groups(recipe, [cone])


if __name__ == '__main__':
    unittest.main()
