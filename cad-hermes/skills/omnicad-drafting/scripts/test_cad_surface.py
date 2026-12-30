"""B104/S03 native leader, shaft finish and editable frame regression tests."""

import json
import math
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from ezdxf.math import Vec2

from cad_surface import finish_text, text_insert
from deliver_drawing import build_dxf, main, read_drawing, verify_readback
from test_cad_section import tool


def stem(removal: str = 'required') -> dict:
    spec = {'parameter': 'Ra', 'value': 1.6, 'unit': 'μm', 'removal': removal}
    segments = [{'length': 50, 'diameter': 30}, {'length': 90, 'diameter': 40, 'roughness': spec,
                 'slot': {'width': 8, 'totalLength': 36, 'offset': 20, 'depth': 4, 'face': 'front'}}]
    return {'stem': {'recipe': {'segments': segments}}, 'sheet': {'bounds': [-5, -25, 145, 45]},
            'layers': {'DIMENSIONS': {'weight': 25, 'color': 7}}, 'entities': [
                {'type': 'surface_finish', 'id': 'segment-2-roughness', 'layer': 'DIMENSIONS', **spec,
                 'targetId': 'stem-profile', 'edgeIndex': 2, 'source': 'stem.segments[1].roughness.value',
                 'point': [70, 20], 'base': [70, 30], 'height': 2.5},
                {'type': 'polyline', 'layer': 'OUTLINE', 'id': 'stem-profile', 'closed': True,
                 'points': [[0, 15], [50, 15], [50, 20], [140, 20], [140, -20], [50, -20], [50, -15], [0, -15]]},
            ]}


def frame() -> dict:
    return {'entities': [
        {'type': 'leader', 'id': 'pointer', 'layer': 'DIMENSIONS', 'targetId': 'edge',
         'annotationId': 'frame', 'point': [6, 0], 'base': [12, 8], 'height': 2.5},
        {'type': 'feature_control_frame', 'id': 'frame', 'layer': 'DIMENSIONS',
         'insert': [18, 5], 'height': 6, 'cells': [{'symbol': 'flatness', 'width': 8}, {'value': '0.1', 'width': 10}]},
        {'type': 'line', 'id': 'edge', 'start': [0, 0], 'end': [10, 0]},
    ]}


class SurfaceTests(unittest.TestCase):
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
        return saved

    def check_arrow(self, doc, expected):
        leader = doc.modelspace().query('LEADER')[0]
        self.assertEqual([Vec2(vertex) for vertex in leader.vertices], list(map(Vec2, expected)))
        self.assertEqual(leader.dxf.has_arrowhead, 1)
        arrows = [part for part in leader.virtual_entities() if part.dxftype() == 'SOLID']
        self.assertEqual(len(arrows), 1)
        point, bend = map(Vec2, expected[:2])
        along = (bend - point).normalize()
        relative = [Vec2(vertex) - point for vertex in arrows[0].wcs_vertices()]
        self.assertEqual(sorted(round(vertex.dot(along), 8) for vertex in relative), [0, 2, 2])
        self.assertEqual(sorted(round(vertex.det(along), 8) for vertex in relative), [-0.375, 0, 0.375])

    def test_symbol_geometry_removal_and_editable_text(self):
        for removal in ('required', 'prohibited', 'unspecified'):
            with self.subTest(removal=removal):
                request = stem(removal)
                doc = self.build(request)
                self.check_arrow(doc, [(70, 20), (70, 30), (75, 30)])
                span = 2.5 / math.sqrt(3)
                left, right = (75 - span, 32.5), (75 + 2 * span, 35)
                lines = [((75, 30), left), ((75, 30), right), (right, (right[0] + 14, 35))]
                if removal == 'required':
                    lines.append((left, (75 + span, 32.5)))
                space = doc.modelspace()
                self.assertCountEqual([(Vec2(line.dxf.start), Vec2(line.dxf.end)) for line in space.query('LINE')],
                                      [(Vec2(a), Vec2(b)) for a, b in lines])
                circles = space.query('CIRCLE')
                self.assertEqual(len(circles), int(removal == 'prohibited'))
                if circles:
                    self.assertEqual(Vec2(circles[0].dxf.center), (75, 31.5))
                    self.assertAlmostEqual(circles[0].dxf.radius, 0.75)
                text = space.query('TEXT')[0].dxf
                self.assertEqual((text.text, text.style, text.halign, text.valign), ('Ra 1.6', 'CADSymbols', 0, 0))
                self.assertEqual(Vec2(text.insert), (right[0] + 1, 36.25))
                self.assertEqual(text_insert(request['entities'][0]), (right[0] + 1, 36.25))

    def test_text_limits_and_greek_mu(self):
        for value, text in [(0.000001, 'Rz 0.000001'), (1e6, 'Rz 1000000'), (12.34, 'Rz 12.34')]:
            self.assertEqual(finish_text({'parameter': 'Rz', 'value': value, 'unit': 'μm'}), text)
        for change in [{'value': 0}, {'value': True}, {'value': 1.0000001}, {'value': 1000001},
                       {'unit': 'µm'}, {'parameter': 'Rt'}]:
            with self.subTest(change=change), self.assertRaises(ValueError):
                finish_text({**stem()['entities'][0], **change})

    def test_frame_leader_and_target_variants(self):
        for target in [{'type': 'line', 'start': [0, 0], 'end': [10, 0]},
                       {'type': 'circle', 'center': [6, -3], 'radius': 3},
                       {'type': 'arc', 'center': [6, -3], 'radius': 3, 'start_angle': 350, 'end_angle': 95}]:
            request = frame()
            request['entities'][2] = {**target, 'id': 'edge'}
            self.check_arrow(self.build(request), [(6, 0), (12, 8), (18, 8)])

    def test_external_thread_and_square_have_separate_round_lands(self):
        for feature in [{'thread': {'kind': 'external', 'length': 30}}, {'square': {'length': 30}}]:
            request = stem()
            segment = request['stem']['recipe']['segments'][1]
            segment.pop('slot')
            segment.update(feature, id='fit')
            item = request['entities'][0]
            item['id'] = 'segment-fit-roughness'
            self.build(request)
            item.update(point=[125, 20], base=[125, 30])
            with self.subTest(feature=feature), self.assertRaisesRegex(ValueError, 'outer cylindrical'):
                self.build(request)

    def test_rejects_bad_attachment_and_stale_stem_specification(self):
        for change in [{'annotationId': 'edge'}, {'targetId': 'frame'}, {'point': [11, 0]},
                       {'base': [12, 9]}, {'edgeIndex': 0}, {'base': [18, 8]}]:
            request = frame()
            request['entities'][0].update(change)
            with self.subTest(change=change), self.assertRaises(ValueError):
                self.build(request)
        for change in [{'edgeIndex': 0}, {'edgeIndex': True}, {'source': 'stem.segments[0].roughness.value'},
                       {'point': [70, -20], 'edgeIndex': 4}, {'value': 0.8}, {'removal': 'prohibited'}]:
            request = stem()
            request['entities'][0].update(change)
            with self.subTest(change=change), self.assertRaises(ValueError):
                self.build(request)

    def test_detects_altered_native_path_arrow_block_and_missing_symbol(self):
        source = self.build(stem())
        for change in ('bend', 'arrow', 'block', 'bar', 'extra'):
            restored = read_drawing(self.dxf)
            space = restored.modelspace()
            leader = space.query('LEADER')[0]
            if change == 'bend':
                leader.vertices[1] = (71, 30, 0)
            elif change == 'arrow':
                leader.dxf.has_arrowhead = 0
            elif change == 'block':
                block = restored.blocks[leader.override().get('dimldrblk')]
                block[0].dxf.vtx1 = (-1, 0.25)
            elif change == 'bar':
                space.delete_entity(space.query('LINE')[-1])
            else:
                space.add_line((0, 0), (1, 1))
            with self.subTest(change=change), self.assertRaises(ValueError):
                verify_readback(source, restored)

    @unittest.skipUnless(tool('dxf2dwg') and tool('dwgread'), 'Requires LibreDWG')
    def test_libredwg_leader_arrow_text_readback_and_pdf(self):
        self.build(stem())
        args = ['deliver_drawing.py', str(self.root), 'convert', '--name', 'surface',
                '--converter', tool('dxf2dwg'), '--reader', tool('dwgread')]
        with patch('sys.argv', args), patch('deliver_drawing.autocad_2019_console', return_value=None):
            main()
        doc = read_drawing(self.root / 'readback.dxf')
        self.check_arrow(doc, [(70, 20), (70, 30), (75, 30)])
        row, = json.loads((self.root / 'readback.json').read_text(encoding='utf-8'))['dimensions']
        text = doc.entitydb[row['handle']]
        self.assertEqual((text.dxftype(), text.dxf.text, row['value']), ('TEXT', 'Ra 1.6', 1.6))
        self.assertAlmostEqual(row['anchor'][0], text.dxf.insert.x + 6)
        self.assertAlmostEqual(row['anchor'][1], 37.5)
        if os.name == 'nt':
            from pypdf import PdfReader
            with patch('sys.argv', ['deliver_drawing.py', str(self.root), 'render', '--name', 'surface']):
                main()
            page = PdfReader(self.root / 'surface.pdf').pages[0]
            self.assertAlmostEqual(float(page.mediabox.width), 150 / 25.4 * 72, places=5)
            # Convert the PDF path coordinates back to the declared millimetre sheet.
            vertices = {(round(float(args[0]) * 25.4 / 72 - 5, 4), round(float(args[1]) * 25.4 / 72 - 25, 4))
                        for args, op in page.get_contents().operations if op in (b'm', b'l')}
            self.assertTrue({(70, 20), (70.375, 22), (69.625, 22), (70, 30), (75, 30),
                             (73.5566, 32.5), (76.4434, 32.5), (77.8868, 35)} <= vertices)


if __name__ == '__main__':
    unittest.main()
