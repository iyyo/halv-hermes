"""Taper-pin regression fixtures independent of the desktop drawing generator."""

from copy import deepcopy
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from cad_taper_pin import check_taper_pins
from deliver_drawing import build_dxf, read_drawing, verify_readback
from test_cad_raised_face import dimension


def sample(rear=False, large_datum=False, single=False):
    count = 1 if single else 2
    nominal = 3.32 if large_datum else 3
    pin = {'face': 'back' if rear else 'front', 'datum': 'large' if large_datum else 'small',
           'ratio': 50, 'specification': '按图'}
    recipe = {'outerDiameter': 100, 'thickness': 16, 'boreDiameter': 0 if single else 40,
              'kind': 'blind' if single else 'bored', 'holeCount': count, 'pitchDiameter': 75,
              'holeDiameter': nominal, 'startAngleDegrees': 0, 'direction': 'counterclockwise', 'taperPin': pin}
    face = '背面' if rear else '正面'
    datum = '大端' if large_datum else '小端'
    note = f'{count}×锥销孔 {face}大端 {datum}基准 Ø{nominal} 锥度1:50 规格按图'
    large, small = (-100, -116) if rear else (-116, -100)
    entities = [
        {'id': 'taper-pin-note', 'type': 'text', 'layer': 'NOTES', 'text': note,
         'insert': [-50, -152], 'height': 2.5},
        dimension('thickness', [-50, -116], [-50, -100], [-60, -116], 90, 16),
        dimension('hole' if large_datum else 'taper-other', [35.84, large], [39.16, large],
                  [37.5, -91 if rear else -125], 0, 3.32),
        dimension('taper-other' if large_datum else 'hole', [36, small], [39, small],
                  [37.5, -125 if rear else -91], 0, 3),
    ]
    for key, sign in [('hole-0-of-1', 1), ('hole-1-of-2', -1)][:count]:
        center = [sign * 37.5, 0]
        entities.extend([
            {'id': key, 'type': 'circle', 'layer': 'HOLES', 'center': center, 'radius': 1.5},
            {'id': 'taper-pin-' + key, 'type': 'circle', 'layer': 'TAPER_PIN', 'center': center, 'radius': 1.66},
        ])
        inner = -50 if single else sign * 20
        for points in (
            [[inner, large], [sign * 35.84, large], [sign * 36, small], [inner, small]],
            [[sign * 39.16, large], [sign * 50, large], [sign * 50, small], [sign * 39, small]],
        ):
            entities.append({'type': 'polyline', 'layer': 'SECTION', 'closed': True, 'points': points})
            entities.append({'type': 'hatch', 'layer': 'HATCH', 'points': deepcopy(points)})
    layers = {'TAPER_PIN': {'linetype': 'DASHED' if rear else 'CONTINUOUS'}}
    return {'flange': {'recipe': recipe}, 'entities': entities, 'layers': layers}


class TaperPinTests(unittest.TestCase):
    def build(self, request):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            path = root / 'source.dxf'
            (root / 'input.json').write_text(json.dumps(request), encoding='utf8')
            with patch('deliver_drawing.cad_symbol_font_path', return_value=Path('STXIHEI.TTF')):
                drawing = build_dxf(root, path, Path('simhei.ttf'))
            restored = read_drawing(path)
            verify_readback(drawing, restored)
            check_taper_pins(request, restored)
            return drawing, restored

    def test_both_faces_and_nominal_ends(self):
        for rear in (False, True):
            for large_datum in (False, True):
                with self.subTest(rear=rear, large_datum=large_datum):
                    _, restored = self.build(sample(rear, large_datum, single=large_datum))
                    for dim in list(restored.modelspace().query('DIMENSION'))[1:]:
                        line = dim.dxf.defpoint.y
                        side = 1 if line > dim.dxf.defpoint2.y else -1
                        gap = (dim.dxf.text_midpoint.y - line) * side
                        self.assertGreater(gap, dim.override()['dimexe'] + dim.override()['dimtxt'] / 2)

    def test_recurring_derived_diameter_preserves_native_measurement(self):
        request = sample(single=True)
        request['flange']['recipe']['taperPin']['ratio'] = 30
        diameter = 3 + 16 / 30
        for item in request['entities']:
            if item['type'] == 'text':
                item['text'] = item['text'].replace('1:50', '1:30')
            if item['layer'] == 'TAPER_PIN':
                item['radius'] = diameter / 2
            if item.get('id') == 'taper-other-dimension':
                item['expected'] = diameter
                item['start'][0] = 37.5 - diameter / 2
                item['end'][0] = 37.5 + diameter / 2
            for point in item.get('points', []):
                if point[0] in (35.84, 39.16):
                    point[0] = 37.5 + (-1 if point[0] < 37.5 else 1) * diameter / 2
        _, restored = self.build(request)
        dim = restored.modelspace().query('DIMENSION')[1]
        self.assertEqual(dim.override()['dimdec'], 8)
        self.assertAlmostEqual(dim.get_measurement(), diameter, places=12)

    def test_requires_explicit_valid_inputs_and_positive_small_end(self):
        request = sample()
        pin = request['flange']['recipe']['taperPin']
        for key, value in [('face', None), ('datum', 'center'), ('ratio', 0), ('ratio', True),
                           ('ratio', float('inf')), ('ratio', float('nan')), ('specification', None),
                           ('specification', '   '), ('specification', '按\n图'), ('specification', 'a' * 41)]:
            invalid = deepcopy(request)
            invalid['flange']['recipe']['taperPin'][key] = value
            with self.subTest(key=key, value=value), self.assertRaisesRegex(ValueError, 'taper pin'):
                self.build(invalid)
        pin.update(datum='large', ratio=4)
        with self.assertRaisesRegex(ValueError, 'end diameters'):
            self.build(request)

    def test_conflicting_features_and_removed_pin(self):
        for key in ('blindHole', 'counterbore', 'countersink'):
            request = sample()
            request['flange']['recipe'][key] = {}
            with self.subTest(key=key), self.assertRaisesRegex(ValueError, 'Conflicting'):
                self.build(request)
        del request['flange']['recipe']['taperPin']
        with self.assertRaisesRegex(ValueError, 'Stale'):
            self.build(request)

    def test_rejects_swapped_large_end_ids_and_incorrect_diameters(self):
        request = sample()
        a, b = [item for item in request['entities'] if item['layer'] == 'TAPER_PIN']
        a['id'], b['id'] = b['id'], a['id']
        with self.assertRaisesRegex(ValueError, 'circle pair'):
            self.build(request)
        for layer in ('TAPER_PIN', 'HOLES'):
            request = sample()
            next(item for item in request['entities'] if item['layer'] == layer)['radius'] += 0.05
            with self.subTest(layer=layer), self.assertRaisesRegex(ValueError, layer):
                self.build(request)

    def test_rejects_wrong_section_and_hatch_independently(self):
        for layer in ('SECTION', 'HATCH'):
            for index in (0, 1):
                request = sample()
                loops = [item['points'] for item in request['entities'] if item['layer'] == layer]
                loops[-1][index][0] += 0.1
                with self.subTest(layer=layer, index=index), self.assertRaisesRegex(ValueError, layer):
                    self.build(request)

    def test_rejects_same_diameter_at_the_wrong_face(self):
        for key in ('hole-dimension', 'taper-other-dimension'):
            request = sample()
            item = next(item for item in request['entities'] if item.get('id') == key)
            for point in ('start', 'end'):
                item[point][1] = -216 - item[point][1]
            with self.subTest(key=key), self.assertRaisesRegex(ValueError, 'endpoints'):
                self.build(request)

    def test_checks_restored_pattern_note_and_cached_measurement(self):
        request = sample(rear=True)
        source, restored = self.build(request)
        layer = restored.layers.get('TAPER_PIN')
        layer.dxf.linetype = 'CONTINUOUS'
        with self.assertRaisesRegex(ValueError, 'CIRCLE'):
            verify_readback(source, restored)
        with self.assertRaisesRegex(ValueError, 'DASHED'):
            check_taper_pins(request, restored)
        layer.dxf.linetype = 'DASHED'
        note = restored.modelspace().query('TEXT').first
        original = note.dxf.text
        note.dxf.text = original.replace('按图', '其他')
        with self.assertRaisesRegex(ValueError, 'taper-pin-note'):
            check_taper_pins(request, restored)
        note.dxf.text = original
        restored.modelspace().query('DIMENSION')[-1].dxf.actual_measurement = 4
        with self.assertRaisesRegex(ValueError, 'cached measurement'):
            check_taper_pins(request, restored)
