"""Independent flange fixtures, invalid geometry and native DWG countersink readback."""

from copy import deepcopy
import json
import math
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from cad_countersink import check_countersinks
from cad_section import dimension_label
from deliver_drawing import build_dxf, main, read_drawing, verify_readback
from test_cad_raised_face import dimension
from test_cad_section import tool


def flange(back: bool = False) -> dict:
    """Four front holes on a bored flange or three rear holes on a blind flange."""
    count, start = (3, 30) if back else (4, 0)
    diameter, angle = (14, 82.5) if back else (12.8, 90)
    recipe = {
        'kind': 'blind' if back else 'bored', 'boreDiameter': 0 if back else 40,
        'outerDiameter': 140, 'thickness': 12, 'pitchDiameter': 100, 'holeDiameter': 6.8,
        'holeCount': count, 'startAngleDegrees': start, 'direction': 'clockwise', 'units': 'mm',
        'countersink': {'face': 'back' if back else 'front', 'diameter': diameter,
                        'angleDegrees': angle, 'original': '原始注法，仅供追溯'},
    }
    face, exit_y = (-140, -152) if back else (-152, -140)
    tip = -140 - 3.6 * math.tan(math.radians(48.75)) if back else -149
    radius = diameter / 2
    layers = {'COUNTERSINK': {'linetype': 'DASHED' if back else 'CONTINUOUS'}}
    note = '3×背面锥形沉孔 Ø14×82.5°' if back else '4×正面锥形沉孔 Ø12.8×90°'
    entities = [
        {'type': 'text', 'id': 'countersink-angle-dimension', 'text': note,
         'layer': 'NOTES', 'insert': [-28, -194], 'height': 3.5},
        dimension('thickness', [-70, -152], [-70, -140], [-84, -152], 90, 12),
        dimension('hole', [46.6, exit_y], [53.4, exit_y], [50, -164 if back else -128], 0, 6.8),
        dimension('countersink-diameter', [50 - radius, face], [50 + radius, face],
                  [50, -128 if back else -164], 0, diameter),
    ]
    for index in range(count):
        radians = math.radians(start - 360 * index / count)
        center = [50 * math.cos(radians), 50 * math.sin(radians)]
        divisor = math.gcd(index, count)
        hole = f'hole-{index // divisor}-of-{count // divisor}'
        entities.extend([
            {'type': 'circle', 'id': hole, 'layer': 'HOLES', 'center': center, 'radius': 3.4},
            {'type': 'circle', 'id': 'countersink-' + hole, 'layer': 'COUNTERSINK',
             'center': center.copy(), 'radius': radius},
        ])
    for axis in ([50] if back else [50, -50]):
        for side in (-1, 1):
            edge = math.copysign(70 if side * axis > 0 else 20, axis)
            if back and side < 0:
                edge = -70
            small = axis + side * 3.4
            points = [[edge, face], [axis + side * radius, face], [small, tip],
                      [small, exit_y], [edge, exit_y]]
            if side > 0:
                points.reverse()
            entities.extend([
                {'type': 'polyline', 'closed': True, 'layer': 'SECTION', 'points': points},
                {'type': 'hatch', 'layer': 'HATCH', 'points': deepcopy(points)},
            ])
    return {'flange': {'recipe': recipe}, 'entities': entities, 'layers': layers}


def first(request: dict, layer: str) -> dict:
    return next(item for item in request['entities'] if item['layer'] == layer)


class CountersinkTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.dxf = self.root / 'source' / 'drawing.dxf'

    def build(self, request: dict):
        (self.root / 'input.json').write_text(json.dumps(request), encoding='utf-8')
        with patch('deliver_drawing.cad_symbol_font_path', return_value=Path('STXIHEI.TTF')):
            source = build_dxf(self.root, self.dxf, Path('simhei.ttf'))
        saved = read_drawing(self.dxf)
        verify_readback(source, saved)
        check_countersinks(request, saved)
        return saved

    def convert(self):
        args = ['deliver_drawing.py', str(self.root), 'convert', '--name', 'sink',
                '--converter', tool('dxf2dwg') or 'dxf2dwg', '--reader', tool('dwgread') or 'dwgread']
        with patch('sys.argv', args), patch('deliver_drawing.autocad_2019_console', return_value=None):
            main()

    def check_native(self, doc, back: bool):
        model = doc.modelspace()
        note = model.query('TEXT[layer=="NOTES"]')[0]
        self.assertEqual(note.dxf.text, '3×背面锥形沉孔 Ø14×82.5°' if back else '4×正面锥形沉孔 Ø12.8×90°')
        self.assertEqual(note.dxf.style, 'CADSymbols')
        holes = model.query('CIRCLE[layer=="HOLES"]')
        mouths = model.query('CIRCLE[layer=="COUNTERSINK"]')
        self.assertEqual(len(mouths), 3 if back else 4)
        self.assertCountEqual([c.dxf.center for c in holes], [c.dxf.center for c in mouths])
        self.assertEqual(doc.layers.get('COUNTERSINK').dxf.linetype.upper(), 'DASHED' if back else 'CONTINUOUS')
        label = 'Ø14' if back else 'Ø12.8'
        dimensions = model.query('DIMENSION')
        self.assertEqual(len(dimensions), 3)
        self.assertIn(('<>', 'Ø<>', (label,)), [dimension_label(dim)[:3] for dim in dimensions])
        outlines = model.query('LWPOLYLINE[layer=="SECTION"]')
        self.assertEqual(len(outlines), 2 if back else 4)
        for outline in outlines:
            points = outline.get_points('xy')
            if points[1][1] != (-140 if back else -152):
                points.reverse()
            mouth, tip, end = points[1:4]
            axial = abs(tip[1] - mouth[1])
            full_angle = 2 * math.degrees(math.atan2(abs(mouth[0] - tip[0]), axial))
            self.assertAlmostEqual(full_angle, 82.5 if back else 90)
            self.assertGreater(abs(end[1] - tip[1]), 0)
            self.assertAlmostEqual(abs(end[1] - tip[1]) + axial, 12)

    def test_front_even_and_back_odd_with_decimal_angle(self):
        for back in (False, True):
            with self.subTest(back=back):
                self.check_native(self.build(flange(back)), back)

    def test_blind_center_has_two_cones_and_a_raised_face_across_the_axis(self):
        request = flange()
        recipe = request['flange']['recipe']
        recipe.update(kind='blind', boreDiameter=0, raisedFace={'face': 'front', 'height': 2, 'diameter': 60})
        recipe['countersink']['angleDegrees'] = 90.0
        center = [[-46.6, -149], [-46.6, -140], [46.6, -140], [46.6, -149], [43.6, -152],
                  [30, -152], [30, -154], [-30, -154], [-30, -152], [-43.6, -152]]
        request['entities'] = [item for item in request['entities']
                               if 'points' not in item or abs(item['points'][0][0]) == 70]
        request['entities'].extend([
            {'type': 'polyline', 'closed': True, 'layer': 'SECTION', 'points': center},
            {'type': 'hatch', 'layer': 'HATCH', 'points': center[::-1]},
        ])
        doc = self.build(request)
        self.assertEqual(len(doc.modelspace().query('HATCH')), 3)

    def test_rejects_invalid_parameters_and_stale_features(self):
        for change in [{'thickness': None}, {'thickness': 3}, {'thickness': 2.99},
                       {'counterbore': {'face': 'back', 'diameter': 10, 'depth': 2}}, {'holeCount': 5}]:
            request = flange()
            request['flange']['recipe'].update(change)
            with self.subTest(change=change), self.assertRaises(ValueError):
                self.build(request)
        for change in [{'angleDegrees': 0}, {'angleDegrees': 180}, {'angleDegrees': True},
                       {'diameter': 6.8}, {'face': 'other'}, {'original': ''}, {'original': 'a' * 257}]:
            request = flange()
            request['flange']['recipe']['countersink'].update(change)
            with self.subTest(change=change), self.assertRaises(ValueError):
                self.build(request)
        request = flange()
        del request['flange']['recipe']['countersink']
        with self.assertRaisesRegex(ValueError, 'Stale'):
            self.build(request)

    def test_rejects_wrong_note_identity_face_format_and_diameter_binding(self):
        for text in ['4×背面锥形沉孔 Ø12.8×90°', '4×正面锥形沉孔 Ø12.80×90°',
                     '4×正面锥形沉孔 Ø12.8×45°', '3×正面锥形沉孔 Ø12.8×90°']:
            request = flange()
            first(request, 'NOTES')['text'] = text
            with self.subTest(text=text), self.assertRaisesRegex(ValueError, 'angle-dimension'):
                self.build(request)
        request = flange()
        diameter = next(item for item in request['entities'] if item.get('id') == 'countersink-diameter-dimension')
        diameter['start'][1] = diameter['end'][1] = -140
        with self.assertRaisesRegex(ValueError, 'machining face'):
            self.build(request)

    def test_rejects_missing_duplicate_misaligned_and_mislabeled_circles(self):
        for change in ('absent', 'extra', 'shift', 'id', 'pattern', 'same-axis'):
            request = flange(True)
            mouth = first(request, 'COUNTERSINK')
            if change == 'absent':
                request['entities'].remove(mouth)
            elif change == 'extra':
                request['entities'].append(mouth.copy())
            elif change == 'shift':
                mouth['center'][0] += 0.1
            elif change == 'id':
                mouth['id'] = 'countersink-hole-1-of-4'
            elif change == 'pattern':
                request['layers']['COUNTERSINK']['linetype'] = 'CONTINUOUS'
            else:
                for layer in ('HOLES', 'COUNTERSINK'):
                    circles = [item for item in request['entities'] if item['layer'] == layer]
                    circles[0]['center'] = circles[1]['center']
            with self.subTest(change=change), self.assertRaises(ValueError):
                self.build(request)

    def test_rejects_wrong_angle_or_remaining_wall_in_either_boundary(self):
        for layer in ('SECTION', 'HATCH'):
            for vertex in (2, 3):
                request = flange()
                first(request, layer)['points'][vertex][1] -= 0.5
                with self.subTest(layer=layer, vertex=vertex), self.assertRaisesRegex(ValueError, layer):
                    self.build(request)

    def test_readback_checks_the_actual_circles_and_both_section_boundaries(self):
        request = flange()
        self.build(request)
        doc = read_drawing(self.dxf)
        doc.modelspace().query('CIRCLE[layer=="COUNTERSINK"]')[0].dxf.center = (50, 0.1)
        with self.assertRaisesRegex(ValueError, 'axis'):
            check_countersinks(request, doc)
        doc = read_drawing(self.dxf)
        doc.modelspace().query('LWPOLYLINE')[0][2] = (46.6, -148)
        with self.assertRaisesRegex(ValueError, 'SECTION'):
            check_countersinks(request, doc)
        doc = read_drawing(self.dxf)
        doc.modelspace().query('HATCH')[0].paths[0].vertices[2] = (46.6, -148, 0)
        with self.assertRaisesRegex(ValueError, 'HATCH'):
            check_countersinks(request, doc)

    def test_detects_changed_hidden_pattern_and_identically_corrupted_source_and_readback(self):
        doc = self.build(flange(True))
        doc.layers.get('COUNTERSINK').dxf.linetype = 'Continuous'
        with self.assertRaisesRegex(ValueError, 'CIRCLE'):
            verify_readback(read_drawing(self.dxf), doc)
        doc = read_drawing(self.dxf)
        doc.modelspace().query('TEXT')[0].dxf.text = '3×背面锥形沉孔 Ø14×90°'
        doc.saveas(self.dxf)
        doc.saveas(self.root / 'readback.dxf')
        report = self.root / 'readback.json'
        report.write_text('{}', encoding='utf-8')
        with patch('deliver_drawing.run'), self.assertRaisesRegex(ValueError, 'angle TEXT'):
            self.convert()
        self.assertFalse(report.exists())

    @unittest.skipUnless(tool('dxf2dwg') and tool('dwgread'), 'Requires LibreDWG')
    def test_real_dwg_keeps_native_diameter_and_separate_angle_text(self):
        for back in (False, True):
            with self.subTest(back=back):
                self.build(flange(back))
                self.convert()
                restored = read_drawing(self.root / 'readback.dxf')
                self.check_native(restored, back)
                report = json.loads((self.root / 'readback.json').read_text(encoding='utf-8'))
                self.assertEqual(report['schemaVersion'], 1)
                rows = {row['dimensionId']: row for row in report['dimensions']}
                self.assertEqual(set(rows), {'thickness-dimension', 'hole-dimension', 'countersink-diameter-dimension'})
                diameter = rows['countersink-diameter-dimension']
                dim = restored.entitydb[diameter['handle']]
                self.assertEqual(diameter['value'], dim.get_measurement())
                self.assertAlmostEqual(diameter['value'], 14 if back else 12.8)
                (self.root / 'sink.dwg').unlink()
                (self.root / 'readback.dxf').unlink()


if __name__ == '__main__':
    unittest.main()
