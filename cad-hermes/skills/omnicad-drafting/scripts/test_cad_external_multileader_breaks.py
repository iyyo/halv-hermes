"""多重引线缺口须同步保留于 SVG、避让线段及跨块投影中。"""

from io import StringIO
import unittest
from unittest.mock import patch

import ezdxf
from ezdxf.math import Vec2, Vec3

from cad_dwg_precision import precision_review
from cad_external_annotations import annotations
from cad_external_frame_view import FrameAssignmentError
from cad_external_multileader import branches
from cad_external_multileader_render import multi_entities
from cad_external_sheet import render
from test_cad_external_multileader_render import add_multi, pixel
import test_cad_external_multileader_render as local
import test_cad_multileader_sources as sources


def broken(space):
    entity = add_multi(space)
    group = entity.context.leaders[0]
    line = group.lines[0]
    a, b, c = line.vertices
    end = group.last_leader_point
    line.breaks = [0, a.lerp(b, .5), a.lerp(b, .7),
                   1, b.lerp(c, .8), b.lerp(c, .7), b.lerp(c, .15), b.lerp(c, .4),
                   2, c.lerp(end, .3), c.lerp(end, .6)]
    group.breaks = [end + (2, 0, 0), end + (5, 0, 0)]
    return entity


class MultiBreakTests(unittest.TestCase):
    def setUp(self):
        self.case = local.MultiRenderTests()
        self.case.setUp()

    def test_round_trip_preserves_gaps_and_shared_dogleg_on_both_branches(self):
        case = self.case
        entity = broken(case.face)
        stream = StringIO()
        case.doc.write(stream)
        stream.seek(0)
        case.doc = ezdxf.read(stream)
        saved = case.doc.entitydb[entity.dxf.handle]
        group = saved.context.leaders[0]
        line = group.lines[0]
        before = branches(saved), list(group.breaks), list(line.breaks), len(case.doc.entitydb)
        root, segments, _ = case.paint(annotations(case.doc, case.view()))
        self.assertEqual(before, (branches(saved), group.breaks, line.breaks, len(case.doc.entitydb)))
        self.assertEqual(len(root.findall('g/polygon')), 2)
        self.assertEqual(len(root.findall('g/text')), 2)
        self.assertEqual(len(segments), 14)
        svg = [tuple((float(node.get('x' + i)), float(node.get('y' + i))) for i in '12')
               for node in root.findall('g/line')]
        self.assertEqual(svg, segments)
        a, b, c = line.vertices
        end = group.last_leader_point
        self.assertTrue(Vec2(segments[0][0]).isclose(pixel(a.lerp(b, 4 / a.distance(b)))))
        for index, start, stop in [(0, a.lerp(b, .5), a.lerp(b, .7)),
                                   (2, b.lerp(c, .15), b.lerp(c, .4)),
                                   (3, b.lerp(c, .7), b.lerp(c, .8)),
                                   (5, c.lerp(end, .3), c.lerp(end, .6)),
                                   (7, *group.breaks), (12, *group.breaks)]:
            self.assertTrue(Vec2(segments[index][1]).isclose(pixel(start)))
            self.assertTrue(Vec2(segments[index + 1][0]).isclose(pixel(stop)))

    def test_scaled_rotated_elevated_parent_keeps_gaps_in_local_units(self):
        case = self.case
        entity = broken(case.parent)
        case.inner.dxf.insert = (53, 26, 7)
        case.inner.dxf.rotation = 32
        case.inner.dxf.xscale = case.inner.dxf.yscale = 2
        entity.transform(case.inner.matrix44())
        view = case.view()
        row = {'insertPath': [case.root.dxf.handle], 'leaderHandle': entity.dxf.handle,
               'viewPath': list(view.path), 'branchCircles': [c.dxf.handle for c in case.circles]}
        _, segments, _ = case.paint(annotations(case.doc, view, callouts=[row]))
        self.assertTrue(Vec2(segments[0][1]).isclose(pixel((9.5, 1.5))))
        self.assertTrue(Vec2(segments[7][1]).isclose(pixel((32, 3.75))))
        self.assertTrue(Vec2(segments[8][0]).isclose(pixel((35, 3.75))))

    def test_reject_bad_indices_unpaired_overlapping_off_segment_and_arrow_gaps(self):
        entity = add_multi(self.case.face)
        line = entity.context.leaders[0].lines[0]
        a, b, _ = line.vertices
        p, q, r = (a.lerp(b, t) for t in (.5, .6, .7))
        for cuts in ([p, q], [-1, p, q], [3, p, q], [1, p, q], [0], [0, 1, p, q],
                     [0, p], [0, p, 1, p, q], [0, p, p], [0, p, r, q, r],
                     [0, a.lerp(b, .1), p], [0, p, a.lerp(b, 1.2)], [0, p, q + (0, 1, 0)],
                     [0, p, q + (0, 0, 1)], [0, p, Vec3(float('nan'), 0, 0)], [0, p, q] * 257):
            with self.subTest(cuts=cuts), patch.object(line, 'breaks', cuts):
                with self.assertRaisesRegex(ValueError, '断点'):
                    multi_entities(entity, 256, 0)

    def test_unsupported_spline_missing_baseline_and_background(self):
        spline = add_multi(self.case.face, spline=True)
        line = spline.context.leaders[0].lines[0]
        a, b, _ = line.vertices
        line.breaks = [0, a.lerp(b, .6), a.lerp(b, .7)]
        with self.assertRaisesRegex(ValueError, '直线段'):
            multi_entities(spline, 256, 0)
        entity = broken(self.case.face)
        group = entity.context.leaders[0]
        for key, value in [('has_dogleg_vector', 0), ('dogleg_length', 0), ('has_last_leader_line', 0),
                           ('attachment_direction', 1), ('breaks', group.breaks[:1])]:
            with patch.object(group, key, value), self.assertRaisesRegex(ValueError, '断点'):
                multi_entities(entity, 256, 0)
        entity.dxf.has_dogleg = 0
        with self.assertRaisesRegex(ValueError, '断点'):
            multi_entities(entity, 256, 0)
        entity.dxf.has_dogleg = 1
        entity.dxf.has_text_frame = 1
        self.assertTrue(multi_entities(entity, 256, 0))
        entity.context.mtext.has_bg_fill = 1
        with self.assertRaisesRegex(ValueError, '背景填充'):
            multi_entities(entity, 256, 0)

    def test_invalid_break_blocks_paper_and_matched_model_exports(self):
        case = self.case
        case.paper.add_viewport((100, 100), (200, 200), (0, 0), 100)
        broken(case.paper).context.leaders[0].breaks.pop()
        with self.assertRaises(FrameAssignmentError):
            case.page_marks()
        sheet = sources.MultiSourceTests()
        sheet.setUp()
        note = sources.add_note(sheet.case.model)
        note.context.leaders[0].lines[0].breaks = [0]
        row, = precision_review(sheet.doc, sheet=True)['callouts']
        self.assertEqual(row['leaderHandle'], note.dxf.handle)
        for fmt in ('svg', 'xlsx'):
            with self.assertRaisesRegex(ValueError, 'MULTILEADER'):
                render(sheet.doc, sources.sample.DIGEST, dict(sheet.data, format=fmt))
