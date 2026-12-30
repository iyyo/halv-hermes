"""B centre hole acceptance using explicit stations independent of the production formulas."""

import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from cad_center_hole import check_center_holes
from deliver_drawing import build_dxf, read_drawing
from test_cad_stem import dimension, profile


def centered(*indices):
    request = profile()
    top = [[0, 15], [50, 15], [50, 20], [140, 20], [140, 12], [180, 12]]
    request['entities'].append(dict(id='stem-profile', type='polyline', layer='OUTLINE', closed=True,
                                    points=top + [[x, -y] for x, y in reversed(top)]))
    for i in indices:
        add_hole(request, i)
    return request


def add_hole(request, index):
    segment = request['stem']['recipe']['segments'][index]
    segment['centerHole'] = dict(form='B', diameter=2.5, outerDiameter=8, seatDiameter=6.3,
                                 depth=7, tipDepth=0.75, original='B2.5/8 中心孔')
    prefix = f'stem-detail-{index + 1}-centerHole-'
    path = f'stem.segments[{index}].centerHole'
    source = {'path': path, 'original': 'B2.5/8 中心孔'}
    direction = 1 if index == 0 else -1
    face = 25 if index == 0 else 155
    end = 0 if index == 0 else 180
    radius = segment['diameter'] / 2
    stations = [(0, 4), (0.490747728811182, 3.15), (3.781644263192049, 1.25), (7, 1.25), (7.75, 0)]
    bore = stations + [(x, -y) for x, y in stations[-2::-1]]

    def at(x, y):
        return [face + direction * x, 80 + y]

    stop = 17.75 - 10 / 6
    rim = [(0, -radius), (stop, -radius), (stop, -10 / 3), (stop - 10 / 6, -5 / 6),
           (17.75, 5 / 6), (stop, 10 / 3), (stop, radius), (0, radius)]
    points = [at(x, y) for x, y in rim + bore][::direction]
    items = request['entities']
    items.extend([
        dict(id=prefix + 'main-drill', type='polyline', layer='HIDDEN', closed=False,
             points=[[end + direction * x, y] for x, y in bore], source=source),
        dict(id=prefix + 'section', type='polyline', layer='SECTION', closed=True, points=points, source=source),
        dict(id=prefix + 'material', type='hatch', layer='HATCH', points=points, source=source),
        dict(id=prefix + 'axis', type='line', layer='CENTER', start=at(-10 / 3, 0),
             end=at(17.75 + 10 / 3, 0), source=source),
    ])
    side = '左' if index == 0 else '右'
    labels = [f'轴段 {index + 1} · {side}端B 型中心孔', 'B2.5/8 中心孔', '保护锥 120° · 工作锥 60° · 钻尖深度另计']
    for n, text in enumerate(labels):
        items.append(dict(id=prefix + f'note-{n}', type='text', text=text, layer='NOTES',
                          height=2.5, insert=[face, 130 - n * 5], source=source))
    for key, first, last, base, angle in [
        ('outerDiameter', 8, 0, (-20, 0), 90), ('seatDiameter', 7, 1, (-10, 0), 90),
        ('diameter', 5, 3, (27.75, 0), 90), ('depth', 0, 3, (3.5, radius + 10), 0),
        ('tipDepth', 5, 4, (7.375, -radius - 10), 0),
    ]:
        item = dimension(prefix + key + '-dimension', at(*bore[first]), at(*bore[last]), at(*base),
                         segment['centerHole'][key], angle)
        items.append(dict(item, source=path + '.' + key))


class CenterHoleTests(unittest.TestCase):
    def build(self, request):
        with TemporaryDirectory() as folder, patch('deliver_drawing.cad_symbol_font_path', return_value=Path('STXIHEI.TTF')):
            root = Path(folder)
            (root / 'input.json').write_text(json.dumps(request), encoding='utf-8')
            path = root / 'source' / 'drawing.dxf'
            build_dxf(root, path, Path('simhei.ttf'))
            return read_drawing(path)

    def test_left_right_and_both(self):
        for ends in [(0,), (2,), (0, 2)]:
            with self.subTest(ends=ends):
                request = centered(*ends)
                doc = self.build(request)
                check_center_holes(request, doc)
                self.assertEqual(len(doc.modelspace().query('DIMENSION')), 7 + 5 * len(ends))

    def test_invalid_recipe(self):
        request = centered(0)
        doc = self.build(request)
        segment = request['stem']['recipe']['segments'][0]
        valid = segment['centerHole']
        for change in [dict(form='A'), dict(diameter=6.3), dict(outerDiameter=30), dict(seatDiameter=8),
                       dict(depth=3.781), dict(depth=49.25), dict(tipDepth=0), dict(tipDepth=0.7501),
                       dict(diameter=True), dict(depth=None), dict(original='')]:
            segment['centerHole'] = {**valid, **change}
            with self.subTest(change=change), self.assertRaises(ValueError):
                check_center_holes(request, doc)
        segment['centerHole'] = valid
        for feature in ['thread', 'square', 'slot']:
            segment[feature] = {}
            with self.subTest(feature=feature), self.assertRaises(ValueError):
                check_center_holes(request, doc)
            del segment[feature]
        del segment['centerHole']
        with self.assertRaises(ValueError):
            check_center_holes(request, doc)
        request['stem']['recipe']['segments'][1]['centerHole'] = valid
        with self.assertRaises(ValueError):
            check_center_holes(request, doc)

    def test_rejects_matching_but_incorrect_input_and_geometry(self):
        for suffix, vertex in [('main-drill', 1), ('section', 10), ('material', 12)]:
            request = centered(0)
            item = next(item for item in request['entities'] if item.get('id', '').endswith('-' + suffix))
            item['points'][vertex][0] += 0.01
            with self.subTest(suffix=suffix), self.assertRaises(ValueError):
                self.build(request)

    def test_rejects_wrong_end_and_wrong_cone_on_readback(self):
        request = centered(2)
        for layer, vertex in [('HIDDEN', 4), ('SECTION', 1), ('SECTION', 2)]:
            doc = self.build(request)
            line = doc.modelspace().query(f'LWPOLYLINE[layer=="{layer}"]').first
            x, y = line[vertex][:2]
            line[vertex] = (360 - x if layer == 'HIDDEN' else x + 0.02, y)
            with self.subTest(layer=layer, vertex=vertex), self.assertRaises(ValueError):
                check_center_holes(request, doc)

    def test_rejects_displaced_shaft_face(self):
        request = centered(2)
        doc = self.build(request)
        outline = doc.modelspace().query('LWPOLYLINE[layer=="OUTLINE"]').first
        outline[5] = (181, 12)
        with self.assertRaisesRegex(ValueError, 'shaft end face'):
            check_center_holes(request, doc)

    def test_rejects_wrong_hatch_and_linetype(self):
        request = centered(0)
        doc = self.build(request)
        doc.layers.get('HIDDEN').dxf.linetype = 'CONTINUOUS'
        with self.assertRaises(ValueError):
            check_center_holes(request, doc)
        doc.layers.get('HIDDEN').dxf.linetype = 'DASHED'
        vertices = doc.modelspace().query('HATCH').first.paths[0].vertices
        vertices[10] = vertices[9]
        with self.assertRaises(ValueError):
            check_center_holes(request, doc)

    def test_rejects_shifted_diameter_even_if_length_is_correct(self):
        request = centered(0)
        item = next(item for item in request['entities'] if item.get('id', '').endswith('-seatDiameter-dimension'))
        for key in ('start', 'end'):
            item[key][0] += 0.1
        with self.assertRaisesRegex(ValueError, 'endpoints'):
            self.build(request)

    def test_rejects_wrong_cache_text_and_note(self):
        request = centered(0)
        doc = self.build(request)
        dim = doc.modelspace().query('DIMENSION')[-1]
        dim.dxf.actual_measurement = 7.75
        with self.assertRaisesRegex(ValueError, 'cached'):
            check_center_holes(request, doc)
        dim.dxf.actual_measurement = 0.75
        dim.dxf.text = '0.75'
        with self.assertRaises(ValueError):
            check_center_holes(request, doc)
        dim.dxf.text = '<>'
        doc.modelspace().query('TEXT')[-1].dxf.text = '保护锥 60°'
        with self.assertRaisesRegex(ValueError, 'note'):
            check_center_holes(request, doc)
