"""Independent end-view pitch-circle fixtures, mutations and native DWG readback."""

from copy import deepcopy
import json
from math import cos, gcd, radians, sin
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from cad_flange_groups import check_flange_groups
from cad_section import circle_linetype
from deliver_drawing import build_dxf, main, read_drawing, verify_readback
from test_cad_flange_groups import add_through_group
from test_cad_flange_pattern import diagram
from test_cad_raised_face import dimension
from test_cad_section import tool


def end_view(*, pitch=True, multi=False, patterns=False, count=4):
    diameter = 8 if count == 4 else 0.1
    start = -15
    recipe = dict(units='mm', kind='bored', outerDiameter=200, boreDiameter=60, holeCount=count,
                  pitchDiameter=110, holeDiameter=diameter, direction='clockwise', startAngleDegrees=start)
    layers = {'CENTER': dict(color=7, weight=18, linetype='CENTER')} if pitch or multi else {}
    entities = [
        dict(id='outer', type='circle', layer='OUTLINE', center=[0, 0], radius=100),
        dict(id='bore', type='circle', layer='OUTLINE', center=[0, 0], radius=30),
        dimension('outer', [-100, 0], [100, 0], [0, 117], 0, 200),
        dimension('bore', [0, -30], [0, 30], [15, 0], 90, 60),
        dimension('pitch', [-55, 0], [55, 0], [0, -117], 0, 110),
    ]
    linked = ['pitch-dimension']
    for index in range(count):
        divisor = gcd(index, count)
        key = f'hole-{index // divisor}-of-{count // divisor}'
        angle = radians(start - 360 * index / count)
        x, y = 55 * cos(angle), 55 * sin(angle)
        entities.append(dict(id=key, type='circle', layer='HOLES', center=[x, y], radius=diameter / 2))
        linked.append(key)
        if index == 0:
            edges = [x - diameter / 2, y], [x + diameter / 2, y]
            entities.append(dimension('hole', *edges, [x, y + diameter], 0, diameter))
    if pitch:
        entities.append(dict(id='pitch-circle', type='circle', layer='CENTER', center=[0, 0],
                             radius=55, source='法兰端视参数'))
        linked.append('pitch-circle')
    request = dict(flange=dict(recipe=recipe), layers=layers, entities=entities,
                   requirements=[dict(id='pitch', scope='required', entities=linked)])
    if multi:
        recipe['additionalGroups'] = []
        add_through_group(request)
    if patterns:
        diagram(request, start)
        if multi:
            diagram(request, 60, 1)
    return request


class EndPitchTests(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.path = self.root / 'source' / 'drawing.dxf'

    def build(self, request):
        (self.root / 'input.json').write_text(json.dumps(request), encoding='utf8')
        with patch('deliver_drawing.cad_symbol_font_path', return_value=Path('STXIHEI.TTF')):
            source = build_dxf(self.root, self.path, Path('simhei.ttf'))
        drawing = read_drawing(self.path)
        verify_readback(source, drawing)
        check_flange_groups(request, drawing)
        return drawing

    def test_single_and_same_pitch_groups_with_both_legacy_layouts(self):
        for multi in (False, True):
            for pitch in (False, True):
                for patterns in (False, True):
                    with self.subTest(multi=multi, pitch=pitch, patterns=patterns):
                        request = end_view(multi=multi, pitch=pitch, patterns=patterns)
                        drawing = self.build(request)
                        circles = drawing.modelspace().query('CIRCLE[layer=="CENTER"]')
                        self.assertEqual(len(circles), int(multi) + int(pitch))
                        request['entities'].reverse()
                        check_flange_groups(request, drawing)
                        if circles:
                            drawing.modelspace().delete_entity(circles.first)
                            with self.assertRaisesRegex(ValueError, 'pitch-circle'):
                                check_flange_groups(request, drawing)

    def test_native_centers_hole_positions_and_diameters(self):
        request = end_view(multi=True)
        self.build(request)
        for layer in ('HOLES', 'HOLES_EXTRA', 'CENTER'):
            for field, value in [('center', (0.01, 0)), ('radius', 54.99), ('extrusion', (0, 0, -1)),
                                 ('invisible', 1), ('layer', 'OUTLINE')]:
                drawing = read_drawing(self.path)
                circle = drawing.modelspace().query(f'CIRCLE[layer=="{layer}"]').first
                circle.dxf.set(field, value)
                with self.subTest(layer=layer, field=field), self.assertRaises(ValueError):
                    check_flange_groups(request, drawing)
        drawing = read_drawing(self.path)
        holes = drawing.modelspace().query('CIRCLE[layer=="HOLES"]')
        holes.last.dxf.center = holes.first.dxf.center
        with self.assertRaises(ValueError):
            check_flange_groups(request, drawing)

    def test_center_pattern_override_and_layer_changes(self):
        request = end_view()
        self.build(request)
        for target, field, value in [('circle', 'linetype', 'CONTINUOUS'), ('circle', 'ltscale', 2),
                                     ('layer', 'linetype', 'CONTINUOUS'), ('layer', 'lineweight', 50),
                                     ('layer', 'color', 3)]:
            drawing = read_drawing(self.path)
            entity = (drawing.layers.get('CENTER') if target == 'layer'
                      else drawing.modelspace().query('CIRCLE[layer=="CENTER"]').first)
            entity.dxf.set(field, value)
            with self.subTest(target=target, field=field), self.assertRaises(ValueError):
                check_flange_groups(request, drawing)
        drawing = read_drawing(self.path)
        drawing.linetypes.get('CENTER').setup_pattern([9, 6, -3])
        with self.assertRaisesRegex(ValueError, 'linetype'):
            check_flange_groups(request, drawing)

    def test_stale_circle_geometry_and_requirement_cannot_be_downgraded_to_legacy(self):
        request = end_view()
        drawing = self.build(request)
        for update in [dict(center=[0, 1]), dict(radius=54), dict(layer='HOLES'), dict(source='g17')]:
            changed = deepcopy(request)
            changed['entities'][-1].update(update)
            with self.subTest(update=update), self.assertRaises(ValueError):
                check_flange_groups(changed, drawing)
        with self.assertRaises(ValueError):
            check_flange_groups(end_view(pitch=False), drawing)
        request['requirements'][0]['id'] = 'hole'
        with self.assertRaisesRegex(ValueError, 'requirement'):
            check_flange_groups(request, drawing)
        request['entities'].pop()
        with self.assertRaisesRegex(ValueError, 'referenced'):
            self.build(request)

    def test_single_legacy_and_current_reject_wrong_phase_or_hole_identity(self):
        for pitch in (False, True):
            request = end_view(pitch=pitch)
            drawing = self.build(request)
            for key, value in [('startAngleDegrees', 75), ('direction', 'counterclockwise'), ('holeCount', 3)]:
                changed = deepcopy(request)
                changed['flange']['recipe'][key] = value
                with self.subTest(pitch=pitch, key=key), self.assertRaises(ValueError):
                    check_flange_groups(changed, drawing)
            holes = drawing.modelspace().query('CIRCLE[layer=="HOLES"]')
            holes.last.dxf.center = holes.last.dxf.center.rotate_deg(1)
            with self.assertRaises(ValueError):
                check_flange_groups(request, drawing)

    def test_full_legacy_entity_budget_still_checks_all_holes(self):
        request = end_view(pitch=False, count=1994)
        self.assertEqual(len(request['entities']), 2000)
        drawing = self.build(request)
        space = drawing.modelspace()
        space.delete_entity(space.query('CIRCLE[layer=="HOLES"]').last)
        with self.assertRaises(ValueError):
            check_flange_groups(request, drawing)

    @unittest.skipUnless(tool('dxf2dwg') and tool('dwgread'), 'Requires LibreDWG')
    def test_libredwg_equal_pitch_circles_remain_independent(self):
        request = end_view(multi=True, patterns=True)
        self.build(request)
        args = ['deliver_drawing.py', str(self.root), 'convert', '--name', 'pitch',
                '--converter', tool('dxf2dwg'), '--reader', tool('dwgread')]
        with patch('sys.argv', args), patch('deliver_drawing.autocad_2019_console', return_value=None):
            main()
        drawing = read_drawing(self.root / 'readback.dxf')
        circles = drawing.modelspace().query('CIRCLE[layer=="CENTER"]')
        self.assertEqual(len({circle.dxf.handle for circle in circles}), 2)
        for circle in circles:
            self.assertEqual(circle_linetype(circle)[2:], ('CENTER', (20, 12, -3, 2, -3)))
            self.assertEqual(circle.dxf.center, (0, 0, 0))
            self.assertEqual(circle.dxf.radius, 55)
        report = json.loads((self.root / 'readback.json').read_text(encoding='utf8'))
        self.assertEqual({row['dimensionId'] for row in report['dimensions']},
                         {item['id'] for item in request['entities'] if item['type'].endswith('_dimension')})
        drawing.modelspace().delete_entity(circles.last)
        with self.assertRaises(ValueError):
            check_flange_groups(request, drawing)
