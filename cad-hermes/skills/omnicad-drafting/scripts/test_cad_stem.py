"""Stepped stem details through native dimensions, DWG readback and PDF rendering."""

import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from ezdxf.lldxf.const import DIM_LINEAR
from ezdxf.math import Vec2

from cad_section import dimension_label
from deliver_drawing import build_dxf, main, read_drawing, verify_readback
from test_cad_section import tool


def dimension(name, start, end, base, expected, angle=0):
    return {'type': 'linear_dimension', 'layer': 'DIMENSIONS', 'id': name, 'expected': expected,
            'start': start, 'end': end, 'base': base, 'angle': angle}


def profile(revised=False):
    """Custom segment IDs affect the main dimensions but not the detail ordinals."""
    length, diameter = (100, 42) if revised else (90, 40)
    segments = [{'length': 50, 'diameter': 30},
                {'id': 'fit', 'length': length, 'diameter': diameter, 'designation': 'k6'},
                {'length': 40, 'diameter': 24}]
    items = []
    x = 0
    for i, segment in enumerate(segments, 1):
        prefix = 'segment-' + segment.get('id', str(i))
        size = segment['length']
        center = x + size / 2
        radius = segment['diameter'] / 2
        items.append(dimension(prefix + '-length', [x, -radius], [x + size, -radius], [x, -31], size))
        items.append(dimension(prefix + '-diameter', [center, -radius], [center, radius],
                               [center, 0], 2 * radius, 90))
        x += size
    items.append(dimension('total-length', [0, -15], [x, -12], [0, -41], x))
    items.append({'type': 'line', 'layer': 'CENTER', 'start': [-5, 0], 'end': [x + 5, 0]})
    return {'stem': {'recipe': {'units': 'mm', 'segments': segments}}, 'entities': items,
            'layers': {'CENTER': {'linetype': 'CENTER'}, 'HIDDEN': {'linetype': 'DASHED'}}}


def machining(revised=False, tip=0):
    request = profile(revised)
    left, middle, right = request['stem']['recipe']['segments']
    left['square'] = {'side': 14, 'length': 18, 'angleDegrees': 0}
    middle['slot'] = {'width': 8, 'totalLength': 36, 'offset': 20, 'depth': 4, 'face': 'front'}
    right['thread'] = {'kind': 'internal', 'diameter': 8, 'pitch': 1.25, 'grade': '6H', 'hand': 'right',
                       'length': 12, 'drillDiameter': 6.8, 'drillDepth': 16, 'tipDepth': tip}
    section = [[176, 68], [200, 68], [200, 76.6], [184, 76.6]]
    if tip:
        section.append([184 - tip, 80])
    section.extend([[184, 83.4], [200, 83.4], [200, 92], [176, 92]])
    request['entities'].extend([
        {'type': 'text', 'layer': 'NOTES', 'text': '左端方头 □14 转角 0°', 'height': 2.5, 'insert': [0, 120]},
        {'type': 'text', 'layer': 'NOTES', 'text': 'M8×1.25-6H 右旋', 'height': 2.5, 'insert': [160, 120]},
        {'type': 'text', 'layer': 'NOTES', 'text': '轴向长圆键槽', 'height': 2.5, 'insert': [65, 120]},
        {'type': 'arc', 'layer': 'OUTLINE', 'center': [74, 80], 'radius': 4, 'start_angle': 90, 'end_angle': 270},
        {'type': 'arc', 'layer': 'OUTLINE', 'center': [102, 80], 'radius': 4, 'start_angle': 270, 'end_angle': 90},
        {'type': 'line', 'layer': 'HIDDEN', 'start': [168, 4], 'end': [180, 4]},
        {'type': 'polyline', 'layer': 'HIDDEN', 'closed': False, 'points': [[180, 3.4], [164, 3.4], [164, -3.4]]},
        {'type': 'hatch', 'layer': 'HATCH', 'points': section},
        {'type': 'polyline', 'layer': 'SECTION', 'closed': True, 'points': section},
        dimension('stem-detail-1-square-side-dimension', [0, 87], [14, 87], [14, 105], 14),
        dimension('stem-detail-1-square-length-dimension', [25, 73], [43, 65], [34, 55], 18),
        dimension('stem-detail-2-slot-width-dimension', [102, 76], [102, 84], [122, 80], 8, 90),
        dimension('stem-detail-2-slot-totalLength-dimension', [70, 80], [106, 80], [70, 110], 36),
        dimension('stem-detail-2-slot-offset-dimension', [50, 60], [70, 80], [50, 50], 20),
        dimension('stem-detail-2-slot-depth-dimension', [146, 84], [150, 80], [150, 110], 4),
        dimension('stem-detail-3-thread-diameter-dimension', [200, 76], [200, 84], [210, 80], 8, 90),
        dimension('stem-detail-3-thread-length-dimension', [200, 84], [188, 84], [194, 102], 12),
        dimension('stem-detail-3-thread-drillDiameter-dimension', [184, 76.6], [184, 83.4], [164, 80], 6.8, 90),
        dimension('stem-detail-3-thread-drillDepth-dimension', [200, 76.6], [184, 76.6], [184, 58], 16),
    ])
    if tip:
        request['entities'].append(dimension('stem-detail-3-thread-tipDepth-dimension', [184, 76.6],
                                             [184 - tip, 80], [184, 48], tip))
    return request


def mirrored():
    request = profile()
    left, _, right = request['stem']['recipe']['segments']
    left['thread'] = {'kind': 'external', 'diameter': 30, 'pitch': 2, 'grade': '6g', 'hand': 'left',
                      'length': 18.125, 'rootDiameter': 27.035}
    right['square'] = {'side': 14, 'length': 18, 'angleDegrees': 68.85}
    angle = 180 - right['square']['angleDegrees']
    axis = Vec2.from_deg_angle(angle)
    center = Vec2(165.25, 80)
    start = center - 7 * axis - 7 * axis.orthogonal()
    request['entities'].extend([
        dimension('stem-detail-1-thread-diameter-dimension', [0, 65], [0, 95], [-10, 80], 30, 90),
        dimension('stem-detail-1-thread-length-dimension', [0, 95], [18.125, 95], [0, 105], 18.125),
        dimension('stem-detail-1-thread-rootDiameter-dimension', [18.125, 66.4825], [18.125, 93.5175],
                  [38, 80], 27.035, 90),
        dimension('stem-detail-3-square-side-dimension', list(start), list(start + 14 * axis),
                  list(start - 15 * axis.orthogonal()), 14, angle),
        dimension('stem-detail-3-square-length-dimension', [135, 70], [117, 68], [126, 58], 18),
        {'type': 'arc', 'layer': 'NOTES', 'center': list(center), 'radius': 17, 'start_angle': angle, 'end_angle': 180},
    ])
    return request


class StemDeliveryTests(unittest.TestCase):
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
        return saved

    def check_dimensions(self, doc, request, extra, revised=False):
        main_labels = ['50', 'Ø30', '100', 'Ø42 k6', '40', 'Ø24', '(190)'] if revised else [
            '50', 'Ø30', '90', 'Ø40 k6', '40', 'Ø24', '(180)']
        items = [item for item in request['entities'] if item['type'] == 'linear_dimension']
        dims = doc.modelspace().query('DIMENSION')
        for dim, item, label in zip(dims, items, main_labels + extra, strict=True):
            with self.subTest(dimension=item['id']):
                self.assertEqual(dim.dimtype, DIM_LINEAR)
                self.assertEqual(dim.dxf.text, '<>')
                self.assertEqual(dimension_label(dim)[2], (label,))
                self.assertAlmostEqual(dim.get_measurement(), item['expected'], places=8)
                self.assertAlmostEqual(dim.dxf.actual_measurement, dim.get_measurement(), places=8)
        return dims

    def test_main_dimensions_and_custom_segment_ids_without_features(self):
        request = profile()
        dims = self.check_dimensions(self.build(request), request, [])
        self.assertEqual(dims[3].dxf.text_midpoint.y, 0)

    def test_editable_main_and_detail_dimensions_and_short_labels(self):
        for revised in (False, True):
            request = machining(revised)
            doc = self.build(request)
            dims = self.check_dimensions(doc, request, ['14', '18', '8', '36', '20', '4', 'Ø8', '12', 'Ø6.8', '16'],
                                         revised)
            self.assertGreater(dims[3].dxf.text_midpoint.y, 0)
            self.assertGreater(dims[12].dxf.text_midpoint.y, 110 + dims[12].override().get('dimexe'))
            self.assertLess(dims[14].dxf.defpoint2.x, dims[14].dxf.defpoint3.x)
            drill = dims[15]
            self.assertLess(drill.dxf.text_midpoint.x, 164 - drill.override().get('dimexe'))
            drill.dxf.defpoint3 = drill.dxf.defpoint2 + (0, 6.825, 0)
            drill.render()
            self.assertEqual(dimension_label(drill)[2], ('Ø6.825',))
            self.assertEqual(dims[7].override().get('dimpost'), '<>')
            self.assertEqual(dims[3].override().get('dimpost'), 'Ø<> k6')
            scale = 1.05 if revised else 1
            hatch = doc.modelspace().query('HATCH')[0]
            self.assertAlmostEqual(hatch.dxf.pattern_scale, scale)
            self.assertEqual(hatch.pattern.lines[0].angle, 45)

    def test_mirrored_side_and_external_thread(self):
        request = mirrored()
        dims = self.check_dimensions(self.build(request), request, ['Ø30', '18.125', 'Ø27.035', '14', '18'])
        self.assertAlmostEqual(dims[-2].dxf.angle, 111.15)
        self.assertAlmostEqual(dims[-2].dxf.text_rotation, -68.85)
        self.assertLess(dims[-1].dxf.defpoint2.x, dims[-1].dxf.defpoint3.x)

    def test_chamfers_use_editable_linear_sizes_at_both_ends(self):
        request = profile()
        segments = request['stem']['recipe']['segments']
        segments[0]['chamfer'] = {'size': 2, 'angleDegrees': 45}
        segments[-1]['chamfer'] = {'size': 1.25, 'angleDegrees': 45}
        request['entities'].extend([
            dimension('stem-detail-1-chamfer-size-dimension', [0, 93], [2, 95], [0, 105], 2),
            dimension('stem-detail-3-chamfer-size-dimension', [180, 90.75], [178.75, 92], [180, 105], 1.25),
        ])
        dims = self.check_dimensions(self.build(request), request, ['2', '1.25'])
        self.assertLess(dims[-1].dxf.defpoint2.x, dims[-1].dxf.defpoint3.x)
        self.assertGreater(dims[-1].dxf.text_midpoint.y, 105)
        request['entities'][-1]['id'] = 'stem-detail-3-chamfer-diameter-dimension'
        with self.assertRaisesRegex(ValueError, 'dimension ID'):
            self.build(request)

    def test_rejects_non_micrometre_and_stale_projection(self):
        for value in (2.1251, 2.124):
            request = machining(tip=2.125)
            request['entities'][-1]['expected'] = value
            with self.subTest(value=value), self.assertRaisesRegex(ValueError, 'thread-tipDepth'):
                self.build(request)
        request = machining()
        request['entities'][-1]['id'] = 'stem-detail-0-thread-drillDepth-dimension'
        with self.assertRaisesRegex(ValueError, 'dimension ID'):
            self.build(request)

    def test_rejects_changed_transforms_dashes_fonts_and_placements(self):
        original = self.build(machining(tip=2.125))
        other = read_drawing(self.dxf)
        arc = other.modelspace().query('ARC')[-1]
        arc.dxf.start_angle, arc.dxf.end_angle = -90, 90
        verify_readback(original, other)
        for kind, change in [
            ('ARC', lambda d: setattr(d.modelspace().query('ARC')[-1].dxf, 'end_angle', 270)),
            ('ARC', lambda d: setattr(d.modelspace().query('ARC')[0].dxf, 'extrusion', (0, 0, -1))),
            ('LWPOLYLINE', lambda d: setattr(d.modelspace().query('LWPOLYLINE')[0].dxf, 'elevation', 1)),
            ('HATCH', lambda d: d.modelspace().query('HATCH')[0].paths[0].vertices.pop(4)),
            ('LINE', lambda d: setattr(d.layers.get('HIDDEN').dxf, 'linetype', 'Continuous')),
            ('LINE', lambda d: setattr(d.modelspace().query('LINE')[-1].dxf, 'ltscale', 2)),
            ('LINE', lambda d: d.header.__setitem__('$LTSCALE', 2)),
            ('TEXT', lambda d: setattr(d.modelspace().query('TEXT')[0].dxf, 'text_generation_flag', 2)),
            ('TEXT', lambda d: setattr(d.styles.get('CADSymbols').dxf, 'font', 'simhei.ttf')),
            ('DIMENSION', lambda d: setattr(d.dimstyles.get('Standard').dxf, 'dimtxsty', 'Standard')),
            ('DIMENSION', lambda d: setattr(d.modelspace().query('DIMENSION')[-1].dxf, 'text_rotation', 90)),
            ('DIMENSION', lambda d: setattr(d.modelspace().query('DIMENSION')[-1].dxf, 'text_midpoint', (0, 0))),
            ('DIMENSION', lambda d: setattr(d.modelspace().query('DIMENSION')[-1].dxf, 'actual_measurement', -1)),
        ]:
            doc = read_drawing(self.dxf)
            change(doc)
            with self.subTest(kind=kind, change=change), self.assertRaisesRegex(ValueError, kind):
                verify_readback(original, doc)

    @unittest.skipUnless(tool('dxf2dwg') and tool('dwgread'), 'Requires LibreDWG')
    def test_libredwg_preserves_pointed_drill_rotated_square_and_symbols(self):
        for name, request, labels in [
            ('drill', machining(tip=2.125), ['14', '18', '8', '36', '20', '4', 'Ø8', '12', 'Ø6.8', '16', '2.125']),
            ('square', mirrored(), ['Ø30', '18.125', 'Ø27.035', '14', '18']),
        ]:
            with self.subTest(name=name):
                self.build(request)
                argv = ['deliver_drawing.py', str(self.root), 'convert', '--name', name,
                        '--converter', tool('dxf2dwg'), '--reader', tool('dwgread')]
                with patch('sys.argv', argv), patch('deliver_drawing.autocad_2019_console', return_value=None):
                    main()
                path = self.root / 'readback.dxf'
                doc = read_drawing(path)
                self.check_dimensions(doc, request, labels)
                if name == 'drill':
                    texts = doc.modelspace().query('TEXT')
                    self.assertEqual([t.dxf.style for t in texts], ['CADSymbols', 'CADSymbols', 'Standard'])
                    self.assertEqual(doc.linetypes.get('DASHED').simplified_line_pattern(), (6, 3))
                path.unlink()

    @unittest.skipUnless(os.name == 'nt', 'Rendering requires the installed Windows CAD fonts')
    def test_pdf_renders_chinese_symbols_and_decimal_points(self):
        from ezdxf.addons.drawing.pipeline import RenderPipeline2d
        from pypdf import PdfReader

        self.build(machining(tip=2.125))
        self.dxf.replace(self.root / 'readback.dxf')
        argv = ['deliver_drawing.py', str(self.root), 'render', '--name', 'stem']
        with patch('sys.argv', argv), patch.object(
            RenderPipeline2d, 'draw_text', autospec=True, side_effect=RenderPipeline2d.draw_text,
        ) as draw:
            main()
        rendered = [call.args[1] for call in draw.call_args_list]
        for label in ('左端方头 □14 转角 0°', 'M8×1.25-6H 右旋', '轴向长圆键槽', 'Ø40 k6', 'Ø6.8', '2.125'):
            self.assertIn(label, rendered)
        page = PdfReader(self.root / 'stem.pdf').pages[0]
        self.assertIn(b'f', [op for _, op in page.get_contents().operations])


if __name__ == '__main__':
    unittest.main()
