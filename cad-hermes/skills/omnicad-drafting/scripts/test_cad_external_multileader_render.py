"""直接渲染多重引线上下文，包括具有代理图形的真实 DWG。"""

import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from xml.etree import ElementTree as ET

import ezdxf
from ezdxf.math import Vec2
from ezdxf.render.mleader import ConnectionSide, LeaderType, MultiLeaderMTextBuilder
from ezdxf.tools.text import plain_mtext

from cad_external_annotations import Annotations, _parts, _style, annotations, ink
from cad_external_frame_view import FrameAssignmentError
from cad_external_multileader import MULTI_KINDS, branches
from cad_external_paper import Placement
from cad_external_paper_marks import paper_marks
from cad_external_viewport import viewports
from cad_external_views import _view
from deliver_drawing import read_dwg
from test_cad_external_viewport import REFERENCES
from test_cad_section import tool


def add_multi(space, *, spline=False, alias=False):
    if alias:
        style = space.doc.mleader_styles.get('Standard')
        entity = space.new_entity('MLEADER', dxfattribs={'style_handle': style.dxf.handle})
        builder = MultiLeaderMTextBuilder(entity)
    else:
        builder = space.add_multileader_mtext()
    builder.set_content(r'孔口<&>\P去毛刺', char_height=2.5)
    builder.set_leader_properties(leader_type=LeaderType.splines if spline else LeaderType.straight_lines)
    for y in (0, 12):
        builder.add_leader_line(ConnectionSide.left, [Vec2(4, y), Vec2(15, y + 3), Vec2(21, y)])
    builder.build(Vec2(40, 5))
    return builder.multileader


def pixel(point):
    return point[0] * 3, -point[1] * 3


class MultiRenderTests(unittest.TestCase):
    def setUp(self):
        self.doc = ezdxf.new('R2010')
        self.face = self.doc.blocks.new('端视')
        self.circles = [self.face.add_circle((0, y), 4) for y in (0, 12)]
        self.parent = self.doc.blocks.new('装配')
        self.inner = self.parent.add_blockref(self.face.name, (0, 0))
        self.root = self.doc.modelspace().add_blockref(self.parent.name, (0, 0))
        self.paper = self.doc.layout()
        self.paper.page_setup(size=(420, 297))

    def view(self):
        return _view(self.doc, {'name': self.face.name, 'path': [self.root.dxf.handle, self.inner.dxf.handle],
                                'localToModel': list(self.inner.matrix44() @ self.root.matrix44())})

    def paint(self, marks):
        root = ET.Element('svg')
        segments, boxes = marks.paint(root, pixel, 3)
        self.assertEqual((segments, boxes), marks.paint(None, pixel, 3))
        self.assertTrue(segments)
        self.assertTrue(boxes)
        return ET.fromstring(ET.tostring(root)), segments, boxes

    def test_local_context_ignores_proxy_and_keeps_source_document_intact(self):
        leader = add_multi(self.face)
        leader.proxy_graphic = b'invalid proxy'
        before = len(self.doc.entitydb), branches(leader)
        with patch.object(type(leader), 'virtual_entities', side_effect=AssertionError('读取了代理图形')):
            marks = annotations(self.doc, self.view())
        root, segments, boxes = self.paint(marks)
        self.assertEqual(before, (len(self.doc.entitydb), branches(leader)))
        group = root.find('g[@data-annotation="MULTILEADER"]')
        self.assertEqual(group.get('data-handle'), leader.dxf.handle)
        self.assertEqual([t.text for t in group.iter('text')], ['孔口<&>', '去毛刺'])
        self.assertEqual(len(group.findall('polygon')), 2)
        self.assertEqual(len(segments), 8)
        self.assertEqual(len(boxes), 4)
        leader.dxf.invisible = 1
        self.assertFalse(annotations(self.doc, self.view()).groups)

    def test_mleader_alias_splines_use_same_points_for_svg_and_collision(self):
        add_multi(self.face, spline=True, alias=True)
        root, segments, _ = self.paint(annotations(self.doc, self.view()))
        paths = root.findall('g[@data-annotation="MLEADER"]/polyline[@data-kind="SPLINE"]')
        self.assertEqual(len(paths), 2)
        expected = []
        for path in paths:
            points = [tuple(map(float, pair.split(','))) for pair in path.get('points').split()]
            self.assertGreater(len(points), 3)
            expected.extend(zip(points, points[1:]))
        self.assertEqual(segments, expected)

    def test_ancestor_scaled_rotated_elevated_and_deduplicated(self):
        self.inner.dxf.insert = (100, 50, 7)
        self.inner.dxf.rotation = 90
        self.inner.dxf.xscale = self.inner.dxf.yscale = 2
        entity = add_multi(self.parent, spline=True)
        entity.transform(self.inner.matrix44())
        view = self.view()
        row = {'insertPath': [self.root.dxf.handle], 'leaderHandle': entity.dxf.handle,
               'viewPath': list(view.path), 'branchCircles': [c.dxf.handle for c in self.circles]}
        before = branches(entity)
        result = annotations(self.doc, view, callouts=[row, row])
        self.assertEqual(len(result.groups), 1)
        root, _, _ = self.paint(result)
        self.assertEqual([t.text for t in root.iter('text')], ['孔口<&>', '去毛刺'])
        self.assertEqual(len(root.findall('g/polyline')), 2)
        for y, arrow in zip((0, 12), root.findall('g/polygon')):
            vertices = [tuple(map(float, pair.split(','))) for pair in arrow.get('points').split()]
            self.assertTrue(any(Vec2(v).isclose(pixel((4, y))) for v in vertices))
        self.assertEqual(len(root.findall('g/polygon')), 2)
        self.assertEqual(before, branches(entity))

    def page_marks(self):
        window, = viewports(self.doc, self.paper)
        page = Placement(None, '', window, self.paper.name)
        return paper_marks(self.doc, self.view(), page, Annotations([], []))

    def test_paper_nested_insert_and_viewport_cropping(self):
        self.paper.add_viewport((100, 100), (200, 200), (0, 0), 100)
        add_multi(self.paper, alias=True)
        block = self.doc.blocks.new('纸面说明')
        add_multi(block, spline=True)
        ref = self.paper.add_blockref(block.name, (100, 90), dxfattribs={'rotation': 90})
        root, _, _ = self.paint(self.page_marks())
        self.assertEqual(len(root.findall('svg/g')), 2)
        self.assertEqual(len(root.findall('svg/g/polyline')), 2)
        self.assertEqual(len(root.findall('svg/g/text')), 4)
        ref.dxf.insert = (400, 400)
        self.assertEqual(len(self.page_marks().groups), 1)

    def test_invalid_or_excessive_geometry_blocks_visible_annotations(self):
        leader = add_multi(self.face)
        for target, key, invalid in [(leader.context, 'char_height', float('nan')),
                                     (leader.context.mtext, 'default_content', ' '),
                                     (leader.context.mtext, 'column_type', 1),
                                     (leader.context.leaders[0], 'dogleg_length', float('inf')),
                                     (leader.context.leaders[0].lines[0], 'vertices', [])]:
            with self.subTest(key=key), patch.object(target, key, invalid):
                with self.assertRaisesRegex(ValueError, 'MULTILEADER'):
                    annotations(self.doc, self.view())
        with patch('cad_external_annotations.MAX_COMPONENTS', 3):
            with self.assertRaisesRegex(ValueError, 'MULTILEADER'):
                annotations(self.doc, self.view())
        self.paper.add_viewport((100, 100), (200, 200), (0, 0), 100)
        bad = add_multi(self.paper)
        bad.context.leaders[0].lines[0].vertices *= 100
        with self.assertRaises(FrameAssignmentError):
            self.page_marks()

    @unittest.skipUnless(tool('dwgread') and all((REFERENCES / name).is_file()
                         for name in ('PL05-04.dwg', 'PL10-08C.dwg')), '需要 LibreDWG 与两份 PL 原图')
    def test_real_dwg_original_context_branches_text_and_arrows(self):
        for name, count in [('PL05-04.dwg', 6), ('PL10-08C.dwg', 12)]:
            with TemporaryDirectory() as temp:
                doc = read_dwg(tool('dwgread'), REFERENCES / name, Path(temp) / 'source.dxf')
            entities = [e for e in doc.modelspace() if e.dxftype() in MULTI_KINDS]
            self.assertEqual(len(entities), count)
            doubles = set()
            before = len(doc.entitydb)
            for entity in entities:
                handle = entity.dxf.handle
                with self.subTest(file=name, handle=handle):
                    paths = branches(entity)
                    if len(paths) == 2:
                        doubles.add(handle)
                    style = _style(doc, entity, '0', ink(7))
                    parts = list(_parts(doc, entity, style))
                    marks = Annotations([(entity.dxftype(), handle, parts)], [p for part in parts for p in part.points])
                    root, segments, boxes = self.paint(marks)
                    labels = list(root.iter('text'))
                    self.assertTrue(labels)
                    self.assertEqual(len(segments), len(paths) * 2)
                    self.assertEqual(len(boxes), len(paths) + len(labels))
                    arrows = root.findall('g/polygon')
                    self.assertEqual(len(arrows), len(paths))
                    for path, arrow in zip(paths, arrows):
                        vertices = [Vec2(tuple(map(float, p.split(',')))) for p in arrow.get('points').split()]
                        self.assertTrue(any(v.isclose(pixel(path[0])) for v in vertices))
                    expected = plain_mtext(entity.get_mtext_content())
                    actual = ''.join(label.text for label in labels)
                    self.assertEqual(''.join(actual.split()), ''.join(expected.split()))
            self.assertEqual(doubles, {'17F9', '1801'} if name == 'PL05-04.dwg' else set())
            self.assertEqual(len(doc.entitydb), before)
