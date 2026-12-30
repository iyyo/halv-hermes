"""Regression cases for independently reading a reopened A-A flatness callout."""

from copy import deepcopy
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from ezdxf.enums import TextEntityAlignment
from ezdxf.math import Vec3

from cad_readback import dimension_readings, prepare_readback, read_drawing
from deliver_drawing import build_dxf, check_features
from test_cad_flange_cut_axis import item
from test_cad_flange_flatness import project


class FlatnessReadbackTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        folder = TemporaryDirectory()
        cls.addClassCleanup(folder.cleanup)
        cls.root = Path(folder.name)
        cls.dxf = cls.root / 'test.dxf'
        cls.request = project('back', 0.027)
        (cls.root / 'input.json').write_text(json.dumps(cls.request), encoding='utf-8')
        with patch('deliver_drawing.cad_symbol_font_path', return_value=Path('STXIHEI.TTF')):
            build_dxf(cls.root, cls.dxf, Path('simhei.ttf'))
        cls.items = prepare_readback(cls.root)

    def test_missing_native_parts_block_the_reading(self):
        for kind, index in [('LWPOLYLINE', 0), ('LWPOLYLINE', 1), ('LINE', 0), ('LEADER', 0), ('TEXT', 0)]:
            with self.subTest(kind=kind, index=index):
                drawing = read_drawing(self.dxf)
                space = drawing.modelspace()
                space.delete_entity(space.query(f'{kind}[layer=="DIMENSIONS"]')[index])
                with self.assertRaises(ValueError):
                    dimension_readings(self.items, drawing)

    def test_edited_symbol_arrow_leader_and_text_block_the_reading(self):
        for change in ('symbol', 'arrow', 'tip', 'bend', 'end', 'text', 'center', 'overlay'):
            with self.subTest(change=change):
                drawing = read_drawing(self.dxf)
                space = drawing.modelspace()
                leader, = space.query('LEADER')
                text, = space.query('TEXT[layer=="DIMENSIONS"]')
                if change == 'symbol':
                    mark = space.query('LWPOLYLINE[layer=="DIMENSIONS"]')[1]
                    mark[0] = mark[1]
                elif change == 'arrow':
                    leader.dxf.has_arrowhead = 0
                elif change == 'text':
                    text.dxf.text = '0.072'
                elif change == 'center':
                    text.dxf.align_point += (0, 0.1, 0)
                elif change == 'overlay':
                    other = text.copy()
                    other.dxf.layer = 'NOTES'
                    other.dxf.text = '0.072'
                    space.add_entity(other)
                else:
                    index = ('tip', 'bend', 'end').index(change)
                    leader.vertices[index] = Vec3(leader.vertices[index]) + (0.1, 0, 0)
                with self.assertRaises(ValueError):
                    dimension_readings(self.items, drawing)
                with self.assertRaises(ValueError):
                    check_features(self.request, drawing)

    def test_missing_manifest_parts_and_matching_wrong_text_do_not_silently_pass(self):
        for change in ('flatness-leader', 'flatness-dimension', 'value'):
            with self.subTest(change=change):
                request = deepcopy(self.request)
                drawing = read_drawing(self.dxf)
                if change == 'value':
                    item(request, 'flatness-dimension')['cells'][1]['value'] = '0.072'
                    drawing.modelspace().query('TEXT[layer=="DIMENSIONS"]')[0].dxf.text = '0.072'
                else:
                    request['entities'].remove(item(request, change))
                with patch('cad_readback.read_request', return_value=request), self.assertRaises(ValueError):
                    dimension_readings(prepare_readback(self.root), drawing)

    def test_moved_face_label_cannot_hide_behind_its_old_baseline(self):
        drawing = read_drawing(self.dxf)
        label = next(t for t in drawing.modelspace().query('TEXT') if t.dxf.text == '背面')
        label.set_align_enum(TextEntityAlignment.MIDDLE_CENTER)
        label.dxf.align_point = label.dxf.insert + (0, -100, 0)
        with self.assertRaises(ValueError):
            check_features(self.request, drawing)
        with self.assertRaises(ValueError):
            dimension_readings(self.items, drawing)

    def test_leader_requires_its_section_edge_after_reopening(self):
        drawing = read_drawing(self.dxf)
        space = drawing.modelspace()
        leader = item(self.request, 'flatness-leader')
        target = item(self.request, leader['targetId'])
        loop, = [poly for poly in space.query('LWPOLYLINE[layer=="SECTION"]')
                 if list(poly.vertices()) == list(map(tuple, target['points']))]
        space.delete_entity(loop)
        with self.assertRaises(ValueError):
            dimension_readings(self.items, drawing)

    def test_recomputed_baseline_and_omitted_hook_flag_keep_the_text_handle(self):
        drawing = read_drawing(self.dxf)
        space = drawing.modelspace()
        text, = space.query('TEXT[layer=="DIMENSIONS"]')
        text.dxf.insert += (2, 3, 0)
        space.query('LEADER')[0].dxf.discard('has_hookline')
        rows = dimension_readings(self.items[::-1], drawing)
        row = next(r for r in rows if r['dimensionId'] == 'flatness-dimension')
        self.assertEqual(row, {'dimensionId': 'flatness-dimension', 'handle': text.dxf.handle,
                               'value': 0.027, 'anchor': [text.dxf.align_point.x, text.dxf.align_point.y]})
