"""Native RF dimensions, blind sections and precision through DWG and PDF delivery."""

import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from ezdxf.lldxf.const import DIM_LINEAR

from deliver_drawing import build_dxf, main, read_drawing, verify_readback
from test_cad_section import flange, tool


def dimension(name, start, end, base, angle, expected):
    return {'id': name + '-dimension', 'type': 'linear_dimension', 'layer': 'DIMENSIONS',
            'start': start, 'end': end, 'base': base, 'angle': angle, 'expected': expected}


def blind_flange():
    """Half-inch Class 150 RF sample in mm, with a continuous web across the axis."""
    recipe = {'kind': 'blind', 'boreDiameter': 0, 'outerDiameter': 88.9, 'thickness': 9.652,
              'holeCount': 4, 'holeDiameter': 15.748, 'pitchDiameter': 60.452,
              'raisedFace': {'diameter': 35.052, 'height': 1.6002, 'face': 'front'}}
    layers = {'RAISED_FACE': {'linetype': 'CONTINUOUS'}, 'CENTER': {'linetype': 'CENTER'}}
    entities = [
        {'id': 'outer', 'type': 'circle', 'center': [0, 0], 'radius': 44.45, 'layer': 'OUTLINE'},
        {'id': 'pitch-circle', 'type': 'circle', 'center': [0, 0], 'radius': 30.226, 'layer': 'CENTER'},
        {'id': 'raised-face', 'type': 'circle', 'center': [0, 0], 'radius': 17.526, 'layer': 'RAISED_FACE'},
    ]
    for center in [[30.226, 0], [0, 30.226], [-30.226, 0], [0, -30.226]]:
        entities.append({'type': 'circle', 'center': center, 'radius': 7.874, 'layer': 'HOLES'})
    front, back, surface = -98.552, -88.9, -100.1522
    for points in [
        [[-44.45, front], [-38.1, front], [-38.1, back], [-44.45, back]],
        [[-22.352, front], [-17.526, front], [-17.526, surface], [17.526, surface],
         [17.526, front], [22.352, front], [22.352, back], [-22.352, back]],
        [[38.1, front], [44.45, front], [44.45, back], [38.1, back]],
    ]:
        entities.append({'type': 'hatch', 'points': points, 'layer': 'HATCH'})
        entities.append({'type': 'polyline', 'closed': True, 'points': points, 'layer': 'SECTION'})
    entities.extend([
        dimension('outer', [-44.45, 0], [44.45, 0], [0, 61.341], 0, 88.9),
        dimension('pitch', [-30.226, 0], [30.226, 0], [0, 52.451], 0, 60.452),
        dimension('hole', [22.352, front], [38.1, front], [30.226, -116.1542], 0, 15.748),
        dimension('thickness', [-44.45, front], [-44.45, back], [-63.119, front], 90, 9.652),
        dimension('raised-face-diameter', [-17.526, surface], [17.526, surface], [0, -107.7087], 0, 35.052),
        dimension('raised-face-height', [-17.526, front], [-17.526, surface], [-53.34, front], 90, 1.6002),
    ])
    return {'flange': {'recipe': recipe}, 'layers': layers, 'entities': entities}


def bored_flange():
    """Back RF and front counterbore, with seven- and eight-place dimensions."""
    request = flange(depth=4.5678)
    diameter, height = 113.4567891, 1.56543218
    radius, surface = diameter / 2, -200 + height
    request['flange']['recipe'].update(kind='bored', boreDiameter=100,
                                      raisedFace={'diameter': diameter, 'height': height, 'face': 'back'})
    request['layers']['RAISED_FACE'] = {'linetype': 'DASHED'}
    for item in request['entities']:
        if item.get('id') == 'thickness-dimension':
            item['base'][0] = -142
        if item.get('id') == 'hole-dimension':
            item['base'][1] = surface + 36
        if item['layer'] in ('SECTION', 'HATCH') and item['points'][0][0] == 50:
            item['points'] = item['points'][:-1] + [[radius, -200], [radius, surface], [50, surface]]
    request['entities'].extend([
        {'id': 'bore', 'type': 'circle', 'center': [0, 0], 'radius': 50, 'layer': 'OUTLINE'},
        {'id': 'raised-face', 'type': 'circle', 'center': [0, 0], 'radius': radius, 'layer': 'RAISED_FACE'},
        dimension('raised-face-diameter', [-radius, surface], [radius, surface], [0, surface + 17], 0, diameter),
        dimension('raised-face-height', [-radius, -200], [-radius, surface], [-120, -200], 90, height),
    ])
    return request


def block_text(dim):
    return [text.plain_text() for text in dim.get_geometry_block() if text.dxftype() in ('TEXT', 'MTEXT')]


class RaisedFaceTests(unittest.TestCase):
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

    def check_dimensions(self, doc, request):
        blind = request['flange']['recipe']['kind'] == 'blind'
        model = doc.modelspace()
        circle = model.query('CIRCLE[layer=="RAISED_FACE"]')
        self.assertEqual(len(circle), 1)
        self.assertAlmostEqual(circle[0].dxf.radius * 2, request['flange']['recipe']['raisedFace']['diameter'], places=8)
        self.assertEqual(doc.layers.get('RAISED_FACE').dxf.linetype.upper(), 'CONTINUOUS' if blind else 'DASHED')
        if blind:
            self.assertEqual([c.dxf.radius for c in model.query('CIRCLE[layer=="OUTLINE"]')], [44.45])
            self.assertEqual(len(model.query('HATCH')), 3)
            labels = ['Ø88.9', 'PCD Ø60.452', '4×Ø15.748', '9.652', 'Ø35.052', '1.6002']
        else:
            labels = ['Ø200', 'Ø100', 'PCD Ø150', '4×Ø18', '20', 'Ø26', '4.5678', 'Ø113.4567891', '1.56543218']
        dimensions = model.query('DIMENSION')
        items = [item for item in request['entities'] if item['type'] == 'linear_dimension']
        for dim, item, label in zip(dimensions, items, labels, strict=True):
            self.assertEqual(dim.dimtype, DIM_LINEAR)
            self.assertEqual(dim.dxf.text, '<>')
            self.assertEqual(dim.override().get('dimdsep'), ord('.'))
            self.assertAlmostEqual(dim.get_measurement(), item['expected'], places=8)
            self.assertAlmostEqual(dim.dxf.actual_measurement, dim.get_measurement(), places=8)
            self.assertEqual(block_text(dim), [label])
            if item['id'] in ('raised-face-height-dimension', 'counterbore-depth-dimension'):
                self.assertLess(dim.dxf.defpoint2.y, dim.dxf.defpoint3.y)
                text = dim.get_geometry_block().query('MTEXT')[0]
                if item['id'] == 'raised-face-height-dimension' and not blind:
                    self.assertGreater(text.dxf.insert.y, dim.dxf.defpoint3.y)
                else:
                    self.assertLess(text.dxf.insert.y, dim.dxf.defpoint2.y)
        self.assertEqual(dimensions[-2].override().get('dimpost'), 'Ø<>')
        self.assertEqual(dimensions[-1].override().get('dimpost'), '<>')
        self.assertEqual(dimensions[-1].dxf.angle, 90)

    def test_front_rf_keeps_net_thickness_and_editable_height(self):
        request = blind_flange()
        doc = self.build(request)
        self.check_dimensions(doc, request)
        height = doc.modelspace().query('DIMENSION')[-1]
        height.dxf.defpoint2 = height.dxf.defpoint3 + (0, -2.125, 0)
        height.render()
        self.assertEqual(block_text(height), ['2.125'])

    def test_rejects_stale_bore_entities_and_implicit_blind_flange(self):
        for name in ('bore', 'bore-dimension'):
            request = blind_flange()
            request['entities'].append(next(item for item in bored_flange()['entities'] if item.get('id') == name))
            with self.subTest(name=name), self.assertRaisesRegex(ValueError, 'bore'):
                self.build(request)
        request = blind_flange()
        del request['flange']['recipe']['kind']
        with self.assertRaisesRegex(ValueError, 'blind'):
            self.build(request)

    def test_rejects_precision_loss_and_changed_rf_linetype(self):
        request = bored_flange()
        original = self.build(request)
        self.check_dimensions(original, request)
        dims = original.modelspace().query('DIMENSION')
        self.assertEqual([dim.override().get('dimdec') for dim in list(dims)[-2:]], [7, 8])
        for field, value in [('dimdec', 6), ('dimdsep', ord(',')), ('dimzin', 0), ('dimrnd', 0.1)]:
            doc = read_drawing(self.dxf)
            style = doc.modelspace().query('DIMENSION')[-1].override()
            style[field] = value
            style.commit()
            with self.subTest(field=field), self.assertRaisesRegex(ValueError, 'DIMENSION'):
                verify_readback(original, doc)
        doc = read_drawing(self.dxf)
        doc.modelspace().query('DIMENSION')[-1].dxf.actual_measurement = 1.565432
        with self.assertRaisesRegex(ValueError, 'DIMENSION'):
            verify_readback(original, doc)
        doc = read_drawing(self.dxf)
        doc.layers.get('RAISED_FACE').dxf.linetype = 'CONTINUOUS'
        with self.assertRaisesRegex(ValueError, 'CIRCLE'):
            verify_readback(original, doc)

    def test_rejects_submicron_loss_in_rf_circle_section_and_fill(self):
        original = self.build(bored_flange())
        doc = read_drawing(self.dxf)
        doc.modelspace().query('CIRCLE[layer=="RAISED_FACE"]')[0].dxf.radius -= 1e-8
        with self.assertRaisesRegex(ValueError, 'CIRCLE'):
            verify_readback(original, doc)
        doc = read_drawing(self.dxf)
        outline = doc.modelspace().query('LWPOLYLINE')[0]
        x, y, *_ = outline[-1]
        outline[-1] = (x, round(y, 6))
        with self.assertRaisesRegex(ValueError, 'LWPOLYLINE'):
            verify_readback(original, doc)
        doc = read_drawing(self.dxf)
        region = doc.modelspace().query('HATCH')[0].paths[0]
        region.vertices[-1] = (x, round(y, 6), 0)
        with self.assertRaisesRegex(ValueError, 'HATCH'):
            verify_readback(original, doc)

    def test_overprecision_is_reported_before_export(self):
        request = blind_flange()
        height = request['entities'][-1]
        height['expected'] = request['flange']['recipe']['raisedFace']['height'] = 1.600200001
        height['end'][1] = height['start'][1] - height['expected']
        with self.assertRaisesRegex(ValueError, 'raised-face-height-dimension.*8 decimal'):
            self.build(request)
        self.assertFalse(self.dxf.exists())

    @unittest.skipUnless(tool('dxf2dwg') and tool('dwgread'), 'Requires LibreDWG')
    def test_libredwg_preserves_rf_and_counterbore_measurements(self):
        for name, request in [('blind', blind_flange()), ('bored', bored_flange())]:
            with self.subTest(name=name):
                self.build(request)
                argv = ['deliver_drawing.py', str(self.root), 'convert', '--name', name,
                        '--converter', tool('dxf2dwg'), '--reader', tool('dwgread')]
                with patch('sys.argv', argv), patch('deliver_drawing.autocad_2019_console', return_value=None):
                    main()
                path = self.root / 'readback.dxf'
                self.check_dimensions(read_drawing(path), request)
                path.unlink()

    @unittest.skipUnless(os.name == 'nt', 'Rendering requires the installed Windows CAD fonts')
    def test_pdf_draws_the_full_measurements_with_decimal_points(self):
        from ezdxf.addons.drawing.pipeline import RenderPipeline2d
        from pypdf import PdfReader

        for name, request, labels in [
            ('blind', blind_flange(), ['9.652', 'Ø35.052', '1.6002']),
            ('bored', bored_flange(), ['4.5678', 'Ø113.4567891', '1.56543218']),
        ]:
            with self.subTest(name=name):
                self.build(request)
                self.dxf.replace(self.root / 'readback.dxf')
                argv = ['deliver_drawing.py', str(self.root), 'render', '--name', name]
                # The PDF contains glyph outlines. Trace the text passed to the real path renderer.
                with patch('sys.argv', argv), patch.object(
                    RenderPipeline2d, 'draw_text', autospec=True, side_effect=RenderPipeline2d.draw_text,
                ) as draw:
                    main()
                rendered = [call.args[1] for call in draw.call_args_list]
                for label in labels:
                    self.assertIn(label, rendered)
                page = PdfReader(self.root / f'{name}.pdf').pages[0]
                self.assertIn(b'f', [op for _, op in page.get_contents().operations])


if __name__ == '__main__':
    unittest.main()
