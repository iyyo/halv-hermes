"""投影圆与独立放大详图的关联回归。"""

from io import BytesIO, StringIO
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import ezdxf
from ezdxf.xclip import XClip
from PIL import Image

from cad_dwg_precision import precision_review
from cad_external_sheet import render
from cad_view_preview import comparison, preview
from test_cad_external_sheet import DIGEST, payload


class ExternalDetailTests(unittest.TestCase):
    def setUp(self):
        self.doc = ezdxf.new()
        self.model = self.doc.modelspace()
        self.face = self.doc.blocks.new('端视')
        self.side = self.doc.blocks.new('侧视')
        self.detail = self.doc.blocks.new('局部')
        self.source = self.model.add_blockref('端视', (0, 0))
        self.model.add_blockref('侧视', (0, -100))
        self.ref = self.model.add_blockref('局部', (200, 0), dxfattribs={'xscale': 3, 'yscale': 3})
        self.face.add_circle((0, 0), 45)
        self.face.add_circle((0, 0), 28)
        self.hole = self.face.add_circle((35, 0), 4)
        self.leader = self.face.add_leader([(39, 0), (50, 10), (55, 10)])
        self.title = self.face.add_text('DETAIL A', height=2.5).set_placement((55, 10))
        self.target = self.detail.add_circle((0, 0), 4)
        self.caption = self.detail.add_text('DETAIL A', height=2.5).set_placement((-5, -9))
        for x in (-45, 45, 31, 39):
            self.side.add_line((x, 0), (x, 12))
        for x in (-28, 28):
            self.side.add_line((x, 12), (x, 18))

    def matches(self):
        report = precision_review(self.doc)
        self.assertFalse(report.get('viewMatchesIncomplete'))
        self.assertGreaterEqual(len(report['viewMatches']), 2)
        return report['viewMatches']

    def assert_no_detail(self):
        for row in self.matches():
            self.assertNotIn('detail', row)

    def test_sample_round_trip_and_equal_diameter_holes(self):
        other = self.face.add_circle((-35, 0), 4)
        for x in (-39, -31):
            self.side.add_line((x, 0), (x, 12))
        stream = StringIO()
        self.doc.write(stream)
        stream.seek(0)
        self.doc = ezdxf.read(stream)
        rows = self.matches()
        self.assertEqual(len(rows), 4)
        self.assertIn(other.dxf.handle, [row['circleHandle'] for row in rows])
        hit, = [row for row in rows if 'detail' in row]
        self.assertEqual(hit['circleHandle'], self.hole.dxf.handle)
        self.assertEqual(hit['insertPath'], [self.source.dxf.handle])
        self.assertNotIn('enlargements', hit)
        self.assertEqual(hit['detail'], {
            'insertPath': [self.ref.dxf.handle], 'viewName': '局部', 'scale': 3,
            'circleHandle': self.target.dxf.handle, 'label': 'A', 'leaderHandle': self.leader.dxf.handle,
            'sourceTextHandle': self.title.dxf.handle, 'detailTextHandle': self.caption.dxf.handle,
        })

    def test_comparison_highlights_the_correct_hole_and_both_projection_edges(self):
        hit, = [row for row in self.matches() if 'detail' in row]
        self.assert_comparison(hit)

    def assert_comparison(self, hit):
        with Image.open(BytesIO(comparison(self.doc, hit))) as image:
            self.assertEqual(image.width, 3 * 512)
            colors = image.convert('RGB')
            # 端视栏外圆右侧的斜边和水平尾段均应可见，不能仅画出关联圆。
            for x, y in ((390, 160), (403, 154)):
                patch_pixels = colors.crop((x - 2, y - 2, x + 3, y + 3))
                self.assertLess(patch_pixels.convert('L').getextrema()[0], 180)
            for offset in (0, 512, 1024):
                # Resampling blends stroke colors. Check red dominance and the two edge positions.
                marked = set()
                for x in range(512):
                    for y in range(image.height):
                        red, green, blue = colors.getpixel((x + offset, y))
                        if red > max(green, blue) + 100:
                            marked.add(x)
                            break
                self.assertTrue(marked)
                if offset < 1024:
                    self.assertGreater(min(marked), 256)
                else:
                    self.assertLess(min(marked), 256)
                if offset == 512:
                    self.assertIn(410, marked)
                    self.assertIn(450, marked)
                    self.assertNotIn(430, marked)
            self.assertEqual(hit['diameter'], 8)

    def test_open_detail_polyline_in_either_direction_and_comparison(self):
        self.face.delete_entity(self.leader)
        points = [(39, 0), (50, 10), (55, 10)]
        for add in (self.face.add_lwpolyline, self.face.add_polyline2d):
            for reverse in (False, True):
                with self.subTest(kind=add.__name__, reverse=reverse):
                    line = add(points[::-1] if reverse else points)
                    try:
                        hit, = [row for row in self.matches() if 'detail' in row]
                        self.assertEqual(hit['insertPath'], [self.source.dxf.handle])
                        self.assertEqual(hit['circleHandle'], self.hole.dxf.handle)
                        self.assertEqual(hit['detail'], {
                            'insertPath': [self.ref.dxf.handle], 'viewName': '局部', 'scale': 3,
                            'circleHandle': self.target.dxf.handle, 'label': 'A',
                            'leaderHandle': line.dxf.handle, 'sourceTextHandle': self.title.dxf.handle,
                            'detailTextHandle': self.caption.dxf.handle,
                        })
                        self.assert_comparison(hit)
                    finally:
                        self.face.delete_entity(line)

    def test_curved_or_closed_detail_polyline_is_not_a_leader(self):
        self.face.delete_entity(self.leader)
        points = [(39, 0), (50, 10), (55, 10)]
        for add in (self.face.add_lwpolyline, self.face.add_polyline2d):
            for edge in (None, 0, 1):
                with self.subTest(kind=add.__name__, curved_edge=edge):
                    line = add(points, close=edge is None)
                    try:
                        if edge is not None:
                            if line.dxftype() == 'LWPOLYLINE':
                                line[edge] = (*points[edge], 0, 0, 0.25)
                            else:
                                line.vertices[edge].dxf.bulge = 0.25
                        self.assert_no_detail()
                    finally:
                        self.face.delete_entity(line)

    def test_detail_polyline_requires_unique_label_and_leader(self):
        self.face.delete_entity(self.leader)
        self.face.add_lwpolyline([(39, 0), (50, 10), (55, 10)])
        for label in ('DETAIL A', 'DETAIL B', 'OTHER'):
            with self.subTest(overlapping=label):
                extra = self.face.add_text(label, height=2.5).set_placement((55, 10))
                try:
                    self.assert_no_detail()
                finally:
                    self.face.delete_entity(extra)
        for add in (self.face.add_polyline2d, self.face.add_leader):
            with self.subTest(second=add.__name__):
                extra = add([(35, 4), (48, 10), (55, 10)])
                try:
                    self.assert_no_detail()
                finally:
                    self.face.delete_entity(extra)

    def test_crossing_detail_line_blocks_locked_bubble_in_both_exports(self):
        self.face.delete_entity(self.leader)
        for add in (self.face.add_lwpolyline, self.face.add_polyline2d):
            with self.subTest(kind=add.__name__):
                line = add([(55, 10), (50, 10), (39, 0)])
                hit, = [row for row in self.matches() if 'detail' in row]
                data = payload([hit])
                preview_data = dict(data, format='preview')
                auto = json.loads(render(self.doc, DIGEST, preview_data))
                self.assertNotIn('issue', auto['targets'][0])
                self.assertEqual(render(self.doc, DIGEST, data), auto['svg'].encode())
                data['items'][0]['position'] = {'x': .82, 'y': .4}
                locked = json.loads(render(self.doc, DIGEST, preview_data))
                self.assertEqual(locked['targets'][0]['issue'], 'annotation')
                for fmt in ('svg', 'xlsx'):
                    with self.assertRaisesRegex(ValueError, '原图标注'):
                        render(self.doc, DIGEST, dict(data, format=fmt))
                self.face.delete_entity(line)

    def test_replaced_file_rejected_before_dwg_read(self):
        with TemporaryDirectory() as folder, patch('cad_view_preview.read_dwg') as reader:
            source = Path(folder) / 'updated.dwg'
            source.write_bytes(b'changed')
            with self.assertRaisesRegex(ValueError, '换版'):
                preview(source, '0' * 64, {})
            reader.assert_not_called()

    def test_escaped_chinese_text_from_dwg(self):
        self.title.dxf.text = r'\U+8BE6\U+56FE A'
        self.caption.dxf.text = '详图 A'
        hit, = [row for row in self.matches() if 'detail' in row]
        self.assertEqual(hit['detail']['label'], 'A')

    def test_chinese_mtext_and_same_block_copy_are_separate(self):
        self.face.delete_entity(self.title)
        self.detail.delete_entity(self.caption)
        source = self.face.add_mtext('详图 B', dxfattribs={'char_height': 2.5, 'insert': (55.5, 10)})
        target = self.detail.add_mtext('DETAIL B', dxfattribs={'char_height': 2.5, 'insert': (-5, -9)})
        copy = self.model.add_blockref('端视', (400, 0), dxfattribs={'xscale': 2, 'yscale': 2})
        self.detail.add_circle((0, 0), 10)
        hit, = [row for row in self.matches() if 'detail' in row]
        self.assertEqual(hit['detail']['label'], 'B')
        self.assertEqual(hit['detail']['sourceTextHandle'], source.dxf.handle)
        self.assertEqual(hit['detail']['detailTextHandle'], target.dxf.handle)
        self.assertEqual(hit['enlargements'], [{'insertPath': [copy.dxf.handle], 'scale': 2}])
        self.ref.dxf.invisible = 1
        self.assert_no_detail()

    def test_leader_must_touch_only_one_circle_and_end_at_label(self):
        self.leader.set_vertices([(35, 0), (55, 10)])
        self.assert_no_detail()
        self.leader.set_vertices([(55, 10), (39, 0)])
        self.assert_no_detail()
        self.leader.set_vertices([(39, 0), (50, 10)])
        self.assert_no_detail()
        self.leader.set_vertices([(39, 0), (55, 10)])
        self.face.add_circle((38, 0), 1)
        self.assert_no_detail()

    def test_no_projected_hole_no_detail(self):
        self.face.add_circle((35, 10), 4)
        self.assertEqual(len(self.matches()), 2)
        self.assert_no_detail()

    def test_exact_labels_and_unscaled_diameter_required(self):
        for label in ('A', 'DETAIL B', 'DETAIL A1', 'NOTE DETAIL A', '详图 A 比例 3:1'):
            with self.subTest(label=label):
                self.caption.dxf.text = label
                self.assert_no_detail()
        self.caption.dxf.text = 'DETAIL A'
        self.target.dxf.radius = 12
        self.assert_no_detail()
        self.target.dxf.radius = 4
        self.detail.add_circle((15, 0), 4)
        self.assert_no_detail()

    def test_duplicate_titles_leaders_and_detail_instances(self):
        for block, pos in [(self.face, (55, 10)), (self.detail, (-5, -9))]:
            duplicate = block.add_text('详图 A', height=2.5).set_placement(pos)
            self.assert_no_detail()
            block.delete_entity(duplicate)
        leader = self.face.add_leader([(31, 0), (55, 10)])
        self.assert_no_detail()
        self.face.delete_entity(leader)
        self.model.add_blockref('局部', (300, 0), dxfattribs={'xscale': 3, 'yscale': 3})
        self.assert_no_detail()

    def test_hidden_entities_layers_and_clipped_detail(self):
        for entity in (self.leader, self.title, self.caption, self.target, self.ref):
            with self.subTest(handle=entity.dxf.handle):
                entity.dxf.invisible = 1
                self.assert_no_detail()
                entity.dxf.invisible = 0
        layer = self.doc.layers.new('hidden')
        self.caption.dxf.layer = layer.dxf.name
        layer.off()
        self.assert_no_detail()
        layer.on()
        XClip(self.ref).set_block_clipping_path([(-1, -1), (1, 1)])
        self.assert_no_detail()

    def test_nested_instance_path_and_parent_clip(self):
        self.model.delete_entity(self.ref)
        parent = self.doc.blocks.new('container')
        child = parent.add_blockref('局部', (0, 0), dxfattribs={'xscale': 3, 'yscale': 3})
        ref = self.model.add_blockref('container', (200, 0))
        hit, = [row for row in self.matches() if 'detail' in row]
        self.assertEqual(hit['detail']['insertPath'], [ref.dxf.handle, child.dxf.handle])
        XClip(ref).set_block_clipping_path([(-1, -1), (1, 1)])
        self.assert_no_detail()

    def test_model_callout_keeps_local_preview_after_translation(self):
        original, = [row for row in self.matches() if 'detail' in row]
        expected = comparison(self.doc, original)
        self.face.delete_entity(self.title)
        self.face.delete_entity(self.leader)
        self.source.dxf.insert = (0, 40)
        leader = self.model.add_leader([(39, 40), (50, 50), (55, 50)])
        note = self.model.add_text('DETAIL A', height=2.5).set_placement((55, 50))
        hit, = [row for row in self.matches() if 'detail' in row]
        self.assertEqual(hit['detail']['leaderHandle'], leader.dxf.handle)
        self.assertEqual(hit['detail']['sourceTextHandle'], note.dxf.handle)
        self.assertEqual(comparison(self.doc, hit), expected)
        self.model.add_text('详图 A', height=2.5).set_placement((-55, 70))
        self.assert_no_detail()

    def test_overlapping_local_and_model_detail_labels_need_review(self):
        self.model.add_leader([(31, 0), (20, 20)])
        self.model.add_text('DETAIL A', height=2.5).set_placement((20, 20))
        self.assert_no_detail()

    def test_requires_uniform_enlargement(self):
        for x, y in [(1, 1), (0.5, 0.5), (3, 2), (-3, 3)]:
            with self.subTest(scale=(x, y)):
                self.ref.dxf.xscale, self.ref.dxf.yscale = x, y
                self.assert_no_detail()


if __name__ == '__main__':
    unittest.main()
