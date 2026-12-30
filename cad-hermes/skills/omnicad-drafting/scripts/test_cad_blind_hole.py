"""Independent A-A samples with a rear flat bottom and a front drill point."""

from copy import deepcopy
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from cad_blind_hole import check_blind_holes
from deliver_drawing import build_dxf, read_drawing, verify_readback
from test_cad_raised_face import dimension


def sample(rear=False):
    hole = {'face': 'back' if rear else 'front', 'depth': 8, 'tipDepth': 0 if rear else 2}
    recipe = {'outerDiameter': 100, 'thickness': 16, 'boreDiameter': 0, 'kind': 'blind',
              'holeCount': 1, 'pitchDiameter': 70, 'holeDiameter': 8, 'startAngleDegrees': 0,
              'direction': 'clockwise', 'blindHole': hole}
    note = '1×背面盲孔 Ø8 圆柱深8 平底' if rear else '1×正面盲孔 Ø8 圆柱深8 另计钻尖深2'
    face = -100 if rear else -116
    points = [[-50, -116], [50, -116], [50, -100], [-50, -100]]
    if rear:
        points[3:3] = [[39, face], [39, -108], [31, -108], [31, face]]
    else:
        points[1:1] = [[31, face], [31, -108], [35, -106], [39, -108], [39, face]]
    entities = [
        {'id': 'blind-hole-note', 'type': 'text', 'layer': 'NOTES', 'text': note,
         'insert': [-30, -150], 'height': 2.5},
        {'id': 'hole-0-of-1', 'type': 'circle', 'layer': 'HOLES', 'center': [35, 0], 'radius': 4},
        {'type': 'polyline', 'layer': 'SECTION', 'closed': True, 'points': points},
        {'type': 'hatch', 'layer': 'HATCH', 'points': deepcopy(points)},
        dimension('hole', [31, face], [39, face], [35, -92 if rear else -124], 0, 8),
        dimension('thickness', [-50, -116], [-50, -100], [-60, -116], 90, 16),
        dimension('blind-depth', [39, face], [39, -108], [61, face], 90, 8),
    ]
    if not rear:
        entities.append(dimension('blind-tip-depth', [39, -108], [35, -106], [72, -108], 90, 2))
    layers = {'HOLES': {'linetype': 'DASHED' if rear else 'CONTINUOUS'}}
    return {'flange': {'recipe': recipe}, 'entities': entities, 'layers': layers}


class BlindHoleTests(unittest.TestCase):
    def build(self, request):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        root = Path(folder.name)
        path = root / 'source.dxf'
        (root / 'input.json').write_text(json.dumps(request), encoding='utf8')
        with patch('deliver_drawing.cad_symbol_font_path', return_value=Path('STXIHEI.TTF')):
            drawing = build_dxf(root, path, Path('simhei.ttf'))
        restored = read_drawing(path)
        verify_readback(drawing, restored)
        check_blind_holes(request, restored)
        return restored

    def test_native_depths_without_diameter_prefix(self):
        for rear in (False, True):
            with self.subTest(rear=rear):
                drawing = self.build(sample(rear))
                self.assertEqual(len(drawing.modelspace().query('DIMENSION')), 3 if rear else 4)

    def test_rejects_overdepth_missing_tip_and_combined_counterbore(self):
        for invalid in ({'depth': 14}, {'tipDepth': 9}, {'tipDepth': None}, {'depth': 0.0001}):
            request = sample()
            request['flange']['recipe']['blindHole'].update(invalid)
            with self.subTest(invalid=invalid), self.assertRaisesRegex(ValueError, 'blind hole|Blind hole'):
                self.build(request)
        request = sample()
        request['flange']['recipe']['counterbore'] = {'face': 'front', 'depth': 1, 'diameter': 12}
        with self.assertRaisesRegex(ValueError, 'recess'):
            self.build(request)

    def test_checks_each_material_boundary_and_the_far_face(self):
        for layer in ('SECTION', 'HATCH'):
            for index in (3, 7):
                request = sample()
                entity = next(item for item in request['entities'] if item['layer'] == layer)
                entity['points'][index][1] -= 0.5
                with self.subTest(layer=layer, index=index), self.assertRaisesRegex(ValueError, layer):
                    self.build(request)

    def test_rejects_moved_depth_even_when_value_matches(self):
        request = sample()
        depth = next(item for item in request['entities'] if item.get('id') == 'blind-depth-dimension')
        for key in ('start', 'end'):
            depth[key][1] += 2
        with self.assertRaisesRegex(ValueError, 'extension origins'):
            self.build(request)

    def test_native_hidden_circles_and_notes_are_checked_after_conversion(self):
        request = sample(True)
        drawing = self.build(request)
        drawing.layers.get('HOLES').dxf.linetype = 'CONTINUOUS'
        with self.assertRaisesRegex(ValueError, 'DASHED'):
            check_blind_holes(request, drawing)
        drawing.layers.get('HOLES').dxf.linetype = 'DASHED'
        drawing.modelspace().query('TEXT').first.dxf.text = '背面盲孔 深8'
        with self.assertRaisesRegex(ValueError, 'blind-hole-note'):
            check_blind_holes(request, drawing)
