"""跨块线性尺寸只投影到报告指定的端视圆或侧视有限边。"""

import unittest
from xml.etree import ElementTree as ET

import ezdxf
from ezdxf.xclip import XClip

from cad_dwg_precision import precision_review
from cad_external_annotations import annotations
from cad_external_views import _view
from test_cad_external_cross_annotations import pixel


class LinearAnnotationsTests(unittest.TestCase):
    def setUp(self):
        self.doc = ezdxf.new(setup=True)
        self.model = self.doc.modelspace()
        self.parent = self.doc.blocks.new('总图', base_point=(7, 9))
        self.outer = self.model.add_blockref('总图', (1007, -491))
        self.face = self.doc.blocks.new('端视', base_point=(3, 4))
        self.side = self.doc.blocks.new('侧视')
        self.front = self.parent.add_blockref('端视', (103, 204))
        self.back = self.parent.add_blockref('侧视', (100, 50))
        self.circle = self.face.add_circle((0, 0), 10)
        self.poly = self.side.add_lwpolyline([(-10, 0), (10, 0), (10, 12), (-10, 12)], close=True)

    def view(self, ref, outer=None):
        outer = outer or self.outer
        return _view(self.doc, {
            'name': ref.dxf.name, 'path': [outer.dxf.handle, ref.dxf.handle],
            'localToModel': list(ref.matrix44() @ outer.matrix44()),
        })

    def dimension(self, ref, space, origin, y=0, angle=0):
        x, base = origin
        if angle:
            a, b = (x, base - 10), (x, base + 10)
        else:
            a, b = (x - 10, base + y), (x + 10, base + y)
        dim = space.add_linear_dim(base=(x + 16, base + 16), p1=a, p2=b, angle=angle, text='20.2')
        dim.render()
        row = {'handle': dim.dimension.dxf.handle, 'insertPath': [] if space is self.model else [self.outer.dxf.handle]}
        source = {'insertPath': list(self.view(ref).path), 'value': 20}
        if ref is self.front:
            row['sourceCircle'] = {**source, 'handle': self.circle.dxf.handle}
        else:
            row['sourceEdges'] = {**source, 'handles': [self.poly.dxf.handle] * 2, 'segments': [4, 2]}
        return row

    def test_model_circle_and_ancestor_edges_have_separate_geometry(self):
        face = self.dimension(self.front, self.model, (1100, -300), angle=90)
        side = self.dimension(self.back, self.parent, (100, 50), y=6)
        rows = [face, side, face, side]
        for ref, row in ((self.front, face), (self.back, side)):
            marks = annotations(self.doc, self.view(ref), rows)
            self.assertEqual([group[1] for group in marks.groups], [row['handle']])
            self.assertTrue(all(abs(v) < 30 for p in marks.points for v in p))
            svg = ET.Element('svg')
            segments, boxes = marks.paint(svg, pixel, 3)
            self.assertTrue(segments and boxes)
            self.assertEqual(marks.paint(None, pixel, 3), (segments, boxes))
            self.assertEqual(svg.find('g/text').text, '20.2')
            self.assertEqual(svg.find('g').get('data-handle'), row['handle'])
            self.assertTrue(all(310 < x < 490 and 610 < y < 790 for pair in segments for x, y in pair))
            self.assertTrue(all(310 < l < r < 490 and 610 < t < b < 790 for l, t, r, b in boxes))
        other = self.model.add_blockref('总图', (500, 400))
        self.assertFalse(annotations(self.doc, self.view(self.back, other), rows).groups)

    def test_line_and_mixed_segments_use_paired_identities(self):
        row = self.dimension(self.back, self.model, (1100, -450), y=6)
        self.side.delete_entity(self.poly)
        left = self.side.add_line((-10, 0), (-10, 12))
        right = self.side.add_line((10, 0), (10, 12))
        edges = row['sourceEdges']
        del edges['segments']
        edges['handles'] = [right.dxf.handle, left.dxf.handle]
        self.assertEqual(len(annotations(self.doc, self.view(self.back), [row]).groups), 1)
        self.side.delete_entity(right)
        poly = self.side.add_polyline2d([(10, 0), (10, 12)])
        edges.update(handles=[poly.dxf.handle, left.dxf.handle], segments=[1, None])
        self.assertEqual(len(annotations(self.doc, self.view(self.back), [row]).groups), 1)
        edges['segments'] = [None, 1]
        with self.assertRaisesRegex(ValueError, '来源几何'):
            annotations(self.doc, self.view(self.back), [row])

    def test_dashed_edges_and_circles_cannot_supply_evidence(self):
        self.side.add_line((0, 0), (1, 0))
        self.poly.dxf.linetype = 'DASHED'
        self.face.add_line((0, 0), (1, 0))
        self.doc.layers.add('虚线', linetype='DASHED')
        self.circle.dxf.layer = '虚线'
        rows = [self.dimension(self.back, self.parent, (100, 50), y=6),
                self.dimension(self.front, self.model, (1100, -300))]
        for ref in (self.front, self.back):
            with self.assertRaisesRegex(ValueError, '来源几何'):
                annotations(self.doc, self.view(ref), rows)
        for row in precision_review(self.doc)['dimensions']:
            self.assertFalse(row.get('sourceCircle') or row.get('sourceEdges'))

    def test_z_translation_checked_in_source_space_before_flattening(self):
        self.outer.dxf.insert = (1007, -491, 30)
        self.front.dxf.insert = (103, 204, -7)
        self.back.dxf.insert = (100, 50, 4)
        face = self.dimension(self.front, self.model, (1100, -300))
        side = self.dimension(self.back, self.parent, (100, 50), y=6)
        for row, ref, elevation in ((face, self.front, 23), (side, self.back, 4)):
            view = self.view(ref)
            with self.assertRaisesRegex(ValueError, '来源几何'):
                annotations(self.doc, view, [row])
            dxf = self.doc.entitydb[row['handle']].dxf
            dxf.defpoint2 = dxf.defpoint2.replace(z=elevation)
            dxf.defpoint3 = dxf.defpoint3.replace(z=elevation)
        report = precision_review(self.doc)['dimensions']
        for ref, row in ((self.front, face), (self.back, side)):
            marks = annotations(self.doc, self.view(ref), report)
            self.assertEqual([group[1] for group in marks.groups], [row['handle']])
            self.assertTrue(all(abs(v) < 30 for point in marks.points for v in point))
            self.assertTrue(all(marks.paint(None, pixel, 3)))
            block = self.doc.entitydb[row['handle']].get_geometry_block()
            elevation = self.doc.entitydb[row['handle']].dxf.defpoint2.z
            for child in block:
                child.translate(0, 0, elevation)
            elevated = annotations(self.doc, self.view(ref), report)
            self.assertEqual(elevated.paint(None, pixel, 3), marks.paint(None, pixel, 3))
            self.assertEqual(next(iter(block.query('LINE'))).dxf.start.z, elevation)

    def test_reject_wrong_segment_duplicate_hidden_and_outside_finite_edges(self):
        row = self.dimension(self.back, self.parent, (100, 50), y=6)
        outside = self.dimension(self.back, self.parent, (100, 50), y=15)
        for segments in ([2, 2], [1, 3], [None, None]):
            row['sourceEdges']['segments'] = segments
            with self.assertRaisesRegex(ValueError, '来源几何'):
                annotations(self.doc, self.view(self.back), [row])
        row['sourceEdges']['segments'] = [4, 2]
        with self.assertRaisesRegex(ValueError, '来源几何'):
            annotations(self.doc, self.view(self.back), [outside])
        extra = self.side.add_line((-10, 4), (-10, 9))
        with self.assertRaisesRegex(ValueError, '来源几何'):
            annotations(self.doc, self.view(self.back), [row])
        extra.dxf.invisible = 1
        self.poly.dxf.invisible = 1
        self.side.add_line((0, 0), (1, 0))
        with self.assertRaisesRegex(ValueError, '来源几何'):
            annotations(self.doc, self.view(self.back), [row])

    def test_reject_non_diameter_duplicate_circle_and_unsupported_path(self):
        row = self.dimension(self.front, self.model, (1100, -300))
        wrong = self.dimension(self.front, self.model, (1100, -300), y=2)
        with self.assertRaisesRegex(ValueError, '来源几何'):
            annotations(self.doc, self.view(self.front), [wrong])
        self.face.add_circle((0, 0), 10)
        with self.assertRaisesRegex(ValueError, '来源几何'):
            annotations(self.doc, self.view(self.front), [row])
        self.front.dxf.rotation = 90
        self.outer.dxf.rotation = -90
        with self.assertRaisesRegex(ValueError, '纯平移'):
            annotations(self.doc, self.view(self.front), [row])
        self.front.dxf.rotation = self.outer.dxf.rotation = 0
        XClip(self.outer).set_block_clipping_path([(0, 0), (20, 20)])
        with self.assertRaisesRegex(ValueError, '纯平移'):
            annotations(self.doc, self.view(self.front), [row])
