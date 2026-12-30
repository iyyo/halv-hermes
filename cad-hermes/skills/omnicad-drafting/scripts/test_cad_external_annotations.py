"""验证真实端视块、图纸坐标、原始标注和不可恢复的读图缺失。"""

from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from xml.etree import ElementTree as ET

import ezdxf
from ezdxf.enums import TextEntityAlignment

from cad_external_annotations import annotations
from cad_external_views import _view
from deliver_drawing import read_dwg
from test_cad_section import tool


RX = Path(__file__).resolve().parents[4] / '.codex' / 'valve-references-20261227' / 'UC_001_07_04.dwg'
READER = tool('dwgread')


def pixel(point):
    return 400 + 3 * point[0], 700 - 3 * point[1]


def face(doc, ref):
    return _view(doc, {'name': ref.dxf.name, 'path': [ref.dxf.handle], 'localToModel': list(ref.matrix44())})


class AnnotationTests(unittest.TestCase):
    def setUp(self):
        self.doc = ezdxf.new(setup=True)
        self.block = self.doc.blocks.new('端视')
        self.block.add_circle((0, 0), 10)
        self.ref = self.doc.modelspace().add_blockref('端视', (1200, 2000), dxfattribs={'color': 3})
        self.view = face(self.doc, self.ref)
        self.root = ET.Element('svg')

    def paint(self):
        marks = annotations(self.doc, self.view)
        segments, boxes = marks.paint(self.root, pixel, 3)
        self.assertEqual(marks.paint(None, pixel, 3), (segments, boxes))
        return marks, segments, boxes

    def test_local_text_layer_inheritance_rotation_and_extent(self):
        self.doc.layers.add('红色', color=1)
        text = self.block.add_text(r'\U+4E2D文%%p0.1', height=3, rotation=90, dxfattribs={'layer': '红色'})
        text.set_placement((10, 20), align=TextEntityAlignment.MIDDLE_CENTER)
        self.block.add_mtext(r'阀体 A\P%%c45', dxfattribs={'char_height': 2, 'color': 0}).set_location((-12, 8))
        marks, segments, boxes = self.paint()
        self.assertFalse(segments)
        self.assertEqual(len(boxes), 3)
        self.assertEqual([t.text for t in self.root.iter('text')], ['中文±0.1', '阀体 A', 'Ø45'])
        group = self.root.find('g[@data-annotation="TEXT"]')
        self.assertEqual(group.get('data-handle'), text.dxf.handle)
        label = group.find('text')
        self.assertEqual(label.get('fill'), '#ff0000')
        self.assertTrue(label.get('transform').startswith('rotate(-90'))
        self.assertEqual(self.root.find('g[@data-annotation="MTEXT"]/text').get('fill'), '#00ff00')
        left, top, right, bottom = boxes[0]
        self.assertTrue(left < 430 < right and top < 640 < bottom)
        self.assertGreater(bottom - top, right - left)
        self.assertEqual(min(pixel(p)[0] for p in marks.points), min(b[0] for b in boxes))
        self.assertEqual(max(pixel(p)[1] for p in marks.points), max(b[3] for b in boxes))

    def test_visible_direct_entities_only(self):
        self.doc.layers.add('关闭').off()
        self.doc.layers.add('冻结').freeze()
        self.block.add_text('隐藏', dxfattribs={'invisible': 1})
        self.block.add_text('不可见', dxfattribs={'layer': '关闭'})
        self.block.add_mtext('冻结标注', dxfattribs={'layer': '冻结'})
        self.doc.modelspace().add_text('图框')
        self.doc.blocks.new('详图').add_text('放大详图')
        self.block.add_blockref('详图', (0, 0))
        marks, segments, boxes = self.paint()
        self.assertEqual((marks.points, segments, boxes, list(self.root)), ([], [], [], []))

    def test_dimension_uses_cached_graphics_including_override_and_real_tolerance(self):
        dim = self.block.add_linear_dim(base=(0, 24), p1=(0, 0), p2=(10, 0))
        dim.render()
        picture = dim.dimension.get_geometry_block()
        label = picture.query('MTEXT').first
        label.text = r'\A1;实测%%c9.95{\H0.5x;\S+0.1^-0.2;}'
        label.rgb = (12, 34, 56)
        _, segments, boxes = self.paint()
        self.assertEqual([t.text for t in self.root.iter('text')], ['实测Ø9.95', '+0.1', '-0.2'])
        self.assertEqual(self.root.find('g/text').get('fill'), '#0c2238')
        self.assertGreaterEqual(len(boxes), 3)
        for line in picture.query('LINE'):
            self.assertIn((pixel(line.dxf.start), pixel(line.dxf.end)), segments)
        self.assertEqual(self.root.find('g').get('data-handle'), dim.dimension.dxf.handle)

    def test_leader_vertices_and_filled_arrow_in_absolute_coordinates(self):
        leader = self.block.add_leader([(0, 0), (5, 10), (15, 10)])
        _, segments, boxes = self.paint()
        group = self.root.find('g[@data-annotation="LEADER"]')
        self.assertEqual(group.get('data-handle'), leader.dxf.handle)
        self.assertEqual(segments, [((400, 700), (415, 670)), ((415, 670), (445, 670))])
        arrow = group.find('polygon[@data-kind="SOLID"]')
        pts = [tuple(map(float, pair.split(','))) for pair in arrow.get('points').split()]
        xs, ys = zip(*pts)
        self.assertEqual(boxes, [(min(xs), min(ys), max(xs), max(ys))])

    def test_missing_dimension_picture_or_text_is_not_reconstructed(self):
        dim = self.block.add_linear_dim(base=(0, 15), p1=(0, 0), p2=(10, 0))
        with self.assertRaisesRegex(ValueError, '缺少尺寸图形块'):
            annotations(self.doc, self.view)
        dim.render()
        block = dim.dimension.get_geometry_block()
        block.delete_entity(block.query('MTEXT').first)
        with self.assertRaisesRegex(ValueError, '缺少实际显示文字'):
            annotations(self.doc, self.view)

    def test_limits_and_invalid_coordinates_fail_before_paint(self):
        text = self.block.add_text('检验')
        with patch('cad_external_annotations.MAX_POINTS', 3), self.assertRaisesRegex(ValueError, '超限'):
            annotations(self.doc, self.view)
        text.dxf.insert = (float('nan'), 0)
        with self.assertRaisesRegex(ValueError, text.dxf.handle):
            annotations(self.doc, self.view)

    @unittest.skipUnless(READER and RX.is_file(), '需要 RX 原图及 LibreDWG')
    def test_rx_preserves_dimension_symbols_angular_arc_and_solid_arrows(self):
        with TemporaryDirectory() as temp:
            self.doc = read_dwg(READER, RX, Path(temp) / 'rx.dxf')
        self.view = face(self.doc, self.doc.entitydb['7E'])
        self.assertEqual(self.view.name, 'Rzutowanie_1')
        marks, segments, boxes = self.paint()
        expected = {'96': 'Ø90', 'A4': 'Ø7', 'B1': 'Ø72', 'BF': '120.0°', 'CF': 'Ø51'}
        groups = {g.get('data-handle'): g for g in self.root.findall('g[@data-annotation="DIMENSION"]')}
        self.assertEqual({handle: ''.join(g.itertext()) for handle, g in groups.items()}, expected)
        self.assertEqual(len(self.root.findall('.//polygon[@data-kind="SOLID"]')), 10)
        self.assertEqual(len(boxes), 15)
        arc = self.doc.entitydb['BF'].get_geometry_block().query('ARC').first
        path = groups['BF'].find('path[@data-kind="ARC"]')
        self.assertIn(f'A{arc.dxf.radius * 3} {arc.dxf.radius * 3} 0 0 0', path.get('d'))
        self.assertTrue(any(a == pixel(arc.start_point) for a, _ in segments))
        self.assertTrue(any(b == pixel(arc.end_point) for _, b in segments))
        self.assertLessEqual(min(p[1] for p in marks.points), arc.dxf.center.y - arc.dxf.radius)
        self.assertGreater(len(segments), len(self.root.findall('.//line')))


if __name__ == '__main__':
    unittest.main()
