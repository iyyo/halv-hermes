"""模型、祖先块引线和独立文字在指定实例内只绘制和避让一次。"""

import unittest
from xml.etree import ElementTree as ET

import ezdxf
from ezdxf.xclip import XClip

from cad_external_annotations import annotations
from cad_external_views import _view
from test_cad_external_cross_annotations import pixel


class CalloutAnnotationTests(unittest.TestCase):
    def setUp(self):
        self.doc = ezdxf.new(setup=True)
        self.model = self.doc.modelspace()
        self.parent = self.doc.blocks.new('总图', base_point=(7, 9))
        self.face = self.doc.blocks.new('端视', base_point=(3, 4))
        self.outer = self.model.add_blockref('总图', (1007, -491), dxfattribs={'color': 3})
        self.inner = self.parent.add_blockref('端视', (103, 204), dxfattribs={'color': 1})
        self.circle = self.face.add_circle((0, 0), 10)
        self.view = self.instance(self.outer)
        self.leader = self.model.add_leader([(1110, -300), (1115, -290), (1120, -290)])
        self.text = self.model.add_mtext('孔%%c20', dxfattribs={'char_height': 2}).set_location((1120, -290))
        self.row = self.link(self.leader, self.text)

    def instance(self, ref):
        return _view(self.doc, {
            'name': self.face.name, 'path': [ref.dxf.handle, self.inner.dxf.handle],
            'localToModel': list(self.inner.matrix44() @ ref.matrix44()),
        })

    def link(self, leader, text=None):
        row = {'insertPath': [] if leader.get_layout() is self.model else [self.outer.dxf.handle],
               'leaderHandle': leader.dxf.handle,
               'sourceCircle': {'insertPath': list(self.view.path), 'handle': self.circle.dxf.handle}}
        if text is not None:
            row['textHandle'] = text.dxf.handle
        return row

    def standalone(self, text, path=()):
        return {'insertPath': list(path), 'viewPath': list(self.view.path), 'textHandle': text.dxf.handle}

    def paint(self, rows):
        marks = annotations(self.doc, self.view, (), rows)
        svg = ET.Element('svg')
        segments, boxes = marks.paint(svg, pixel, 3)
        self.assertEqual(marks.paint(None, pixel, 3), (segments, boxes))
        self.assertTrue(all(abs(v) < 40 for point in marks.points for v in point))
        return svg, segments, boxes

    def test_model_leader_text_and_duplicate_independent_reference(self):
        before = (list(self.leader.vertices), self.text.dxfattribs(), len(self.doc.entitydb))
        for rows in ([self.row, self.row, self.standalone(self.text)], [self.standalone(self.text), self.row]):
            svg, segments, boxes = self.paint(rows)
            self.assertEqual(segments, [(pixel((10, 0)), pixel((15, 10))), (pixel((15, 10)), pixel((20, 10)))])
            self.assertEqual(len(boxes), 2)
            self.assertEqual([t.text for t in svg.iter('text')], ['孔Ø20'])
            self.assertEqual(svg.find('g[@data-annotation="MTEXT"]').get('data-handle'), self.text.dxf.handle)
            self.assertEqual(svg.find('g[@data-annotation="LEADER"]').get('data-handle'), self.leader.dxf.handle)
            self.assertIsNotNone(svg.find('g/polygon[@data-kind="SOLID"]'))
        self.assertEqual(before, (list(self.leader.vertices), self.text.dxfattribs(), len(self.doc.entitydb)))

    def test_spline_projects_the_same_curve_in_preview_and_collision_geometry(self):
        from cad_dwg_precision import precision_review
        from cad_view_preview import _leader_vertices

        self.leader.dxf.path_type = 1
        rows = precision_review(self.doc)['callouts']
        self.assertEqual(rows, [self.row])
        svg, segments, _ = self.paint(rows)
        path = svg.find('g/polyline[@data-kind="SPLINE"]')
        points = [tuple(map(float, pair.split(','))) for pair in path.get('points').split()]
        self.assertEqual(segments, list(zip(points, points[1:])))
        curve = _leader_vertices(self.doc, self.view.path, self.leader.dxf.handle)
        self.assertEqual(points, [pixel(p) for p in curve])
        self.assertGreater(len(points), len(self.leader.vertices))
        self.leader.set_vertices([(1110, -300), (1115, -290), (1115, -290)])
        self.assertEqual(precision_review(self.doc)['callouts'], [])
        with self.assertRaisesRegex(ValueError, '落点'):
            self.paint(rows)

    def test_ancestor_shared_text_and_leader_without_text(self):
        label = self.parent.add_text('去毛刺', height=2, rotation=90, dxfattribs={'color': 0})
        label.set_placement((120, 220))
        leaders = [self.parent.add_leader([start, (120, 220)]) for start in ((100, 210), (110, 200))]
        rows = [self.link(leader, label) for leader in leaders]
        rows.append(self.link(self.leader))
        svg, segments, boxes = self.paint(rows)
        self.assertEqual(len(segments), 4)
        self.assertEqual(len(boxes), 4)
        self.assertEqual(len(list(svg.iter('text'))), 1)
        text = svg.find('g/text')
        self.assertEqual(text.get('fill'), '#00ff00')
        self.assertTrue(text.get('transform').startswith('rotate(-90'))

    def test_standalone_text_and_mtext_by_handle_and_instance(self):
        a = self.parent.add_text('A', height=1).set_placement((99, 201))
        b = self.model.add_mtext('A', dxfattribs={'char_height': 1}).set_location((1102, -299))
        rows = [self.standalone(a, self.view.path[:-1]), self.standalone(b)]
        svg, segments, boxes = self.paint(rows * 2)
        self.assertEqual([g.get('data-handle') for g in svg], [a.dxf.handle, b.dxf.handle])
        self.assertFalse(segments)
        self.assertEqual(len(boxes), 2)
        self.assertTrue(all(380 < left < right < 420 and 680 < top < bottom < 720
                            for left, top, right, bottom in boxes))
        other = self.model.add_blockref('总图', (700, 800))
        self.assertFalse(annotations(self.doc, self.instance(other), callouts=[*rows, self.row]).groups)
        self.assertFalse(annotations(self.doc, self.view, callouts=[dict(rows[0], insertPath=[other.dxf.handle])]).groups)
        with self.assertRaisesRegex(ValueError, '来源异常'):
            self.paint([dict(rows[0], insertPath=[])])

    def test_hidden_leader_and_hidden_text(self):
        self.doc.layers.add('隐藏').off()
        self.leader.dxf.layer = '隐藏'
        self.assertFalse(self.paint([self.row])[0].findall('g'))
        self.leader.dxf.layer = '0'
        self.text.dxf.invisible = 1
        svg, _, boxes = self.paint([self.row, self.standalone(self.text)])
        self.assertEqual([g.get('data-annotation') for g in svg], ['LEADER'])
        self.assertEqual(len(boxes), 1)

    def test_wrong_owner_binding_tip_and_ambiguous_circle(self):
        with self.assertRaisesRegex(ValueError, '来源异常'):
            self.paint([dict(self.row, insertPath=[self.outer.dxf.handle])])
        self.leader.dxf.annotation_handle = 'FFFF'
        with self.assertRaisesRegex(ValueError, '关联文字'):
            self.paint([self.row])
        self.leader.dxf.annotation_handle = self.text.dxf.handle
        for start in ((1100, -300, 0), (1110, -300, 1)):
            wrong = self.model.add_leader([start, (1120, -290)])
            with self.assertRaisesRegex(ValueError, '落点'):
                self.paint([self.link(wrong)])
        self.face.add_circle((5, 0), 5)
        with self.assertRaisesRegex(ValueError, '落点'):
            self.paint([self.row])

    def test_translation_z_rotation_and_clipping(self):
        self.outer.dxf.insert = (1007, -491, 7)
        self.leader.translate(0, 0, 7)
        self.text.translate(0, 0, 7)
        before = list(self.leader.vertices), self.text.dxf.insert
        svg, segments, _ = self.paint([self.row])
        self.assertEqual(segments[0][0], pixel((10, 0)))
        self.assertEqual(svg.find('g/text').text, '孔Ø20')
        self.assertEqual(before, (list(self.leader.vertices), self.text.dxf.insert))
        self.inner.dxf.rotation = 90
        self.outer.dxf.rotation = -90
        with self.assertRaisesRegex(ValueError, '纯平移'):
            self.paint([self.standalone(self.text)])
        self.inner.dxf.rotation = self.outer.dxf.rotation = 0
        XClip(self.inner).set_block_clipping_path([(0, 0), (20, 20)])
        with self.assertRaisesRegex(ValueError, '纯平移'):
            self.paint([self.row])
