"""S03 datum feature geometry and ordered frame reference checks."""

from copy import deepcopy
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from ezdxf.enums import TextEntityAlignment
from ezdxf.math import Vec2

from cad_datum import check_datums
from deliver_drawing import build_dxf, main, read_drawing, verify_readback
from test_cad_section import tool


def drawing() -> dict:
    return {'entities': [
        {'type': 'feature_control_frame', 'layer': 'DIMENSIONS', 'id': 'position',
         'insert': [30, 28], 'height': 6, 'cells': [
             {'symbol': 'position', 'width': 8}, {'value': '0.05', 'width': 12},
             {'datum': 'BC', 'width': 10}, {'datum': 'A', 'width': 8},
         ]},
        {'type': 'datum_feature', 'id': 'datum-a', 'layer': 'DIMENSIONS', 'datum': 'A',
         'targetId': 'bottom', 'point': [10, 0], 'base': [10, -10], 'height': 2.5},
        {'type': 'datum_feature', 'id': 'datum-bc', 'layer': 'DIMENSIONS', 'datum': 'BC',
         'targetId': 'profile', 'edgeIndex': 3, 'point': [30, 10], 'base': [20, 10], 'height': 2.5},
        {'type': 'line', 'id': 'bottom', 'layer': 'OUTLINE', 'start': [25, 0], 'end': [0, 0]},
        {'type': 'polyline', 'id': 'profile', 'layer': 'OUTLINE', 'closed': True,
         'points': [[30, 0], [65, 0], [65, 20], [30, 20]]},
    ]}


class DatumTests(unittest.TestCase):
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
        check_datums(request, saved)
        return saved

    def check_geometry(self, doc):
        space = doc.modelspace()
        polygons = [p for p in space.query('LWPOLYLINE') if p.dxf.layer == 'DIMENSIONS']
        self.assertTrue(all(p.closed and not p.has_arc for p in polygons))
        vertices = [set(map(tuple, p.get_points('xy'))) for p in polygons]
        self.assertIn({(8.5, 0), (11.5, 0), (10, -2.5)}, vertices)
        self.assertIn({(30, 8.5), (30, 11.5), (27.5, 10)}, vertices)
        self.assertIn({(7.5, -12.5), (12.5, -12.5), (12.5, -7.5), (7.5, -7.5)}, vertices)
        self.assertIn({(16.25, 7.5), (23.75, 7.5), (23.75, 12.5), (16.25, 12.5)}, vertices)
        lines = [(Vec2(line.dxf.start), Vec2(line.dxf.end)) for line in space.query('LINE')]
        self.assertIn(((10, -2.5), (10, -7.5)), lines)
        self.assertIn(((27.5, 10), (23.75, 10)), lines)
        labels = {}
        for text in space.query('TEXT'):
            alignment, anchor, _ = text.get_placement()
            self.assertEqual(alignment, TextEntityAlignment.MIDDLE_CENTER)
            labels[tuple(Vec2(anchor))] = text.dxf.text
            if anchor.y != 31:
                self.assertEqual(text.dxf.style.upper(), 'CADSYMBOLS')
                self.assertEqual(text.dxf.height, 2.5)
        self.assertEqual(labels, {(10, -10): 'A', (20, 10): 'BC', (44, 31): '0.05',
                                  (55, 31): 'BC', (64, 31): 'A'})

    def test_hollow_triangles_leader_ends_and_reverse_frame_order(self):
        self.check_geometry(self.build(drawing()))

    def test_minimum_distances_and_opposite_normals(self):
        request = drawing()
        request['entities'][1].update(point=[1.5, 0], base=[1.5, 7.5])
        request['entities'][2].update(base=[37.5, 10])
        self.build(request)

    def test_rejects_invalid_geometry_and_ambiguous_targets(self):
        for change in [{'datum': 'abc'}, {'datum': 'Aa'}, {'datum': 'ABC'}, {'height': 0},
                       {'layer': 'NOTES'}, {'targetId': 'position'}, {'edgeIndex': 0},
                       {'base': [10, -7.49]}, {'base': [10.1, -10]}, {'base': [20, 0]},
                       {'point': [10, 0.1]}, {'point': [1.49, 0], 'base': [1.49, 10]}]:
            request = drawing()
            request['entities'][1].update(change)
            with self.subTest(change=change), self.assertRaises(ValueError):
                self.build(request)
        for index in (True, None, -1, 0, 4):
            request = drawing()
            request['entities'][2]['edgeIndex'] = index
            with self.subTest(index=index), self.assertRaises(ValueError):
                self.build(request)
        request = drawing()
        request['entities'][-1]['closed'] = False
        with self.assertRaisesRegex(ValueError, 'edgeIndex'):
            self.build(request)
        request = drawing()
        request['entities'][3]['start'] = [25, 1]
        with self.assertRaisesRegex(ValueError, 'horizontal or vertical'):
            self.build(request)
        request = drawing()
        request['entities'].append(request['entities'][3].copy())
        with self.assertRaisesRegex(ValueError, 'datum target'):
            self.build(request)

    def test_explicit_references_require_unique_features_per_letter_and_per_frame(self):
        request = drawing()
        request['entities'].pop(2)
        with self.assertRaisesRegex(ValueError, 'Missing datum feature'):
            self.build(request)
        request = drawing()
        request['entities'][2]['datum'] = 'A'
        with self.assertRaisesRegex(ValueError, 'Duplicate'):
            self.build(request)
        request = drawing()
        other = deepcopy(request['entities'][0])
        other.update(id='position-2', insert=[30, 42])
        request['entities'].append(other)
        self.build(request)
        other['cells'][-1]['datum'] = 'BC'
        with self.assertRaisesRegex(ValueError, 'Duplicate datum in feature control frame'):
            self.build(request)

    def test_legacy_frame_keeps_original_cells_without_feature_link_validation(self):
        frame = drawing()['entities'][0]
        frame['cells'][2]['datum'] = 'A-B'
        doc = self.build({'entities': [frame]})
        self.assertEqual([text.dxf.text for text in doc.modelspace().query('TEXT')], ['0.05', 'A-B', 'A'])

    def test_rejects_swapped_frame_letters_even_when_both_dxf_files_match(self):
        request = drawing()
        doc = self.build(request)
        labels = [text for text in doc.modelspace().query('TEXT') if text.dxf.text in ('BC', 'A')]
        labels[0].dxf.text, labels[1].dxf.text = labels[1].dxf.text, labels[0].dxf.text
        doc.saveas(self.dxf)
        doc.saveas(self.root / 'readback.dxf')
        args = ['deliver_drawing.py', str(self.root), 'convert', '--name', 'datum',
                '--converter', 'dxf2dwg', '--reader', 'dwgread']
        with patch('sys.argv', args), patch('deliver_drawing.run'), patch(
                'deliver_drawing.autocad_2019_console', return_value=None):
            with self.assertRaisesRegex(ValueError, 'frame order'):
                main()

    @unittest.skipUnless(tool('dxf2dwg') and tool('dwgread'), 'Requires LibreDWG')
    def test_real_dwg_keeps_both_datum_features_and_cell_order(self):
        self.build(drawing())
        args = ['deliver_drawing.py', str(self.root), 'convert', '--name', 'datum',
                '--converter', tool('dxf2dwg'), '--reader', tool('dwgread')]
        with patch('sys.argv', args), patch('deliver_drawing.autocad_2019_console', return_value=None):
            main()
        self.check_geometry(read_drawing(self.root / 'readback.dxf'))


if __name__ == '__main__':
    unittest.main()
