"""Independent section fixtures, native DXF mutations and a real LibreDWG round trip."""

import json
import os
from pathlib import Path
import shutil
import tempfile
import unittest
from unittest.mock import patch

from ezdxf.math import Vec2, is_point_in_polygon_2d
from ezdxf.render.hatching import hatch_entity

from deliver_drawing import build_dxf, main, read_drawing, verify_readback


def tool(name: str) -> str | None:
    configured = os.getenv('HALV_CAD_' + name.upper())
    if configured:
        return configured
    local = Path(os.environ.get('LOCALAPPDATA', '')) / 'OmniCAD' / 'libredwg' / (name + '.exe')
    return str(local) if local.is_file() else shutil.which(name)


def flange(face: str = 'front', depth: float = 5, hole: int = 18) -> dict:
    """Two material islands at a single hole, projected along the cutting plane."""
    back = face == 'back'
    recipe = {'outerDiameter': 200, 'holeCount': 4, 'holeDiameter': hole, 'thickness': 20,
              'counterbore': {'diameter': 26, 'depth': depth, 'face': face}}
    layers = {'COUNTERBORE': {'linetype': 'DASHED' if back else 'CONTINUOUS'},
              'HOLES': {'linetype': 'CONTINUOUS'}, 'HATCH': {'weight': 18}}
    entities = [
        {'type': 'circle', 'layer': 'HOLES', 'center': [75, 0], 'radius': hole / 2},
        {'type': 'circle', 'layer': 'COUNTERBORE', 'center': [75, 0], 'radius': 13},
    ]
    face_y, through_y = (-200, -220) if back else (-220, -200)
    step = face_y - depth if back else face_y + depth
    for side, edge in [(-1, 50), (1, 100)]:
        large, small = 75 + side * 13, 75 + side * hole / 2
        points = [[edge, face_y], [large, face_y], [large, step],
                  [small, step], [small, through_y], [edge, through_y]]
        entities.extend([
            {'type': 'hatch', 'id': f'hatch-{edge}', 'points': points, 'layer': 'HATCH',
             'source': {'viewId': 'section-aa', 'holeId': 'hole-0-of-4'}},
            {'type': 'polyline', 'closed': True, 'points': points, 'layer': 'SECTION'},
        ])
    for name, start, end, angle, offset, expected in [
        ('outer', [0, -100], [0, 100], 90, 143, 200),
        ('bore', [-50, -220], [50, -220], 0, -256, 100),
        ('pitch', [0, -75], [0, 75], 90, -143, 150),
        ('hole', [75 - hole / 2, through_y], [75 + hole / 2, through_y], 0, through_y + 17, hole),
        ('thickness', [-100, -220], [-100, -200], 90, -120, 20),
        ('counterbore-diameter', [62, face_y], [88, face_y], 0, face_y - 17, 26),
        ('counterbore-depth', [88, face_y], [88, step], 90, 122, depth),
    ]:
        base = [offset, start[1]] if angle else [start[0], offset]
        entities.append({'id': name + '-dimension', 'type': 'linear_dimension', 'start': start,
                         'end': end, 'base': base, 'angle': angle, 'expected': expected,
                         'layer': 'DIMENSIONS'})
    return {'version': 1, 'units': 'mm', 'flange': {'recipe': recipe}, 'layers': layers, 'entities': entities}


def labels(doc) -> list[str]:
    return [text.plain_text().replace(',', '.') for dim in doc.modelspace().query('DIMENSION')
            for text in dim.get_geometry_block() if text.dxftype() in ('TEXT', 'MTEXT')]


class SectionTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.dxf = self.root / 'source' / 'drawing.dxf'

    def build(self, request):
        (self.root / 'input.json').write_text(json.dumps(request), encoding='utf-8')
        with patch('deliver_drawing.cad_symbol_font_path', return_value=Path('STXIHEI.TTF')):
            source = build_dxf(self.root, self.dxf, Path('simhei.ttf'))
        saved = read_drawing(self.dxf)
        verify_readback(source, saved)
        self.check_measurements(saved)
        return saved

    def check_measurements(self, doc):
        for dimension in doc.modelspace().query('DIMENSION'):
            self.assertEqual(dimension.dxf.text, '<>')
            self.assertAlmostEqual(dimension.dxf.actual_measurement, dimension.get_measurement(), places=6)

    def check_section(self, doc, request):
        model = doc.modelspace()
        self.check_measurements(doc)
        self.assertIn(doc.header['$DIMSTYLE'], doc.dimstyles)
        polygons = [item['points'] for item in request['entities'] if item['type'] == 'hatch']
        fills = model.query('HATCH')
        self.assertEqual(len(fills), 2)
        self.assertEqual(len(model.query('LWPOLYLINE[layer=="SECTION"]')), 2)
        for hatch, polygon in zip(fills, polygons, strict=True):
            self.assertEqual(hatch.dxf.layer, 'HATCH')
            self.assertFalse(hatch.dxf.solid_fill)
            self.assertEqual(hatch.dxf.pattern_name, 'ANSI31')
            self.assertEqual(len(hatch.pattern.lines), 1)
            self.assertAlmostEqual(hatch.pattern.lines[0].angle, 45)
            self.assertEqual(len(hatch.paths), 1)
            self.assertTrue(hatch.paths[0].is_closed)
            self.assertEqual([list(v[:2]) for v in hatch.paths[0].vertices], polygon)
            boundary = [Vec2(p) for p in polygon]
            strokes = list(hatch_entity(hatch, jiggle_origin=False))
            self.assertTrue(strokes)
            for start, end in strokes:
                self.assertAlmostEqual(end.x - start.x, end.y - start.y, places=6)
                self.assertGreaterEqual(is_point_in_polygon_2d(Vec2(start.lerp(end)), boundary), 0)
        recipe = request['flange']['recipe']
        cb = recipe['counterbore']
        self.assertEqual(labels(doc), ['Ø200', 'Ø100', 'PCD Ø150', f"4×Ø{recipe['holeDiameter']}",
                                       '20', 'Ø26', str(cb['depth'])])
        self.assertEqual(model.query('CIRCLE[layer=="HOLES"]')[0].dxf.radius, recipe['holeDiameter'] / 2)
        large = model.query('CIRCLE[layer=="COUNTERBORE"]')[0]
        self.assertEqual(large.dxf.radius, 13)
        self.assertEqual(large.dxf.linetype.upper(), 'BYLAYER')
        line = doc.layers.get('COUNTERBORE').dxf.linetype
        if cb['face'] == 'back':
            self.assertEqual(line.upper(), 'DASHED')
            self.assertEqual(doc.linetypes.get(line).simplified_line_pattern(), (6, 3))
        else:
            self.assertEqual(line.upper(), 'CONTINUOUS')

    def test_front_back_and_revised_hole_and_depth(self):
        for request in [flange(), flange('back', depth=4.5, hole=16)]:
            with self.subTest(recipe=request['flange']['recipe']):
                self.check_section(self.build(request), request)

    def test_cache_uses_geometry_with_or_without_an_expected_value(self):
        request = {'entities': [
            {'type': 'linear_dimension', 'start': [0, 0], 'end': [3, 4], 'base': [0, 9], 'angle': 45},
            {'type': 'linear_dimension', 'start': [20, 2], 'end': [0, 2], 'base': [0, 6],
             'angle': 0, 'expected': 20.00001},
        ]}
        dimensions = self.build(request).modelspace().query('DIMENSION')
        self.assertAlmostEqual(dimensions[0].dxf.actual_measurement, 7 / 2 ** 0.5)
        self.assertEqual(dimensions[1].dxf.actual_measurement, 20)
        request['entities'][1]['expected'] = 21
        with self.assertRaisesRegex(ValueError, 'Dimension mismatch'):
            self.build(request)

    def test_rejects_lost_or_stale_cache_but_accepts_legacy_uncached_dimensions(self):
        source = self.build(flange())
        restored = read_drawing(self.dxf)
        dim = restored.modelspace().query('DIMENSION')[0]
        for value in (199, -1, None):
            if value is None:
                dim.dxf.discard('actual_measurement')
            else:
                dim.dxf.actual_measurement = value
            with self.subTest(cache=value), self.assertRaisesRegex(ValueError, 'DIMENSION'):
                verify_readback(source, restored)
        source.modelspace().query('DIMENSION')[0].dxf.discard('actual_measurement')
        dim.dxf.actual_measurement = -1
        verify_readback(source, restored)

    def test_end_view_keeps_its_diameter_labels_without_section_entities(self):
        request = flange()
        del request['flange']['recipe']['thickness'], request['flange']['recipe']['counterbore']
        end_ids = {'outer-dimension', 'bore-dimension', 'pitch-dimension', 'hole-dimension'}
        request['entities'] = [item for item in request['entities']
                               if item['layer'] == 'HOLES' or item.get('id') in end_ids]
        drawing = self.build(request)
        self.assertFalse(drawing.modelspace().query('HATCH'))
        self.assertEqual(labels(drawing), ['Ø200', 'Ø100', 'PCD Ø150', '4×Ø18'])

    def test_thickness_alone_fills_only_the_two_material_strips(self):
        request = flange()
        del request['flange']['recipe']['counterbore']
        entities = []
        for item in request['entities']:
            if item['layer'] == 'COUNTERBORE' or item.get('id', '').startswith('counterbore-'):
                continue
            if item['layer'] in ('HATCH', 'SECTION'):
                edge = item['points'][0][0]
                side = 66 if edge == 50 else 84
                item['points'] = [[edge, -220], [side, -220], [side, -200], [edge, -200]]
            entities.append(item)
        request['entities'] = entities
        doc = self.build(request)
        self.assertEqual(labels(doc), ['Ø200', 'Ø100', 'PCD Ø150', '4×Ø18', '20'])
        fills = doc.modelspace().query('HATCH')
        self.assertEqual(len(fills), 2)
        for fill in fills:
            self.assertEqual(len(fill.paths[0].vertices), 4)
            self.assertTrue(all(abs(x - 75) >= 9 for x, y, bulge in fill.paths[0].vertices))

    def test_rejects_ambiguous_or_degenerate_regions(self):
        for points in [
            [[0, 0], [4, 0]], [[0, 0], [1, 1], [2, 2]],
            [[0, 0], [4, 0], [4, 4], [0, 0]], [[0, 0], [4, 4], [0, 5], [6, 0]],
            [[0, 0], [4, 0], [2, 0], [2, 5]], [[0, 0], [4, 0], [2, float('nan')]],
            [[0, 0], [4, 0, 1], [0, 5]], [[0, 0]] * 129,
        ]:
            request = {'entities': [{'type': 'hatch', 'layer': 'HATCH', 'points': points}]}
            with self.subTest(points=points[:5]), self.assertRaisesRegex(ValueError, 'HATCH'):
                self.build(request)

    def test_rejects_changed_pattern_or_region(self):
        original = self.build(flange())
        for change in [
            lambda h: setattr(h.dxf, 'layer', 'SECTION'),
            lambda h: setattr(h.dxf, 'pattern_name', 'ANSI32'),
            lambda h: setattr(h.dxf, 'pattern_scale', 2),
            lambda h: setattr(h.dxf, 'pattern_angle', 45),
            lambda h: setattr(h.pattern.lines[0], 'angle', 90),
            lambda h: setattr(h.pattern.lines[0], 'offset', Vec2(-1, 1)),
            lambda h: setattr(h.paths[0], 'is_closed', False),
            lambda h: h.paths[0].vertices.pop(2),
            lambda h: h.paths.add_polyline_path([(50, -215), (55, -215), (50, -205)]),
            lambda h: h.set_solid_fill(),
            lambda h: h.get_layout().delete_entity(h),
        ]:
            doc = read_drawing(self.dxf)
            change(doc.modelspace().query('HATCH')[0])
            with self.subTest(change=change), self.assertRaisesRegex(ValueError, 'HATCH'):
                verify_readback(original, doc)

    def test_rejects_lost_hidden_lines_and_diameter_added_to_thickness(self):
        original = self.build(flange('back'))
        doc = read_drawing(self.dxf)
        doc.layers.get('COUNTERBORE').dxf.linetype = 'Continuous'
        with self.assertRaisesRegex(ValueError, 'CIRCLE'):
            verify_readback(original, doc)
        doc = read_drawing(self.dxf)
        thickness = doc.modelspace().query('DIMENSION')[4]
        thickness.get_geometry_block().query('MTEXT')[0].text = 'Ø20'
        with self.assertRaisesRegex(ValueError, 'DIMENSION'):
            verify_readback(original, doc)
        doc = read_drawing(self.dxf)
        style = doc.modelspace().query('DIMENSION')[-1].override()
        style['dimpost'] = 'Ø<>'
        style.commit()
        with self.assertRaisesRegex(ValueError, 'DIMENSION'):
            verify_readback(original, doc)

    @unittest.skipUnless(tool('dxf2dwg') and tool('dwgread'), 'Requires the LibreDWG executables')
    def test_libredwg_preserves_front_and_back_sections(self):
        for index, request in enumerate([flange(), flange('back', depth=4.5, hole=16)]):
            with self.subTest(recipe=request['flange']['recipe']):
                self.build(request)
                argv = ['deliver_drawing.py', str(self.root), 'convert', '--name', f'section-{index}',
                        '--converter', tool('dxf2dwg'), '--reader', tool('dwgread')]
                with patch('sys.argv', argv), patch('deliver_drawing.autocad_2019_console', return_value=None):
                    main()
                self.check_section(read_drawing(self.root / 'readback.dxf'), request)
                (self.root / 'readback.dxf').unlink()


if __name__ == '__main__':
    unittest.main()
