"""B104 first-hole references and machining dimensions share one native dimension index."""

from copy import deepcopy
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from ezdxf.math import Vec2

from cad_readback import dimension_readings
from deliver_drawing import build_dxf, check_features, main, read_drawing, verify_readback
from test_cad_angular import native_flange
from test_cad_blind_hole import sample as blind
from test_cad_countersink import flange as legacy_cone
from test_cad_flange_groups import add_through_group, sample as groups
from test_cad_group_recess import fixture as recess
from test_cad_group_taper import group_taper
from test_cad_section import tool
from test_cad_taper_pin import sample as taper


def rotate(request, degrees):
    recipe = request['flange']['recipe']
    delta = degrees - recipe['startAngleDegrees']
    recipe['startAngleDegrees'] = degrees
    for item in request['entities']:
        if item['type'] == 'circle':
            item['center'] = list(Vec2(item['center']).rotate_deg(delta))
    return request


def diagram(request, signed, index=0):
    recipe = request['flange']['recipe']
    group = recipe['additionalGroups'][index - 1] if index else recipe
    size = recipe['outerDiameter']
    name = group['id'] if index else 'g1'
    prefix = 'pattern-' + name + '-'
    first = (name + '-' if index else '') + 'hole-0-of-1'
    source = 'flange.recipe' + (f'.additionalGroups.{index - 1}' if index else '') + '.startAngleDegrees'
    sense = '顺时针' if group['direction'] == 'clockwise' else '逆时针'
    statement = f"{name.upper()} 首孔 {group['startAngleDegrees']}°（+X 起算）{sense}排孔"
    center = Vec2(index * size, size)
    height = size * 0.018
    rows = [dict(id=prefix + 'note', source=source, type='text', layer='NOTES', text=statement,
                 height=min(height, size * 0.52 / len(statement)), insert=list(center + Vec2(-0.2, 0.2) * size))]
    if signed is not None:
        zero = list(center + Vec2(size * 0.15, 0))
        ray = list(center + Vec2.from_deg_angle(signed, size * 0.15))
        for suffix, point in [('axis', zero), ('first', ray)]:
            rows.append(dict(id=prefix + suffix, source=source, type='line', layer='DIMENSIONS',
                             start=list(center), end=point))
        start, end = (ray, zero) if signed < 0 else (zero, ray)
        rows.append(dict(id=prefix + 'angle-dimension', source=source, type='angular_dimension', layer='DIMENSIONS',
                         center=list(center), start=start, end=end, expected=abs(signed), height=height,
                         base=list(center + Vec2.from_deg_angle(signed / 2, size * 0.12))))
    request['entities'].extend(rows)
    request.setdefault('requirements', []).append(dict(id=prefix + 'angle', source=source, scope='reference',
                                                       statement=statement, entities=[first, *(r['id'] for r in rows)]))
    return request


class PatternTests(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.path = self.root / 'source' / 'drawing.dxf'

    def build(self, request):
        (self.root / 'input.json').write_text(json.dumps(request), encoding='utf8')
        with patch('deliver_drawing.cad_symbol_font_path', return_value=Path('STXIHEI.TTF')):
            return build_dxf(self.root, self.path, Path('simhei.ttf'))

    def readings(self, request):
        source = self.build(request)
        restored = read_drawing(self.path)
        verify_readback(source, restored)
        check_features(request, restored)
        items = [item for item in request['entities'] if item['type'].endswith('_dimension')]
        rows = dimension_readings(items[::-1], restored)
        return {row['dimensionId']: row['value'] for row in rows if 'angle' in row['dimensionId']}

    def test_signed_shortest_angle_and_primary_features(self):
        for request, bearing, sector in [(blind(), 270, -90), (blind(True), -270, 90),
                                         (taper(), -0.01, -0.01), (taper(True, True), 179.99, 179.99),
                                         (legacy_cone(True), 359.87654321, -0.12345679)]:
            with self.subTest(bearing=bearing):
                values = self.readings(diagram(rotate(request, bearing), sector))
                self.assertEqual(list(values), ['pattern-g1-angle-dimension'])
                self.assertAlmostEqual(values['pattern-g1-angle-dimension'], abs(sector), places=9)

    def test_archived_and_zero_have_no_diagram(self):
        for degrees in (0, -360, 360, 30):
            self.assertEqual(self.readings(rotate(blind(), degrees)), {})
        for degrees in (0, -360, 360):
            with self.assertRaises(ValueError):
                self.build(diagram(rotate(blind(), degrees), None))

    def test_text_only_keeps_machining_reading(self):
        for degrees in (180, -180, 179.991, 0.009, 12.123456789):
            request = diagram(rotate(native_flange(), degrees), None)
            values = self.readings(request)
            self.assertEqual(list(values), ['countersink-angle-dimension'])
            self.assertAlmostEqual(values['countersink-angle-dimension'], 90)
            with self.assertRaises(ValueError):
                self.build(diagram(rotate(blind(), degrees), 45))

    def test_additional_groups_bind_real_ids_and_keep_detail_angles(self):
        request = groups()
        add_through_group(request)
        diagram(request, 30, 1)
        with self.assertRaises(ValueError):
            self.build(request)
        values = self.readings(diagram(request, 60, 2))
        self.assertAlmostEqual(values['pattern-g17-angle-dimension'], 60)
        self.assertAlmostEqual(values['pattern-g2-angle-dimension'], 30)
        for request in (recess(), recess(True), group_taper()):
            values = self.readings(diagram(request, 2, 1))
            self.assertAlmostEqual(values['pattern-g2-angle-dimension'], 2)
            if 'countersink' in request['flange']['recipe']['additionalGroups'][0]:
                self.assertAlmostEqual(values['g2-countersink-angle-dimension'], 90)

    def test_incomplete_mislinked_or_inverted_reference_rejected(self):
        original = diagram(rotate(blind(), -45), -45)
        for index, change in [(-1, dict(height=2)), (-1, dict(layer='NOTES')), (-1, dict(id='other-angle')),
                              (-2, dict(end=[10, 110])), (-3, dict(source='holeDiameter')),
                              (-4, dict(text='首孔 45°')), (1, dict(center=[35, 0]))]:
            request = deepcopy(original)
            request['entities'][index].update(change)
            with self.subTest(change=change), self.assertRaises(ValueError):
                self.build(request)
        for change in [dict(scope='required'), dict(entities=['hole-0-of-1']), dict(source='other')]:
            request = deepcopy(original)
            request['requirements'][0].update(change)
            with self.assertRaises(ValueError):
                self.build(request)
        with self.assertRaises(ValueError):
            self.build(diagram(rotate(blind(), -45), 45))
        with self.assertRaises(ValueError):
            self.build(diagram(rotate(blind(), -45), None))
        original['entities'] = original['entities'][:-4]
        with self.assertRaises(ValueError):
            self.build(original)

    def test_native_tampering_even_when_numeric_angle_matches(self):
        request = diagram(rotate(native_flange(), 90), 90)
        self.build(request)
        with self.assertRaisesRegex(ValueError, 'Unlinked'):
            check_features(rotate(native_flange(), 90), read_drawing(self.path))
        for kind, field, value in [('LINE', 'end', (1, 140)), ('TEXT', 'text', 'G1 首孔 -90°'),
                                   ('DIMENSION', 'text', '90°'), ('DIMENSION', 'actual_measurement', 90),
                                   ('DIMENSION', 'defpoint4', (0, 141)), ('DIMENSION', 'linetype', 'DASHED')]:
            restored = read_drawing(self.path)
            restored.modelspace().query(kind)[-1].dxf.set(field, value)
            with self.subTest(field=field), self.assertRaises(ValueError):
                check_features(request, restored)

    @unittest.skipUnless(tool('dxf2dwg') and tool('dwgread'), 'Requires LibreDWG')
    def test_libredwg_same_angle_distinct_handles(self):
        self.build(diagram(rotate(native_flange(), 270), -90))
        args = ['deliver_drawing.py', str(self.root), 'convert', '--name', 'pattern',
                '--converter', tool('dxf2dwg'), '--reader', tool('dwgread')]
        with patch('sys.argv', args), patch('deliver_drawing.autocad_2019_console', return_value=None):
            main()
        report = json.loads((self.root / 'readback.json').read_text(encoding='utf8'))
        rows = {row['dimensionId']: row for row in report['dimensions'] if 'angle' in row['dimensionId']}
        self.assertEqual(set(rows), {'pattern-g1-angle-dimension', 'countersink-angle-dimension'})
        self.assertEqual(len({row['handle'] for row in rows.values()}), 2)
        for row in rows.values():
            self.assertAlmostEqual(row['value'], 90)
