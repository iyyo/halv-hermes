"""多行文字框和带断点的引线在对照、避让及导出时保留同一几何。"""

from io import StringIO
import json
import unittest
from xml.etree import ElementTree as ET

import ezdxf
from ezdxf.math import Vec2

from cad_external_annotations import annotations
from cad_external_sheet import render
from cad_view_preview import _leader_paths
from test_cad_multileader_sources import add_note
import test_cad_external_multileader_render as multi
import test_cad_external_sheet as sheet


def framed_sample():
    case = sheet.SheetTests()
    case.setUp()
    entity = add_note(case.model, r'通孔\P去毛刺', tips=((35, 4), (0, 28)))
    entity.dxf.has_text_frame = 1
    line = entity.context.leaders[0].lines[0]
    start, end = line.vertices
    line.breaks = [0, start.lerp(end, 0.4), start.lerp(end, 0.65)]
    stream = StringIO()
    case.doc.write(stream)
    stream.seek(0)
    return ezdxf.read(stream), case.data


class LeaderFrameTests(unittest.TestCase):
    def test_one_frame_for_both_lines_and_shared_export_guard(self):
        doc, data = framed_sample()
        preview = json.loads(render(doc, sheet.DIGEST, dict(data, format='preview')))
        self.assertFalse(any(t.get('issue') for t in preview['targets']))
        self.assertEqual(render(doc, sheet.DIGEST, data), preview['svg'].encode())
        self.assertTrue(render(doc, sheet.DIGEST, dict(data, format='xlsx')).startswith(b'PK'))
        svg = ET.fromstring(preview['svg'])
        group, = svg.findall('.//{*}g[@data-annotation="MULTILEADER"]')
        frame, = group.findall('{*}polyline[@data-kind="TEXT_FRAME"]')
        points = [tuple(map(float, xy.split(','))) for xy in frame.get('points').split()]
        self.assertEqual(points[0], points[-1])
        self.assertEqual([node.text for node in group.findall('{*}text')], ['通孔', '去毛刺'])
        x, y = points[1]
        target = preview['targets'][2]
        data['items'][2]['position'] = dict(x=x / preview['width'],
                                           y=(y - target['top']) / (target['bottom'] - target['top']))
        locked = json.loads(render(doc, sheet.DIGEST, dict(data, format='preview')))
        self.assertEqual(locked['targets'][2]['issue'], 'annotation')
        for fmt in ('svg', 'xlsx'):
            with self.assertRaisesRegex(ValueError, '气泡位置待调整'):
                render(doc, sheet.DIGEST, dict(data, format=fmt))

    def test_paper_frame_and_rotated_annotation_bounds(self):
        case = multi.MultiRenderTests()
        case.setUp()
        case.paper.add_viewport((100, 100), (200, 200), (0, 0), 100)
        note = multi.add_multi(case.paper)
        note.dxf.has_text_frame = 1
        root, _, _ = case.paint(case.page_marks())
        self.assertEqual(len(root.findall('.//polyline[@data-kind="TEXT_FRAME"]')), 1)
        note = multi.add_multi(case.face, spline=True)
        note.dxf.has_text_frame = 1
        note.context.mtext.text_direction = note.context.mtext.text_direction.rotate_deg(34)
        result = annotations(case.doc, case.view())
        _, segments, boxes = case.paint(result)
        frame, = [p for p in result.groups[0][2] if p.kind == 'TEXT_FRAME']
        self.assertAlmostEqual((Vec2(frame.points[1]) - Vec2(frame.points[0])).angle_deg, 34)
        points = [multi.pixel(p) for p in frame.points]
        xs, ys = zip(*points)
        self.assertIn((min(xs), min(ys), max(xs), max(ys)), boxes)
        for edge in zip(points, points[1:]):
            self.assertIn(edge, segments)
        note.context.landing_gap_size = float('nan')
        with self.assertRaisesRegex(ValueError, 'MULTILEADER'):
            annotations(case.doc, case.view())

    def test_detail_preview_preserves_gap(self):
        case = sheet.SheetTests()
        case.setUp()
        note = add_note(case.face, 'DETAIL A', [(39, 0)])
        line = note.context.leaders[0].lines[0]
        start, end = line.vertices
        left, right = start.lerp(end, .5), start.lerp(end, .75)
        line.breaks = [0, left, right]
        paths = list(_leader_paths(case.doc, [case.first.dxf.handle, case.ref.dxf.handle], note.dxf.handle))
        self.assertTrue(paths[0][-1].isclose(left))
        self.assertTrue(paths[1][0].isclose(right))
