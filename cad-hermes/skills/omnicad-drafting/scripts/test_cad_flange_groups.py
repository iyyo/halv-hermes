"""B102 independent DXF round trips and native readback mutations."""

from copy import deepcopy
import json
from math import cos, gcd, radians, sin
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from cad_flange_groups import check_flange_groups, validate_groups
from cad_readback import dimension_readings
from cad_section import dimension_label
from deliver_drawing import build_dxf, read_drawing, verify_readback
from test_cad_raised_face import dimension


def sample():
    group = dict(id='g2', holeCount=6, holeDiameter=8, pitchDiameter=110, startAngleDegrees=30,
                 direction='clockwise', blindHole=dict(face='back', depth=8, tipDepth=2))
    recipe = dict(outerDiameter=200, boreDiameter=60, thickness=20, holeCount=4, holeDiameter=12,
                  pitchDiameter=160, startAngleDegrees=0, direction='counterclockwise', additionalGroups=[group])
    layers = {'HOLES_REAR': {'linetype': 'DASHED'}, 'CENTER': {'linetype': 'CENTER'}}
    entities = [
        dimension('hole', [74, -220], [86, -220], [80, -240], 0, 12),
        dimension('pitch', [-80, 0], [80, 0], [0, 118], 0, 160),
        dimension('thickness', [-100, -220], [-100, -200], [-120, -220], 90, 20),
        dimension('g2-pitch', [0, -55], [0, 55], [145, 0], 90, 110),
        dimension('g2-blind-depth', [4, -350], [4, -358], [29, -350], 90, 8),
        dimension('g2-blind-tip-depth', [4, -358], [0, -360], [49, -358], 90, 2),
        dict(id='g2-blind-note', type='text', layer='NOTES', height=5, insert=[-100, -315],
             text='G2  6×背面盲孔 Ø8 圆柱深8 钻尖深2'),
        dict(id='g2-pattern-note', type='text', layer='NOTES', height=4, insert=[-100, -327],
             text='分度圆 Ø110，首孔 30°，顺时针均布'),
        dict(id='g2-detail-axis', type='line', layer='CENTER', start=[0, -375], end=[0, -345]),
    ]
    for prefix, layer, pitch, radius, count, start, step in (
            ('', 'HOLES', 80, 6, 4, 0, 90), ('g2-', 'HOLES_REAR', 55, 4, 6, 30, -60)):
        entities.append(dict(id=prefix + 'pitch-circle', type='circle', layer='CENTER', center=[0, 0], radius=pitch))
        for index in range(count):
            divisor = gcd(index, count)
            key = prefix + f'hole-{index // divisor}-of-{count // divisor}'
            angle = radians(start + index * step)
            x, y = pitch * cos(angle), pitch * sin(angle)
            entities.append(dict(id=key, type='circle', layer=layer, center=[x, y], radius=radius))
            if prefix and index == 0:
                entities.append(dimension('g2-hole', [x - 4, y], [x + 4, y], [x, y + 18], 0, 8))
    for key, x in [('0-of-1', 80), ('1-of-2', -80)]:
        entities.append(dict(id='section-axis-hole-' + key, type='line', layer='CENTER',
                             start=[x, -225], end=[x, -195]))

    def boundary(prefix, points):
        entities.append(dict(id=prefix + 'section', type='polyline', layer='SECTION', points=points, closed=True))
        entities.append(dict(id=prefix + 'hatch', type='hatch', layer='HATCH', points=deepcopy(points)))

    for left, right in [(-100, -86), (-74, -30), (30, 74), (86, 100)]:
        boundary(str(left) + '-', [[left, -220], [right, -220], [right, -200], [left, -200]])
    boundary('g2-detail-', [[-14, -350], [-4, -350], [-4, -358], [0, -360], [4, -358], [4, -350],
                            [14, -350], [14, -370], [-14, -370]])
    return dict(flange=dict(recipe=recipe), entities=entities, layers=layers)


def add_through_group(request):
    group = dict(id='g17', holeCount=2, holeDiameter=6, pitchDiameter=110,
                 startAngleDegrees=60, direction='counterclockwise')
    x, y = 27.5, 55 * sin(radians(60))
    request['flange']['recipe']['additionalGroups'].append(group)
    request['entities'].extend([
        dict(id='g17-pitch-circle', type='circle', layer='CENTER', center=[0, 0], radius=55),
        dict(id='g17-hole-0-of-1', type='circle', layer='HOLES_EXTRA', center=[x, y], radius=3),
        dict(id='g17-hole-1-of-2', type='circle', layer='HOLES_EXTRA', center=[-x, -y], radius=3),
        dimension('g17-pitch', [0, -55], [0, 55], [169, 0], 90, 110),
        dimension('g17-hole', [x - 3, y], [x + 3, y], [x, y + 17], 0, 6),
        dict(id='g17-hole-note', type='text', layer='NOTES', height=5, insert=[-100, -425], text='G17  2×通孔 Ø6'),
        dict(id='g17-pattern-note', type='text', layer='NOTES', height=4, insert=[-100, -437],
             text='分度圆 Ø110，首孔 60°，逆时针均布'),
    ])


class FlangeGroupsTests(unittest.TestCase):
    @staticmethod
    def round_trip(request):
        with TemporaryDirectory() as folder:
            root = Path(folder)
            (root / 'input.json').write_text(json.dumps(request), encoding='utf8')
            path = root / 'source.dxf'
            with patch('deliver_drawing.cad_symbol_font_path', return_value=Path('STXIHEI.TTF')):
                source = build_dxf(root, path, Path('simhei.ttf'))
            restored = read_drawing(path)
            verify_readback(source, restored)
            check_flange_groups(request, restored)
            return restored

    def test_native_labels_and_reordered_instances(self):
        request = sample()
        drawing = self.round_trip(request)
        request['entities'].reverse()
        check_flange_groups(request, drawing)
        dimensions = [item for item in request['entities'] if item['type'] == 'linear_dimension']
        labels = {row['dimensionId']: dimension_label(drawing.entitydb[row['handle']])[2]
                  for row in dimension_readings(dimensions, drawing)}
        self.assertEqual(labels['hole-dimension'], ('4×Ø12',))
        self.assertEqual(labels['g2-hole-dimension'], ('6×Ø8',))
        self.assertEqual(labels['g2-pitch-dimension'], ('PCD Ø110',))
        self.assertEqual(labels['g2-blind-depth-dimension'], ('8',))
        self.assertEqual(labels['g2-blind-tip-depth-dimension'], ('2',))
        drawing.modelspace().query('DIMENSION').first.dxf.text = '12'
        with self.assertRaisesRegex(ValueError, 'editable'):
            check_flange_groups(request, drawing)

    def test_same_pitch_different_phase_and_missing_pitch_circle(self):
        request = sample()
        add_through_group(request)
        drawing = self.round_trip(request)
        space = drawing.modelspace()
        space.delete_entity(space.query('CIRCLE[layer=="CENTER"]').last)
        with self.assertRaisesRegex(ValueError, 'pitch-circle'):
            check_flange_groups(request, drawing)

    def test_same_layer_and_pitch_with_reordered_groups(self):
        request = sample()
        add_through_group(request)
        groups = request['flange']['recipe']['additionalGroups']
        groups[0].pop('blindHole')
        groups.reverse()
        request['entities'] = [item for item in request['entities']
                               if not item['id'].startswith(('g2-detail-', 'g2-blind-'))]
        for item in request['entities']:
            if item['layer'] == 'HOLES_REAR':
                item['layer'] = 'HOLES_EXTRA'
        request['entities'].append(dict(id='g2-hole-note', type='text', layer='NOTES',
                                        height=5, insert=[-100, -315], text='G2  6×通孔 Ø8'))
        drawing = self.round_trip(request)
        holes = drawing.modelspace().query('CIRCLE[layer=="HOLES_EXTRA"]')
        holes.last.dxf.center = holes.first.dxf.center
        with self.assertRaisesRegex(ValueError, 'circle'):
            check_flange_groups(request, drawing)

    def test_wrong_phase_layer_pattern_and_extra_circle(self):
        request = sample()
        drawing = self.round_trip(request)
        space = drawing.modelspace()
        circle = space.query('CIRCLE[layer=="HOLES_REAR"]').first
        original = circle.dxf.center
        circle.dxf.center = (55, 0)
        with self.assertRaisesRegex(ValueError, 'circle'):
            check_flange_groups(request, drawing)
        circle.dxf.center = original
        drawing.layers.get('HOLES_REAR').dxf.linetype = 'CONTINUOUS'
        with self.assertRaisesRegex(ValueError, 'linetype'):
            check_flange_groups(request, drawing)
        drawing.layers.get('HOLES_REAR').dxf.linetype = 'DASHED'
        space.add_entity(circle.copy())
        with self.assertRaisesRegex(ValueError, 'count'):
            check_flange_groups(request, drawing)

    def test_invalid_group_identity_direction_and_limit(self):
        request = sample()
        drawing = self.round_trip(request)
        for field, value in [('id', 'g1'), ('id', 'g01'), ('id', 'g1000000'), ('holeCount', 1991),
                             ('direction', 'counterclockwise')]:
            changed = deepcopy(request)
            changed['flange']['recipe']['additionalGroups'][0][field] = value
            with self.subTest(field=field, value=value), self.assertRaises(ValueError):
                check_flange_groups(changed, drawing)

    def test_detail_wall_hatch_and_depth_binding(self):
        for key in ('g2-detail-section', 'g2-detail-hatch', 'g2-detail-axis', 'g2-blind-depth-dimension'):
            request = sample()
            item = next(item for item in request['entities'] if item['id'] == key)
            if 'points' in item:
                item['points'][3][1] -= 1
            else:
                item['start'][0] += 1
                item['end'][0] += 1
            with self.subTest(key=key), self.assertRaises(ValueError):
                self.round_trip(request)

    def test_flat_front_detail_omits_tip(self):
        request = sample()
        request['flange']['recipe']['additionalGroups'][0]['blindHole'] = dict(face='front', depth=8, tipDepth=0)
        for item in request['entities']:
            if item['layer'] == 'HOLES_REAR':
                item['layer'] = 'HOLES_EXTRA'
            if item['id'] == 'g2-blind-note':
                item['text'] = 'G2  6×正面盲孔 Ø8 圆柱深8 平底'
            if item['id'] in ('g2-detail-section', 'g2-detail-hatch'):
                item['points'].pop(3)
                for point in item['points']:
                    point[1] = -720 - point[1]
            if item['id'] == 'g2-blind-depth-dimension':
                item.update(start=[4, -370], end=[4, -362], base=[29, -370])
        with self.assertRaisesRegex(ValueError, 'Unexpected flange group dimensions'):
            self.round_trip(request)
        request['entities'] = [item for item in request['entities'] if item['id'] != 'g2-blind-tip-depth-dimension']
        self.round_trip(request)

    def test_limit_duplicate_and_removed_group(self):
        request = sample()
        recipe = request['flange']['recipe']
        groups = recipe['additionalGroups']
        validate_groups(recipe, [dict(groups[0], holeCount=1990)])
        with self.assertRaisesRegex(ValueError, 'duplicate'):
            validate_groups(recipe, groups * 2)
        drawing = self.round_trip(request)
        recipe.pop('additionalGroups')
        with self.assertRaisesRegex(ValueError, 'Stale'):
            check_flange_groups(request, drawing)


if __name__ == '__main__':
    unittest.main()
