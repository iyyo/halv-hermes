"""非正交成套视图的跨块标注、文字预留与正交纸面投影。"""

import unittest
from xml.etree import ElementTree as ET

from ezdxf.math import Vec2

from cad_external_annotations import Annotations, annotations
from cad_external_views import _view
from cad_external_free_text import free_text
from cad_external_paper import paper_views, placement
from cad_external_paper_marks import paper_marks
from cad_precision_callouts import scan_callouts
import test_cad_external_paper_view_transform as paper
import test_cad_external_free_text as free
import test_cad_external_scaled_annotations as scaled


class RotatedAnnotationTests(unittest.TestCase):
    def setUp(self):
        self.case = case = scaled.ScaledAnnotationTests()
        case.setUp()
        case.inner.dxf.rotation = 15.5
        case.outer.dxf.rotation = 29.5

    def test_paired_nested_turns_and_scales_cancel_in_model(self):
        case = free.FreeTextTests()
        case.setUp()
        case.outer.dxf.rotation = -37
        case.outer.dxf.xscale = case.outer.dxf.yscale = .5
        side = case.parent.query('INSERT[name=="side"]').first
        for ref in (case.inner, side):
            ref.dxf.rotation = 37
            ref.dxf.xscale = ref.dxf.yscale = 2
        side.dxf.insert = Vec2(50, 0) + Vec2(0, -200).rotate_deg(37)
        note = case.parent.add_text('AB', height=4, rotation=52).set_placement((50, 0))
        report = case.report()
        path = report['viewMatches'][0]['insertPath']
        view = _view(case.doc, next(row for row in report['inserts'] if row['path'] == path))
        self.assertEqual((view.rotation, view.scale), (0, 1))
        self.assertEqual([row['textHandle'] for row in report['viewText']], [note.dxf.handle])
        marks = annotations(case.doc, view, callouts=report['viewText'])
        label, = marks.groups[0][2]
        self.assertAlmostEqual(label.origin.magnitude, 0)
        self.assertAlmostEqual(label.angle, 15)
        self.assertAlmostEqual(label.height, 2)
        case.parent.delete_entity(side)
        with self.assertRaisesRegex(ValueError, '纯平移'):
            annotations(case.doc, view, callouts=report['viewText'])

    def test_leader_label_and_obstacles_follow_inverse_rotation(self):
        case = self.case
        view = case.view()
        matrix = case.inner.matrix44() @ case.outer.matrix44()
        tip, end = [matrix.transform(point) for point in [(9, 7), (11, 8)]]
        leader = case.model.add_leader([tip, end])
        text = case.model.add_text('AB', rotation=57, height=6).set_placement(end)
        row = {'insertPath': [], 'leaderHandle': leader.dxf.handle, 'sourceCircle': case.source,
               'textHandle': text.dxf.handle}
        marks = annotations(case.doc, view, callouts=[row])
        label, = marks.groups[1][2]
        self.assertTrue(label.origin.isclose((11, 8)))
        self.assertAlmostEqual(label.angle, 12)
        self.assertAlmostEqual(label.height, 1)
        self.assertAlmostEqual(label.width, 1.5)

        def pixel(point):
            return Vec2(matrix.transform(point))

        root = ET.Element('svg')
        segments, boxes = marks.paint(root, pixel, 6, view.rotation)
        self.assertTrue(Vec2(segments[0][0]).isclose(Vec2(tip)))
        self.assertTrue(Vec2(segments[0][1]).isclose(Vec2(end)))
        expected = [Vec2(end) + Vec2(x, y).rotate_deg(57) for x in (-.48, 9.48) for y in (-2.1, 7.2)]
        xs, ys = zip(*expected)
        for got, want in zip(boxes[-1], (min(xs), min(ys), max(xs), max(ys))):
            self.assertAlmostEqual(got, want)
        self.assertEqual((segments, boxes), marks.paint(None, pixel, 6, view.rotation))
        case.outer.dxf.rotation += .01
        with self.assertRaisesRegex(ValueError, '变换'):
            annotations(case.doc, view, callouts=[row])

    def test_model_diameter_and_ancestor_linear_edges(self):
        case = self.case
        diameter = case.model.add_diameter_dim(center=(120, -90), radius=24, angle=45, text='%%c8')
        edges = [case.face.add_line((x, 5), (x, 9)) for x in (-1, 11)]
        a, b = [Vec2(case.inner.matrix44().transform((x, 7))) for x in (-1, 11)]
        dim = case.parent.add_linear_dim(base=(13, 35), p1=a, p2=b, angle=15.5, text='12')
        dim.render()
        row = {'insertPath': case.path[:1], 'handle': dim.dimension.dxf.handle, 'sourceEdges': {
            'insertPath': case.path, 'handles': [e.dxf.handle for e in edges], 'value': 12}}
        marks = annotations(case.doc, case.view(), [case.dimension(diameter), row])
        root = ET.Element('svg')
        marks.paint(root, tuple, 1)
        self.assertEqual([node.text for node in root.iter('text')], ['Ø8', '12'])
        dim.dimension.dxf.angle += .1
        with self.assertRaisesRegex(ValueError, '来源几何'):
            annotations(case.doc, case.view(), [row])

    def test_rotated_external_description_and_internal_label(self):
        case = self.case
        matrix = case.inner.matrix44() @ case.outer.matrix44()
        inside = case.parent.add_text('AB', height=1).set_placement((13, 17))
        note = case.model.add_text('去毛刺', height=2, rotation=45).set_placement(matrix.transform((9.45, 7)))
        case.model.add_text('去毛刺', height=2, rotation=45).set_placement(matrix.transform((9.01, 7)))
        side = case.doc.blocks.new('侧视')
        side.add_line((0, 0), (0, 8))
        ref = case.parent.add_blockref(side.name, (13, -30), dxfattribs={
            'rotation': 15.5, 'xscale': 2, 'yscale': 2})
        other = [case.outer.dxf.handle, ref.dxf.handle]
        matches = [{'insertPath': case.path, 'projections': [{'insertPath': other}]}]
        inserts = [{'path': path} for path in (case.path[:1], case.path, other)]
        _, spaces = scan_callouts(case.doc, inserts, matches=matches)
        rows = free_text(case.doc, spaces, matches)
        self.assertEqual([r['textHandle'] for r in rows], [note.dxf.handle, inside.dxf.handle])
        marks = annotations(case.doc, case.view(), callouts=rows)
        self.assertAlmostEqual(marks.groups[0][2][0].angle, 0)
        self.assertAlmostEqual(marks.groups[1][2][0].angle, -15.5)

    def test_paper_window_and_title_at_arbitrary_block_angle(self):
        case = paper.PaperViewTransformTests()
        case.setUp()
        for layer, (x, y, u, v) in [('SHEET_BORDER', (10, 10, 410, 287)), ('TITLE_BLOCK', (320, 10, 410, 118))]:
            case.doc.layers.add(layer)
            case.layout.add_lwpolyline([(x, y), (u, y), (u, v), (x, v)], close=True, dxfattribs={'layer': layer})
        case.layout.add_text('STAMP', height=3).set_placement((330, 80))
        case.layout.add_text('NOTE', height=4, rotation=30).set_placement((235, 175))
        case.layout.add_leader([(100, -1000), (100, 1000)])
        view, insert = case.source(45, 2.5)
        for turn in (0, 90, 180, 270):
            case.window.dxf.view_twist_angle = turn
            page = placement(case.doc, view, insert, [], paper_views(case.doc))
            case.check_projection(view, page, 45 + turn)
        case.layout.add_text('OUT', height=2).set_placement((310, 90))
        marks = paper_marks(case.doc, view, page, Annotations([], []))
        self.assertEqual([p.text for _, _, parts in marks.groups for p in parts if hasattr(p, 'text')],
                         ['NOTE', 'OUT'])
