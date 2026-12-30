"""成套缩放视图的跨块标注按来源空间还原到端视局部坐标。"""

import unittest
from xml.etree import ElementTree as ET

import ezdxf
from ezdxf.math import Vec2
from ezdxf.xclip import XClip

from cad_external_annotation_text import Label
from cad_external_annotations import annotations
from cad_external_free_text import free_text
from cad_external_views import _view
from cad_precision_callouts import scan_callouts


class ScaledAnnotationTests(unittest.TestCase):
    def setUp(self):
        self.doc = ezdxf.new(setup=True)
        self.model = self.doc.modelspace()
        self.parent = self.doc.blocks.new('组件', base_point=(13, 17))
        self.face = self.doc.blocks.new('端视', base_point=(5, 7))
        self.circle = self.face.add_circle((5, 7), 4)
        self.inner = self.parent.add_blockref('端视', (13, 17), dxfattribs={
            'rotation': 90, 'xscale': 2, 'yscale': 2, 'zscale': 3})
        self.outer = self.model.add_blockref('组件', (120, -90), dxfattribs={
            'rotation': 90, 'xscale': 3, 'yscale': 3, 'zscale': 2})
        self.path = [self.outer.dxf.handle, self.inner.dxf.handle]
        self.source = {'insertPath': self.path, 'handle': self.circle.dxf.handle}

    def view(self):
        return _view(self.doc, {'name': self.face.name, 'path': self.path,
                                'localToModel': list(self.inner.matrix44() @ self.outer.matrix44())})

    def dimension(self, dim, parent=False, value=8):
        dim.render()
        return {'handle': dim.dimension.dxf.handle, 'insertPath': self.path[:1] if parent else [],
                'sourceCircle': {**self.source, 'value': value}}

    def test_model_and_ancestor_dimensions_keep_display_values_and_scale_graphics(self):
        diameter = self.model.add_diameter_dim(center=(120, -90), radius=24, angle=0, text='%%c8.1')
        radius = self.parent.add_radius_dim(center=(13, 17), radius=8, angle=90, text='R4')
        rows = [self.dimension(diameter), self.dimension(radius, True, 4)]
        cache = diameter.dimension.get_geometry_block()
        arc = cache.add_arc((120, -90), 12, 0, 90)
        cache.add_lwpolyline([(120, -90), (126, -90)], dxfattribs={'const_width': 3})
        before = [(e.dxf.handle, e.dxfattribs()) for e in cache]
        marks = annotations(self.doc, self.view(), rows)
        self.assertEqual([handle for _, handle, _ in marks.groups], [row['handle'] for row in rows])
        parts = marks.groups[0][2]
        curve, = [p for p in parts if p.kind == 'ARC']
        self.assertAlmostEqual(curve.radius, 2)
        self.assertTrue(Vec2(curve.center).isclose((5, 7)))
        self.assertTrue(Vec2(curve.points[0]).isclose((3, 7)))
        line, = [p for p in parts if p.kind == 'LWPOLYLINE' and len(p.points) == 2]
        self.assertAlmostEqual(line.width, .5)
        self.assertTrue(Vec2(line.points[-1]).isclose((4, 7)))
        root = ET.Element('svg')
        obstacles = marks.paint(root, tuple, 1)
        self.assertEqual(obstacles, marks.paint(None, tuple, 1))
        self.assertEqual([node.text for node in root.iter('text')], ['Ø8.1', 'R4'])
        self.assertEqual(before, [(e.dxf.handle, e.dxfattribs()) for e in cache])
        self.assertEqual(arc.dxf.radius, 12)
        wrong = {**rows[0], 'sourceCircle': {**self.source, 'value': 48}}
        with self.assertRaisesRegex(ValueError, '来源几何'):
            annotations(self.doc, self.view(), [wrong])
        diameter.dimension.dxf.defpoint4 += (1, 0, 0)
        with self.assertRaisesRegex(ValueError, '来源几何'):
            annotations(self.doc, self.view(), rows)

    def test_linear_circle_and_finite_ancestor_edges(self):
        edges = [self.face.add_line((x, 5), (x, 9)) for x in (-1, 11)]
        model = self.model.add_linear_dim(base=(120, -50), p1=(96, -90), p2=(144, -90), text='8')
        side = self.parent.add_linear_dim(base=(30, 17), p1=(13, 5), p2=(13, 29), angle=90, text='12')
        rows = [self.dimension(model), self.dimension(side, True)]
        del rows[1]['sourceCircle']
        rows[1]['sourceEdges'] = {'insertPath': self.path, 'handles': [e.dxf.handle for e in edges], 'value': 12}
        self.assertEqual(len(annotations(self.doc, self.view(), rows).groups), 2)
        wrong = {**rows[1], 'sourceEdges': {**rows[1]['sourceEdges'], 'value': 24}}
        with self.assertRaisesRegex(ValueError, '来源几何'):
            annotations(self.doc, self.view(), [wrong])
        side.dimension.dxf.defpoint2 = (18, 5)
        with self.assertRaisesRegex(ValueError, '来源几何'):
            annotations(self.doc, self.view(), rows)

    def test_leader_text_nonzero_elevation_and_distinct_z_scale(self):
        self.outer.dxf.insert = (120, -90, 7)
        self.inner.dxf.insert = (13, 17, 4)
        leader = self.model.add_leader([(96, -90, 15), (84, -102, 15)])
        text = self.model.add_text('AB', height=6, rotation=30).set_placement((84, -102, 15))
        row = {'insertPath': [], 'leaderHandle': leader.dxf.handle,
               'sourceCircle': self.source, 'textHandle': text.dxf.handle}
        marks = annotations(self.doc, self.view(), callouts=[row])
        segments, boxes = marks.paint(None, tuple, 1)
        self.assertTrue(Vec2(segments[0][0]).isclose((9, 7)))
        self.assertTrue(Vec2(segments[0][1]).isclose((11, 9)))
        self.assertTrue(boxes)
        label, = marks.groups[1][2]
        self.assertIsInstance(label, Label)
        self.assertTrue(label.origin.isclose((11, 9)))
        self.assertAlmostEqual(label.angle % 360, 210)
        self.assertAlmostEqual(label.height, 1)
        self.assertAlmostEqual(label.width, 1.5)
        self.assertEqual(text.dxf.insert.z, 15)
        self.assertEqual(leader.vertices[0].z, 15)
        leader.translate(0, 0, 1)
        with self.assertRaisesRegex(ValueError, '落点'):
            annotations(self.doc, self.view(), callouts=[row])

    def test_reduced_view_scales_cached_dimension_from_its_own_plane(self):
        self.outer.dxf.xscale = self.outer.dxf.yscale = .25
        self.outer.dxf.insert = (120, -90, 7)
        dim = self.model.add_radius_dim(center=(120, -90), radius=2, angle=0, text='R4')
        row = self.dimension(dim, value=4)
        dxf = dim.dimension.dxf
        dxf.defpoint = dxf.defpoint.replace(z=7)
        dxf.defpoint4 = dxf.defpoint4.replace(z=7)
        cache = dim.dimension.get_geometry_block()
        cache.add_circle((120, -90), 1)
        zero = annotations(self.doc, self.view(), [row])
        ring, = [part for part in zero.groups[0][2] if part.kind == 'CIRCLE']
        self.assertAlmostEqual(ring.radius, 2)
        for child in cache:
            child.translate(0, 0, 7)
        elevated = annotations(self.doc, self.view(), [row])
        self.assertEqual(elevated.points, zero.points)

    def standalone(self):
        inserts = [{'path': self.path[:1]}, {'path': self.path}]
        _, spaces = scan_callouts(self.doc, inserts, scaled={tuple(self.path)})
        return free_text(self.doc, spaces, [{'insertPath': self.path}])

    def test_free_text_compares_transformed_boxes_to_model_radius(self):
        model = self.model.add_text('AB', height=2).set_placement((135, -90))
        note = self.parent.add_mtext('孔', dxfattribs={'char_height': 1}).set_location((18, 17))
        self.model.add_text('CUT', height=2).set_placement((142, -90))
        self.parent.add_text('CUT', height=1).set_placement((20, 17))
        rows = self.standalone()
        self.assertEqual([r['textHandle'] for r in rows], [model.dxf.handle, note.dxf.handle])
        marks = annotations(self.doc, self.view(), callouts=rows)
        first, second = [parts[0] for _, _, parts in marks.groups]
        self.assertAlmostEqual(first.height, 1 / 3)
        self.assertAlmostEqual(second.height, .5)
        self.assertTrue(first.origin.isclose((2.5, 7)))
        self.assertTrue(second.origin.isclose((4.5, 4.5)))
        self.outer.dxf.xscale = self.outer.dxf.yscale = .25
        self.model.add_text('FAR', height=.1).set_placement((123, -90))
        self.assertEqual([r['textHandle'] for r in self.standalone()], [note.dxf.handle])

    def test_zero_total_turn_and_changed_or_clipped_instance(self):
        self.outer.dxf.rotation = 270
        label = self.parent.add_text('A', height=2).set_placement((13, 17))
        row = {'insertPath': self.path[:1], 'viewPath': self.path, 'textHandle': label.dxf.handle}
        view = self.view()
        marks = annotations(self.doc, view, callouts=[row])
        self.assertAlmostEqual(marks.groups[0][2][0].height, 1)
        self.inner.dxf.xscale = self.inner.dxf.yscale = 4
        with self.assertRaisesRegex(ValueError, '变换'):
            annotations(self.doc, view, callouts=[row])
        self.inner.dxf.xscale = self.inner.dxf.yscale = 2
        XClip(self.outer).set_block_clipping_path([(0, 0), (5, 10)])
        with self.assertRaisesRegex(ValueError, '跨块标注'):
            annotations(self.doc, view, callouts=[row])
