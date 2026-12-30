"""图纸空间视口的方向、实例归属及 LibreDWG 往返回归。"""

from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

import ezdxf
from ezdxf.lldxf import const

from cad_external_clip import Clip, MAX_VERTICES
from cad_external_viewport import Viewport, viewports
from deliver_drawing import read_dwg, run
from test_cad_section import tool


REFERENCES = Path(__file__).resolve().parents[4] / '.codex' / 'valve-references-20261227'


def add(layout, angle=0, status=2, **overrides):
    attrs = {'layer': '0', 'view_target_point': (101, 202, 7), 'view_twist_angle': angle}
    attrs.update(overrides)
    return layout.add_viewport((150, 85), (120, 60), (20, 40), 30, status=status, dxfattribs=attrs)


def round_trip(doc):
    with TemporaryDirectory() as temp:
        source = Path(temp) / 'source.dxf'
        dwg = Path(temp) / 'source.dwg'
        doc.saveas(source)
        run(tool('dxf2dwg'), '--as', 'r2000', '-o', str(dwg), str(source))
        return read_dwg(tool('dwgread'), dwg, Path(temp) / 'readback.dxf')


class ViewportTests(unittest.TestCase):
    def setUp(self):
        self.doc = ezdxf.new('R2000')
        self.layout = self.doc.layout()
        self.layout.page_setup(size=(420, 297))

    def check_transform(self, raw, viewport):
        self.assertEqual(viewport.handle, raw.dxf.handle)
        self.assertAlmostEqual(viewport.scale, raw.get_scale())
        for a, b in zip(viewport.model, raw.get_modelspace_limits()):
            self.assertAlmostEqual(a, b)
        forward = raw.get_transformation_matrix()
        for point in [(90, 55), (210, 115), (150, 85), (-21, 101)]:
            paper = forward.transform(viewport.to_model(point))
            self.assertAlmostEqual(paper.x, point[0])
            self.assertAlmostEqual(paper.y, point[1])

    def test_offset_center_target_quarter_turns_and_extrapolation(self):
        angles = [0, 90, 180, -90, 450]
        raw = [add(self.layout, angle) for angle in angles]
        results = viewports(self.doc, self.layout)
        self.assertEqual([v.rotation for v in results], [0, 90, 180, 270, 90])
        for entity, viewport in zip(raw, results):
            self.check_transform(entity, viewport)
        self.assertEqual(results[1], Viewport(raw[1].dxf.handle, (90, 55, 210, 115), (126, 152, 156, 212), 2, 90))
        self.assertEqual(results[1].to_model((90, 55)), (126, 212))
        self.assertEqual(results[3].to_model((90, 55)), (76, 192))

    def test_overview_invisible_and_other_layout_skipped_before_validation(self):
        self.layout.main_viewport().dxf.flags = const.VSF_PERSPECTIVE_MODE
        add(self.layout, 15, status=0)
        add(self.layout, 15, status=-1)
        add(self.layout, 15, invisible=1)
        add(self.layout, 15, flags=const.VSF_TURN_VIEWPORT_OFF)
        add(self.doc.layouts.new('其他布局'), 15)
        self.assertEqual(viewports(self.doc, self.layout), [])

    def test_hidden_borders_keep_active_views_and_validation(self):
        self.doc.layers.add('关闭').off()
        self.doc.layers.add('冻结').freeze()
        self.doc.layers.add('边界不打印', dxfattribs={'plot': 0})
        raw = [add(self.layout, layer=name, flags=const.VSF_LOCK_ZOOM)
               for name in ('关闭', '冻结', '边界不打印')]
        add(self.layout, 15, layer='关闭', invisible=1)
        results = viewports(self.doc, self.layout)
        self.assertEqual(len(results), 3)
        for entity, result in zip(raw, results):
            self.check_transform(entity, result)
        add(self.layout, 15, layer='关闭')
        with self.assertRaisesRegex(ValueError, '扭转角'):
            viewports(self.doc, self.layout)

    def test_invalid_active_viewport_never_returns_partial_list(self):
        add(self.layout)
        for attrs in [
            {'flags': const.VSF_PERSPECTIVE_MODE},
            {'flags': const.VSF_NON_RECTANGULAR_CLIPPING},
            {'clipping_boundary_handle': 'A0'},
            {'flags': const.VSF_FRONT_CLIPPING}, {'flags': const.VSF_BACK_CLIPPING},
            {'view_direction_vector': (1, 0, 1)}, {'view_direction_vector': (0, 0, -1)},
            {'view_twist_angle': 45}, {'view_twist_angle': float('nan')},
            {'view_height': 0}, {'width': -1}, {'height': float('inf')},
            {'view_center_point': (float('nan'), 1)},
        ]:
            with self.subTest(attrs=attrs):
                entity = add(self.layout, **attrs)
                with self.assertRaises(ValueError):
                    viewports(self.doc, self.layout)
                self.layout.delete_entity(entity)

    @unittest.skipUnless(tool('dxf2dwg') and tool('dwgread'), '需要 LibreDWG')
    def test_libredwg_two_paper_layouts_keep_handles_and_transforms(self):
        second = self.doc.layouts.new('图纸二')
        second.page_setup(size=(420, 297))
        for layout, angles in [(self.layout, [0, 90]), (second, [180, -90])]:
            for angle in angles:
                add(layout, angle, flags=const.VSF_LOCK_ZOOM)
            add(layout, 45, flags=const.VSF_TURN_VIEWPORT_OFF)
        restored = round_trip(self.doc)
        papers = {p.block_record_handle: p for p in restored.layouts if p.is_any_paperspace}
        self.assertEqual(len(papers), 2)
        for layout in [self.layout, second]:
            actual = viewports(restored, papers[layout.block_record_handle])
            self.assertEqual(actual, viewports(self.doc, layout))
            for viewport in actual:
                self.check_transform(restored.entitydb[viewport.handle], viewport)

    def clipped(self, boundary, **kwargs):
        return add(self.layout, flags=const.VSF_NON_RECTANGULAR_CLIPPING,
                   clipping_boundary_handle=boundary.dxf.handle, **kwargs)

    @unittest.skipUnless(tool('dxf2dwg') and tool('dwgread'), '需要 LibreDWG')
    def test_libredwg_clipping_keeps_boundary_handles_and_model_coordinates(self):
        points = [(90, 55), (210, 55), (150, 115)]
        boundaries = [self.layout.add_lwpolyline(points, close=True),
                      self.layout.add_polyline2d(points, close=True),
                      self.layout.add_circle((150, 85), 30)]
        raw = [self.clipped(boundary, angle=90) for boundary in boundaries]
        restored = round_trip(self.doc)
        actual = viewports(restored, restored.layout())
        self.assertEqual(actual, viewports(self.doc, self.layout))
        for entity, boundary in zip(raw, boundaries):
            dxf = restored.entitydb[entity.dxf.handle].dxf
            self.assertTrue(dxf.flags & const.VSF_NON_RECTANGULAR_CLIPPING)
            self.assertEqual(dxf.clipping_boundary_handle, boundary.dxf.handle)
        triangle = Clip(points=((126, 212), (126, 152), (156, 182)))
        self.assertEqual([v.clip for v in actual], [triangle, triangle, Clip(center=(141, 182), radius=15)])

    def test_concave_viewport_checks_entire_leader_and_clearance(self):
        points = [(90, 55), (210, 55), (150, 85), (210, 115), (90, 115)]
        self.clipped(self.layout.add_lwpolyline(points, close=True), angle=90)
        window, = viewports(self.doc, self.layout)
        clip, model = window.clip, window.to_model
        start, end = model((190, 60)), model((190, 110))
        self.assertTrue(clip.contains(start))
        self.assertTrue(clip.contains(end))
        self.assertFalse(clip.contains(model((190, 85))))
        self.assertFalse(clip.contains_segment(start, end))
        start, end = model((140, 70)), model((140, 100))
        self.assertTrue(clip.contains_segment(start, end, 5))
        self.assertFalse(clip.contains_segment(start, end, 5.01))

    @unittest.skipUnless(tool('dxf2dwg') and tool('dwgread'), '需要 LibreDWG')
    def test_libredwg_concave_clips_keep_notch_after_rotation(self):
        points = [(90, 55), (210, 55), (210, 115), (160, 115),
                  (160, 85), (140, 85), (140, 115), (90, 115)]
        self.clipped(self.layout.add_lwpolyline(points, close=True), angle=90)
        self.clipped(self.layout.add_polyline2d(points[::-1], close=True), angle=-90)
        restored = round_trip(self.doc)
        actual = viewports(restored, restored.layout())
        self.assertEqual(len(actual), 2)
        self.assertEqual(actual, viewports(self.doc, self.layout))
        for window in actual:
            clip, model = window.clip, window.to_model
            self.assertFalse(clip.overlaps(model((150, 105)), 5))
            self.assertTrue(clip.overlaps(model((150, 105)), 5.01))
            self.assertFalse(clip.contains_segment(model((100, 105)), model((200, 105))))
            self.assertTrue(clip.contains_segment(model((100, 85)), model((200, 85))))

    def test_foreign_missing_or_inconsistent_boundary_rejected_only_when_active(self):
        for space in (self.doc.modelspace(), self.doc.layouts.new('其他图纸')):
            ref = self.clipped(space.add_circle((150, 85), 20))
            with self.assertRaisesRegex(ValueError, '归属'):
                viewports(self.doc, self.layout)
            ref.dxf.status = 0
        boundary = self.layout.add_circle((150, 85), 20)
        ref = self.clipped(boundary)
        ref.dxf.flags = 0
        with self.assertRaisesRegex(ValueError, '标志'):
            viewports(self.doc, self.layout)
        ref.dxf.flags = const.VSF_NON_RECTANGULAR_CLIPPING
        self.layout.delete_entity(boundary)
        with self.assertRaisesRegex(ValueError, '缺失'):
            viewports(self.doc, self.layout)
        ref.dxf.invisible = 1
        self.assertEqual(viewports(self.doc, self.layout), [])

    def test_unsupported_boundaries_do_not_fall_back_to_rectangle(self):
        paper = self.layout
        corners = [(90, 55), (210, 55), (210, 115), (90, 115)]
        curved = paper.add_polyline2d(corners, close=True)
        curved.vertices[-1].dxf.bulge = .2
        for boundary in [
            paper.add_lwpolyline(corners), curved,
            paper.add_lwpolyline([(90, 55, .1), (210, 55, 0), (150, 115, 0)], 'xyb', close=True),
            paper.add_lwpolyline(corners, close=True, dxfattribs={'const_width': 1}),
            paper.add_lwpolyline(corners[:2] + [(150, 55)] + corners[2:], close=True),
            paper.add_lwpolyline([(90, 55), (120, 55), (150, 55)], close=True),
            paper.add_lwpolyline(corners[:2] + corners[2:][::-1], close=True),
            paper.add_polyline3d(corners, close=True),
            paper.add_circle((150, 85), 0), paper.add_circle((150, 85), 31),
            paper.add_circle((150, 85, 1), 10), paper.add_circle((150, 85), float('nan')),
            paper.add_arc((150, 85), 20, 0, 180), paper.add_ellipse((150, 85), (15, 0), .5, end_param=3.14),
        ]:
            with self.subTest(boundary=boundary):
                ref = self.clipped(boundary)
                with self.assertRaises(ValueError):
                    viewports(self.doc, self.layout)
                paper.delete_entity(ref)

    def test_rotated_off_center_circle_on_hidden_layer(self):
        self.doc.layers.add('边界').off()
        self.clipped(self.layout.add_circle((170, 95), 12, dxfattribs={'layer': '边界'}), angle=90)
        window, = viewports(self.doc, self.layout)
        self.assertEqual(window.clip, Clip(center=(146, 172), radius=6))

    @unittest.skipUnless(tool('dwgread') and (REFERENCES / 'UC_001_07_04.dwg').exists(), '需要 RX 样图')
    def test_rx_only_viewport_74_contains_full_end_view_despite_hidden_border(self):
        with TemporaryDirectory() as temp:
            doc = read_dwg(tool('dwgread'), REFERENCES / 'UC_001_07_04.dwg', Path(temp) / 'rx.dxf')
        windows = viewports(doc, doc.layouts.get('Dokumentacja'))
        self.assertCountEqual([v.handle for v in windows], ['71', '74', '77', '79'])
        self.assertTrue(doc.layers.get(doc.entitydb['74'].dxf.layer).is_off())
        face = doc.entitydb['7E']
        rim = max(face.block().query('CIRCLE'), key=lambda c: c.dxf.radius)
        center = face.matrix44().transform(rim.dxf.center)
        complete = []
        for viewport in windows:
            self.check_transform(doc.entitydb[viewport.handle], viewport)
            left, bottom, right, top = viewport.model
            if min(center.x - left, right - center.x, center.y - bottom, top - center.y) >= rim.dxf.radius:
                complete.append(viewport.handle)
        self.assertEqual(complete, ['74'])


class ClipTests(unittest.TestCase):
    def test_convex_padding_and_corner_contact(self):
        clip = Clip(points=((0, 0), (0, 10), (10, 10), (10, 0), (5, 0), (0, 0)))
        self.assertTrue(clip.contains((0, 0)))
        self.assertTrue(clip.contains_segment((2, 2), (8, 8), 2))
        self.assertFalse(clip.contains_segment((2, 2), (8, 8), 2.01))
        self.assertTrue(clip.contains((5, 5), 5))
        self.assertFalse(clip.contains((5, 5), 5.01))
        self.assertFalse(clip.overlaps((13, 14), 5))
        self.assertTrue(clip.overlaps((13, 14), 5.01))
        self.assertFalse(clip.overlaps((-3, 5), 3))
        self.assertTrue(clip.overlaps((-3, 5), 3.01))
        self.assertTrue(clip.overlaps((5, 5), 20))

    def test_sloping_edge_and_reflected_similarity(self):
        triangle = Clip(points=((0, 0), (6, 0), (0, 8)))
        self.assertTrue(triangle.contains((2, 2), 2))
        self.assertFalse(triangle.contains((2.1, 2), 2))
        self.assertFalse(triangle.contains((5, 6)))
        self.assertTrue(triangle.overlaps((4, 4), 1))
        mirror = triangle.mapped(lambda p: (10 - 2 * p[1], 20 - 2 * p[0]))
        self.assertTrue(mirror.contains((6, 16), 4))
        self.assertFalse(mirror.contains((6, 15.8), 4))
        self.assertEqual(mirror.mapped(lambda p: ((20 - p[1]) / 2, (10 - p[0]) / 2)), triangle)

    def test_circle_inside_outside_and_mapping(self):
        circle = Clip(center=(1, 2), radius=5)
        self.assertTrue(circle.contains_segment((-2, 2), (4, 2), 2))
        self.assertFalse(circle.contains_segment((-2, 2), (4, 2), 2.01))
        self.assertTrue(circle.contains((1, 5), 2))
        self.assertFalse(circle.contains((1, 5), 2.01))
        self.assertTrue(circle.overlaps((1, 8), 1.01))
        self.assertFalse(circle.overlaps((1, 8), 1))
        self.assertEqual(circle.mapped(lambda p: (10 + 3 * p[1], 3 * p[0])), Clip(center=(16, 3), radius=15))

    def test_star_retrace_degenerate_or_excessive_vertices(self):
        for points in [
            ((0, 5), (3, -4), (-5, 2), (5, 2), (-3, -4)),
            ((0, 0), (2, 0), (1, 0), (1, 2)),
            ((0, 0), (2, 0), (3, 0)),
            ((0, 0), (1, 1), (0, 0), (1, 0)),
            ((0, 0), (1, 0), (0, float('nan'))),
            ((0, 0),) * (MAX_VERTICES + 1),
        ]:
            with self.subTest(count=len(points)), self.assertRaises(ValueError):
                Clip(points=points)
