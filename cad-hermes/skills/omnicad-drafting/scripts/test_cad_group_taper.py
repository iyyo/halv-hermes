"""B102 taper-pin group projections, independently sampled A-A walls and native dimensions."""

from math import asin, cos, degrees, hypot, radians, sin, sqrt
import unittest

from cad_flange_groups import check_flange_groups, validate_groups
from cad_group_sections import _cuts, extra_material_loss
from cad_readback import dimension_readings
from cad_section import dimension_label
from deliver_drawing import check_features, verify_readback
import test_cad_flange_groups as groups
from test_cad_group_recess import _region
from test_cad_raised_face import dimension


def _section(items: list, start: float, rear: bool, ratio: int) -> None:
    # Fixed interior half-chords for the 2° cut, independent of the Python step calculation.
    samples = {
        20: [3.6408305070675833, 3.778049788486665, 3.9214083988279267],
        10: [3.695286287766687, 3.89276595606063, 4.102911793801363, 4.326964435163594, 4.566313866908973],
        30: [3.6167057007978776, 3.7278751478674916, 3.843081029193322],
    }
    offset, center = 55 * sin(radians(start)), 55 * cos(radians(start))
    radius = 4 + 10 / ratio
    inner, outer = sqrt(16 - offset ** 2), sqrt(radius ** 2 - offset ** 2)
    entry, far = (-200, -220) if rear else (-220, -200)
    for axis, key in [(center, '0-of-1'), (-center, '1-of-2')]:
        if not start:
            items.append(dict(id='g2-section-axis-hole-' + key, type='line', layer='CENTER',
                              start=[axis, -225], end=[axis, -195]))
        for sign in (-1, 1):
            edge = sign * (74 if axis * sign > 0 else -30)
            points = [[edge, entry], [axis + sign * outer, entry]]
            if start:
                for u in reversed(samples[ratio]):
                    depth = 2 * ratio * (radius - hypot(offset, u))
                    points.append([axis + sign * u, entry - depth if rear else entry + depth])
            points.extend([[axis + sign * inner, far], [edge, far]])
            _region(items, f'web-{edge}', points)


def group_taper(rear: bool = False, large_datum: bool = False, ratio: int = 20, centered: bool = False) -> dict:
    request = groups.sample()
    group = request['flange']['recipe']['additionalGroups'][0]
    group.pop('blindHole')
    start = 0 if centered else 2
    large = 8 + 20 / ratio
    nominal = large if large_datum else 8
    pin = dict(face='back' if rear else 'front', datum='large' if large_datum else 'small',
               ratio=ratio, specification='按图', original='锥销孔按图')
    group.update(startAngleDegrees=start, holeDiameter=nominal, taperPin=pin)
    request['layers'].update(TAPER_REAR={'linetype': 'DASHED'}, TAPER_EXTRA={'linetype': 'CONTINUOUS'})
    items = [item for item in request['entities'] if not item['id'].startswith(
        ('g2-blind-', 'g2-detail-', 'g2-hole-dimension', '-74-', '30-'))]
    request['entities'] = items
    holes = [item for item in items if item['layer'] == 'HOLES_REAR']
    for index, hole in enumerate(holes):
        angle = radians(start - 60 * index)
        center = [55 * cos(angle), 55 * sin(angle)]
        hole.update(layer='HOLES_EXTRA', center=center, instanceId=hole['id'], featureId='g2-holes')
        items.append(dict(hole, id='g2-taper-pin-' + hole['id'][3:], radius=large / 2,
                          center=center.copy(), layer='TAPER_REAR' if rear else 'TAPER_EXTRA'))
    pattern = next(item for item in items if item['id'] == 'g2-pattern-note')
    pattern['text'] = f'分度圆 Ø110，首孔 {start}°，顺时针均布'
    face = '背面' if rear else '正面'
    datum = '大端' if large_datum else '小端'
    note = f'G2  6×锥销孔 {face}大端 {datum}基准 Ø{nominal:g} 锥度1:{ratio} 规格按图'
    items.append(dict(id='g2-taper-pin-note', type='text', layer='NOTES', height=5, insert=[-100, -315], text=note))
    items.append(dict(id='g2-detail-axis', type='line', layer='CENTER', start=[0, -398], end=[0, -368]))
    bottom, top = -393, -373
    front, back = (8, large) if rear else (large, 8)
    for side, sign in [('left', -1), ('right', 1)]:
        edge = sign * (10 + large / 2)
        points = [[edge, bottom], [sign * front / 2, bottom], [sign * back / 2, top], [edge, top]]
        if sign > 0:
            points.reverse()
        _region(items, 'g2-detail-' + side, points)
    for diameter, y, base in [(front, bottom, -409), (back, top, -357)]:
        name = 'g2-hole' if diameter == nominal else 'g2-taper-other'
        field = 'holeDiameter' if diameter == nominal else 'taperPin.otherDiameter'
        item = dimension(name, [-diameter / 2, y], [diameter / 2, y], [0, base], 0, diameter)
        item['source'] = 'flange.recipe.additionalGroups.0.' + field
        items.append(item)
    _section(items, start, rear, ratio)
    return request


def _add_primary_pin(request: dict) -> None:
    recipe = request['flange']['recipe']
    recipe['taperPin'] = dict(face='back', datum='small', ratio=20, specification='按图')
    request['layers']['TAPER_PIN'] = {'linetype': 'DASHED'}
    items = request['entities']
    for item in items.copy():
        if item['layer'] == 'HOLES':
            items.append(dict(item, id='taper-pin-' + item['id'], radius=6.5, layer='TAPER_PIN'))
        for point in item.get('points', []):
            if point[1] == -200 and abs(point[0]) in (74, 86):
                point[0] += .5 if point[0] in (-74, 86) else -.5
    items.append(dimension('taper-other', [73.5, -200], [86.5, -200], [80, -184], 0, 13))
    items.append(dict(id='taper-pin-note', type='text', layer='NOTES', height=5, insert=[-100, -270],
                      text='4×锥销孔 背面大端 小端基准 Ø12 锥度1:20 规格按图'))


class GroupTaperTests(unittest.TestCase):
    def test_native_datum_alternate_and_pitch(self):
        for rear, datum, ratio in [(False, False, 20), (True, False, 10), (False, True, 20),
                                   (True, True, 10), (False, False, 30)]:
            with self.subTest(rear=rear, datum=datum, ratio=ratio):
                request = group_taper(rear, datum, ratio)
                drawing = groups.FlangeGroupsTests.round_trip(request)
                request['entities'].reverse()
                check_features(request, drawing)
                dims = [item for item in request['entities'] if item['type'] == 'linear_dimension']
                rows = {r['dimensionId']: r for r in dimension_readings(dims, drawing)}
                large = 8 + 20 / ratio
                large_text = '8.66666667' if ratio == 30 else f'{large:g}'
                for key, diameter, label in [('g2-hole', large if datum else 8, '6×Ø' + (large_text if datum else '8')),
                                             ('g2-taper-other', 8 if datum else large, 'Ø8' if datum else 'Ø' + large_text)]:
                    row = rows[key + '-dimension']
                    native = drawing.entitydb[row['handle']]
                    self.assertAlmostEqual(row['value'], diameter, places=12)
                    self.assertEqual(dimension_label(native)[2], (label,))
                    self.assertGreater(abs(row['anchor'][1] - native.dxf.defpoint.y), 4)
                self.assertEqual(rows['g2-pitch-dimension']['value'], 110)

    def test_primary_and_additional_full_thickness_walls(self):
        request = group_taper(centered=True)
        _add_primary_pin(request)
        drawing = groups.FlangeGroupsTests.round_trip(request)
        check_features(request, drawing)
        self.assertEqual(extra_material_loss(request['flange']['recipe']), (2, 340))

    def test_mixed_equal_pitch_and_instance_binding(self):
        request = group_taper()
        groups.add_through_group(request)
        recipe = request['flange']['recipe']
        recipe['additionalGroups'][1]['startAngleDegrees'] = 30
        items = {item['id']: item for item in request['entities']}
        x, y = 55 * cos(radians(30)), 27.5
        items['g17-hole-0-of-1']['center'] = [x, y]
        items['g17-hole-1-of-2']['center'] = [-x, -y]
        items['g17-hole-dimension'].update(start=[x - 3, y], end=[x + 3, y], base=[x, y + 17])
        items['g17-pattern-note']['text'] = '分度圆 Ø110，首孔 30°，逆时针均布'
        drawing = groups.FlangeGroupsTests.round_trip(request)
        mouth = items['g2-taper-pin-hole-0-of-1']
        for field, wrong in [('instanceId', 'g2-hole-1-of-6'), ('featureId', 'g17-holes')]:
            original = mouth[field]
            mouth[field] = wrong
            with self.assertRaisesRegex(ValueError, 'instance'):
                check_flange_groups(request, drawing)
            mouth[field] = original
        recipe['additionalGroups'][0].pop('taperPin')
        with self.assertRaises(ValueError):
            check_flange_groups(request, drawing)

    def test_tangent_and_shallow_pocket_chord_error(self):
        recipe = group_taper()['flange']['recipe']
        group = recipe['additionalGroups'][0]
        group['holeCount'] = 1
        for offset, gaps, loss in [(4, 1, 54.308953094103146), (4.01, 0, 52.73215644304634),
                                   (4.25, 0, 19.597404202031473), (4.5, 0, 0)]:
            group['startAngleDegrees'] = degrees(asin(offset / 55))
            count, area = extra_material_loss(recipe)
            self.assertEqual(count, gaps)
            self.assertAlmostEqual(area, loss, places=10)
            for cut in _cuts(recipe):
                self.assertFalse(cut.centered)
                for wall in cut.paths:
                    self.assertLessEqual(len(wall) + 4, 128)
                    for (x, y), (a, b) in zip(wall, wall[1:]):
                        mid = (x + a) / 2 - cut.x
                        exact = 40 * (4.5 - hypot(mid, offset))
                        self.assertLessEqual(abs(exact - (y + b) / 2), .005)

    def test_rejects_wrong_datum_origin_source_note_or_wall(self):
        for key in ('g2-hole-dimension', 'g2-taper-other-dimension', 'g2-taper-pin-note', 'g2-detail-left-section',
                    'g2-detail-right-hatch', 'web-74-section', 'web--30-hatch'):
            request = group_taper()
            item = next(item for item in request['entities'] if item['id'] == key)
            if key.endswith('note'):
                item['text'] = item['text'].replace('按图', '其他')
            elif key == 'g2-hole-dimension':
                item['source'] = 'flange.recipe.additionalGroups.1.holeDiameter'
            elif key.endswith('dimension'):
                item['start'][1] += 20
                item['end'][1] += 20
            else:
                item['points'][2][0] += .01
            with self.subTest(key=key), self.assertRaises(ValueError):
                groups.FlangeGroupsTests.round_trip(request)

    def test_rejects_restored_linetype_circle_and_measurement_changes(self):
        request = group_taper(True, ratio=10)
        drawing = groups.FlangeGroupsTests.round_trip(request)
        source = groups.FlangeGroupsTests.round_trip(request)
        layer = drawing.layers.get('TAPER_REAR')
        layer.dxf.linetype = 'CONTINUOUS'
        with self.assertRaisesRegex(ValueError, 'CIRCLE'):
            verify_readback(source, drawing)
        with self.assertRaisesRegex(ValueError, 'linetype'):
            check_flange_groups(request, drawing)
        layer.dxf.linetype = 'DASHED'
        circle = drawing.modelspace().query('CIRCLE[layer=="TAPER_REAR"]').first
        circle.dxf.radius = 4
        with self.assertRaisesRegex(ValueError, 'circle'):
            check_flange_groups(request, drawing)
        circle.dxf.radius = 5
        dims = [item for item in request['entities'] if item['type'] == 'linear_dimension']
        row = next(r for r in dimension_readings(dims, drawing) if r['dimensionId'] == 'g2-taper-other-dimension')
        native = drawing.entitydb[row['handle']]
        native.dxf.actual_measurement = 9
        with self.assertRaisesRegex(ValueError, 'cached'):
            check_flange_groups(request, drawing)
        native.dxf.actual_measurement = 10
        native.dxf.text = 'Ø10'
        with self.assertRaisesRegex(ValueError, 'editable'):
            check_flange_groups(request, drawing)

    def test_rejects_conflicts_invalid_pin_and_large_end_overlap(self):
        recipe = group_taper()['flange']['recipe']
        group = recipe['additionalGroups'][0]
        for field in ('blindHole', 'counterbore', 'countersink'):
            with self.assertRaisesRegex(ValueError, 'Conflicting'):
                validate_groups(recipe, [{**group, field: {}}])
        for change in (dict(face='left'), dict(datum='none'), dict(ratio=True), dict(specification=''),
                       dict(ratio=2, datum='large'), dict(ratio=0)):
            with self.assertRaisesRegex(ValueError, 'taper pin'):
                validate_groups(recipe, [dict(group, taperPin={**group['taperPin'], **change})])
        with self.assertRaisesRegex(ValueError, 'thickness'):
            validate_groups(dict(recipe, thickness=None), [group])
        # Clearance at the small end only: (160 - 139.5) / 2 = 10.25 mm between centres.
        with self.assertRaisesRegex(ValueError, 'Overlapping'):
            validate_groups(recipe, [dict(group, pitchDiameter=139.5, startAngleDegrees=0)])

    def test_large_end_tangency_tolerance_for_pitch_and_phase(self):
        recipe = group_taper()['flange']['recipe']
        group = recipe['additionalGroups'][0]
        tangent = 2 * degrees(asin(21 / 320))
        for gap in (0, 1e-13):
            for pitch, angle in [(139 - gap, 0), (160, tangent + gap)]:
                with self.subTest(pitch=pitch, angle=angle), self.assertRaisesRegex(ValueError, 'Overlapping'):
                    validate_groups(recipe, [dict(group, pitchDiameter=pitch, startAngleDegrees=angle)])
        for pitch, angle in [(139 - 1e-12, 0), (160, tangent + 1e-12)]:
            validate_groups(recipe, [dict(group, pitchDiameter=pitch, startAngleDegrees=angle)])


if __name__ == '__main__':
    unittest.main()
