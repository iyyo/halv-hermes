"""Native radius text, manifest targets and DWG round trips."""

import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from ezdxf.lldxf.const import DIM_RADIUS
from ezdxf.math import Vec2

from cad_section import dimension_label
from deliver_drawing import build_dxf, main, read_drawing, verify_readback
from test_cad_section import tool
from test_cad_stem import dimension


def circle(radius: float = 4) -> dict:
    return {'entities': [
        {'type': 'radius_dimension', 'id': 'outer-radius', 'layer': 'DIMENSIONS', 'targetId': 'rim',
         'center': [0, 0], 'point': [-radius, 0], 'base': [-30, 0], 'height': 2.5, 'expected': radius},
        {'type': 'circle', 'id': 'rim', 'layer': 'OUTLINE', 'center': [0, 0], 'radius': radius},
    ]}


def slot(width: float = 8) -> dict:
    radius = width / 2
    name = 'stem-detail-2-slot'
    segments = [{'length': 50, 'diameter': 30}, {'length': 90, 'diameter': 40, 'slot': {'width': width}}]
    return {'stem': {'recipe': {'segments': segments}}, 'layers': {'HIDDEN': {'linetype': 'DASHED'}}, 'entities': [
        {'type': 'radius_dimension', 'id': name + '-radius-dimension', 'layer': 'DIMENSIONS',
         'targetId': name + '-right-arc-plan', 'center': [102, 80], 'reference': True,
         'point': [102 + radius * 0.6, 80 - radius * 0.8], 'base': [114, 64],
         'height': 2.5, 'expected': radius},
        {'type': 'arc', 'id': name + '-right-arc-plan', 'layer': 'OUTLINE', 'center': [102, 80],
         'radius': radius, 'start_angle': 270, 'end_angle': 90},
        dimension(name + '-width-dimension', [102, 80 - radius], [102, 80 + radius], [122, 80], width, 90),
    ]}


class RadiusTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.dxf = self.root / 'source' / 'drawing.dxf'

    def build(self, request: dict):
        (self.root / 'input.json').write_text(json.dumps(request), encoding='utf-8')
        with patch('deliver_drawing.cad_symbol_font_path', return_value=Path('STXIHEI.TTF')):
            return build_dxf(self.root, self.dxf, Path('simhei.ttf'))

    def check_radius(self, drawing, request: dict, label: str):
        item = request['entities'][0]
        dims = [dim for dim in drawing.modelspace().query('DIMENSION') if dim.dimtype == DIM_RADIUS]
        self.assertEqual(len(dims), 1)
        dim = dims[0]
        self.assertEqual(dim.dxf.layer, 'DIMENSIONS')
        self.assertLess(Vec2(dim.dxf.defpoint).distance(item['center']), 1e-9)
        self.assertLess(Vec2(dim.dxf.defpoint4).distance(item['point']), 1e-9)
        self.assertLess(Vec2(dim.dxf.text_midpoint).distance(item['base']), 1e-9)
        self.assertAlmostEqual(dim.get_measurement(), item['expected'], places=9)
        self.assertAlmostEqual(dim.dxf.actual_measurement, item['expected'], places=9)
        self.assertEqual(dim.override().get('dimtxt'), item['height'])
        self.assertEqual(dim.override().get('dimdec'), 4 if 'stem' in request else 8)
        text = '(<>)' if item.get('reference') else '<>'
        self.assertEqual(dimension_label(dim)[:3], (text, '<>', (label,)))

    def test_auto_prefix_reference_and_decimal_precision(self):
        for request, label in [(circle(), 'R4'), (circle(3.12345678), 'R3.12345678'),
                               (slot(), '(R4)'), (slot(8.001), '(R4.0005)')]:
            with self.subTest(label=label):
                source = self.build(request)
                saved = read_drawing(self.dxf)
                verify_readback(source, saved)
                self.check_radius(saved, request, label)

    def test_rejects_wrong_target_and_invalid_geometry(self):
        for change in [{'id': 'rim'}, {'targetId': 'missing'}, {'height': 0}, {'reference': 1},
                       {'layer': 'NOTES'}, {'point': [-3, 0]}, {'center': [1, 0]}, {'expected': 8},
                       {'base': [-4, 0]}, {'base': [-2, 0]}, {'base': [20, 0]}, {'base': [-20, 1]}]:
            request = circle()
            request['entities'][0].update(change)
            with self.subTest(change=change), self.assertRaises(ValueError):
                self.build(request)
        request = circle()
        request['entities'].append(request['entities'][1].copy())
        with self.assertRaisesRegex(ValueError, 'targetId'):
            self.build(request)

    def test_rejects_wrong_slot_reference_wrong_arc_and_excess_precision(self):
        for change in [{'reference': False}, {'id': 'stem-detail-1-slot-radius-dimension'},
                       {'point': [98, 80], 'base': [80, 80]}]:
            request = slot()
            request['entities'][0].update(change)
            with self.subTest(change=change), self.assertRaises(ValueError):
                self.build(request)
        request = slot()
        request['stem']['recipe']['segments'][1]['slot']['width'] = 9
        with self.assertRaisesRegex(ValueError, 'slot.width'):
            self.build(request)
        for request in [slot(8.0001), circle(3.123456789)]:
            with self.assertRaisesRegex(ValueError, 'decimal places'):
                self.build(request)

    def test_arc_endpoints_are_valid_but_zero_sweep_is_not(self):
        request = circle()
        target = request['entities'][1]
        target.update(type='arc', start_angle=180, end_angle=270)
        self.build(request)
        target.update(start_angle=90, end_angle=180)
        self.build(request)
        target.update(start_angle=180, end_angle=540)
        with self.assertRaisesRegex(ValueError, 'target arc'):
            self.build(request)

    def test_signature_rejects_changed_arrow_anchor_cache_and_editable_text(self):
        source = self.build(slot())
        for field, value in [('defpoint4', (106, 80)), ('text_midpoint', (117, 100)),
                             ('actual_measurement', 8), ('text', '(R4)'), ('linetype', 'DASHED')]:
            restored = read_drawing(self.dxf)
            restored.modelspace()[0].dxf.set(field, value)
            with self.subTest(field=field), self.assertRaisesRegex(ValueError, 'DIMENSION'):
                verify_readback(source, restored)

    @unittest.skipUnless(tool('dxf2dwg') and tool('dwgread'), 'Requires LibreDWG')
    def test_libredwg_preserves_radius_and_mixed_stem_readings(self):
        for name, request, label in [('circle', circle(), 'R4'), ('slot', slot(), '(R4)')]:
            with self.subTest(name=name):
                self.build(request)
                args = ['deliver_drawing.py', str(self.root), 'convert', '--name', name,
                        '--converter', tool('dxf2dwg'), '--reader', tool('dwgread')]
                with patch('sys.argv', args), patch('deliver_drawing.autocad_2019_console', return_value=None):
                    main()
                self.check_radius(read_drawing(self.root / 'readback.dxf'), request, label)
                (self.root / 'readback.dxf').unlink()
        report = json.loads((self.root / 'readback.json').read_text(encoding='utf-8'))
        rows = {row['dimensionId']: row for row in report['dimensions']}
        self.assertEqual(len(rows), 2)
        self.assertAlmostEqual(rows['stem-detail-2-slot-radius-dimension']['value'], 4)
        self.assertAlmostEqual(rows['stem-detail-2-slot-width-dimension']['value'], 8)


if __name__ == '__main__':
    unittest.main()
