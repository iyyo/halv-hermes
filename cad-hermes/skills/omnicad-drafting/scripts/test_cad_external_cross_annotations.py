"""跨块径向尺寸投影到端视块，保留原尺寸图形和实例边界。"""

import unittest
from xml.etree import ElementTree as ET

import ezdxf

from cad_external_annotations import annotations
from cad_external_views import _view


def pixel(point):
    return 400 + point[0] * 3, 700 - point[1] * 3


class CrossAnnotationsTests(unittest.TestCase):
    def setUp(self):
        self.doc = ezdxf.new(setup=True)
        model = self.doc.modelspace()
        parent = self.doc.blocks.new('总图', base_point=(7, 9))
        self.face = self.doc.blocks.new('端视', base_point=(3, 4))
        self.circle = self.face.add_circle((12, 15), 10)
        self.inner = parent.add_blockref('端视', (103, 204))
        self.outer = model.add_blockref('总图', (1007, -491))
        self.view = self.instance(self.outer)
        diameter = model.add_diameter_dim(center=(1112, -285), radius=10, angle=0, text='%%c20.1')
        radius = parent.add_radius_dim(center=(112, 215), radius=10, angle=90, text='R10')
        diameter.render()
        radius.render()
        self.diameter = diameter.dimension
        self.radius = radius.dimension
        self.rows = [self.row(self.diameter, [], 20), self.row(self.radius, [self.outer.dxf.handle], 10)]

    def instance(self, ref):
        return _view(self.doc, {
            'name': self.face.name, 'path': [ref.dxf.handle, self.inner.dxf.handle],
            'localToModel': list(self.inner.matrix44() @ ref.matrix44()),
        })

    def row(self, dimension, path, value):
        return {
            'handle': dimension.dxf.handle, 'insertPath': path,
            'sourceCircle': {'insertPath': list(self.view.path), 'handle': self.circle.dxf.handle, 'value': value},
        }

    def snapshot(self):
        return [(e.dxf.handle, e.dxfattribs()) for e in self.doc.entitydb.values() if e.is_alive]

    def test_model_and_parent_match_local_geometry_without_editing_source(self):
        before = self.snapshot()
        marks = annotations(self.doc, self.view, self.rows)
        svg = ET.Element('svg')
        segments, boxes = marks.paint(svg, pixel, 3)
        self.assertTrue(segments and boxes)
        self.assertEqual((segments, boxes), marks.paint(None, pixel, 3))
        self.assertEqual([g.get('data-handle') for g in svg], [r['handle'] for r in self.rows])
        self.assertEqual([t.text for t in svg.iter('text')], ['Ø20.1', 'R10'])
        self.assertEqual(before, self.snapshot())

        # 独立构造相同块内尺寸，对照缩放点、线段、文字和箭头避让范围。
        self.face.add_diameter_dim(center=(12, 15), radius=10, angle=0, text='%%c20.1').render()
        self.face.add_radius_dim(center=(12, 15), radius=10, angle=90, text='R10').render()
        local = annotations(self.doc, self.view)
        local_segments, local_boxes = local.paint(None, pixel, 3)
        for actual, expected in ((marks.points, local.points), (boxes, local_boxes),
                                 ([p for pair in segments for p in pair], [p for pair in local_segments for p in pair])):
            self.assertEqual(len(actual), len(expected))
            for a, b in zip(actual, expected):
                for x, y in zip(a, b):
                    self.assertAlmostEqual(x, y)

    def test_instance_visibility_and_duplicate_rows(self):
        other = self.doc.modelspace().add_blockref('总图', (50, 60))
        self.assertFalse(annotations(self.doc, self.instance(other), self.rows).groups)
        self.doc.layers.add('隐藏').off()
        self.diameter.dxf.layer = '隐藏'
        sibling = self.row(self.radius, [other.dxf.handle], 10)
        same = self.row(self.radius, list(self.view.path), 10)
        self.assertFalse(annotations(self.doc, self.view, [sibling, same, {}]).groups)
        marks = annotations(self.doc, self.view, self.rows * 2)
        self.assertEqual([handle for _, handle, _ in marks.groups], [self.radius.dxf.handle])

    def test_invalid_reference_or_non_translation_cannot_project(self):
        with self.assertRaisesRegex(ValueError, '重新读图'):
            annotations(self.doc, self.view, [self.row(self.radius, [], 10)])
        self.inner.dxf.rotation = 90
        with self.assertRaisesRegex(ValueError, '纯平移'):
            annotations(self.doc, self.view, self.rows)
