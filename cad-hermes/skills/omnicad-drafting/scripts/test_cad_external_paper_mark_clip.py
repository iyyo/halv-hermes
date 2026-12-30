"""非矩形视口只裁剪模型层，纸面标注、图框与气泡独立。"""

from dataclasses import replace
import unittest
from xml.etree import ElementTree as ET

import ezdxf
from ezdxf.lldxf.const import VSF_NON_RECTANGULAR_CLIPPING

from cad_external_annotations import Annotations, annotations
from cad_external_paper import Placement
from cad_external_paper_marks import paper_marks
from cad_external_sheet import render
from cad_external_viewport import viewports
from cad_external_views import _view
import test_cad_external_paper as paper
import test_cad_external_sheet as sample


def set_clip(window, boundary):
    window.dxf.flags |= VSF_NON_RECTANGULAR_CLIPPING
    window.dxf.clipping_boundary_handle = boundary.dxf.handle


class PaperMarkClipTests(unittest.TestCase):
    def setUp(self):
        self.doc = ezdxf.new()
        face = self.doc.blocks.new('端视')
        face.add_circle((0, 0), 2)
        face.add_leader([(-40, 0), (40, 0)])
        face.add_text('MODEL', height=3).set_placement((20, 0))
        ref = self.doc.modelspace().add_blockref('端视', (100, 200), dxfattribs={
            'rotation': 90, 'xscale': 2, 'yscale': 2})
        self.view = _view(self.doc, {'name': face.name, 'path': [ref.dxf.handle],
                                     'localToModel': list(ref.matrix44())})
        self.layout = self.doc.layouts.get('Layout1')
        self.layout.page_setup(size=(200, 200), margins=(0, 0, 0, 0), units='mm')
        self.window = self.layout.add_viewport((100, 100), (200, 200), (0, 0), 200)
        self.window.dxf.view_target_point = (100, 200, 0)
        self.window.dxf.view_twist_angle = 270
        self.layout.add_text('PAPER', height=4).set_placement((10, 130))
        self.layout.add_leader([(25, 30), (25, 170)])

    def marks(self, view=None, empty=False):
        window, = viewports(self.doc, self.layout)
        page = Placement(None, '', window, self.layout.name)
        view = view or self.view
        base = Annotations([], []) if empty else annotations(self.doc, view)
        return paper_marks(self.doc, view, page, base)

    def paint(self, root, marks, top=0, geometry=True):
        def pixel(p):
            return 100 + 2 * p[0], top + 100 - 2 * p[1]

        layer = ET.SubElement(root, 'g')
        ET.SubElement(layer, 'g', {'data-frame': 'frame'})
        if geometry:
            model = ET.SubElement(layer, 'g', {'data-model-geometry': self.window.dxf.handle})
            ET.SubElement(model, 'rect', x='119', y=str(top), width='3', height='200', fill='red')
        bounds = (0, top, 200, top + 200)
        obstacles = marks.paint(layer, pixel, 2, clip_bounds=bounds)
        self.assertEqual(obstacles, marks.paint(None, pixel, 2, clip_bounds=bounds))
        lines, boxes = obstacles
        self.assertTrue(any(a[0] == b[0] == 25 for a, b in lines))
        self.assertTrue(any(box[0] < 10 for box in boxes))
        self.assertIsNone(layer.find('g[@data-frame]').get('clip-path'))
        self.assertEqual(layer.find('svg/g/text').text, 'PAPER')
        self.assertIsNone(layer.find('svg').get('clip-path'))
        return layer

    def test_circle_and_model_geometry_share_absolute_clip(self):
        set_clip(self.window, self.layout.add_circle((120, 90), 30))
        layer = self.paint(ET.Element('svg'), self.marks())
        path, = layer.findall('defs/clipPath')
        self.assertEqual(path.get('clipPathUnits'), 'userSpaceOnUse')
        circle = path.find('circle')
        self.assertEqual([float(circle.get(k)) for k in ('cx', 'cy', 'r')], [120, 110, 30])
        geometry, model = layer.findall('g[@clip-path]')
        for group in (geometry, model):
            self.assertEqual(group.get('clip-path'), f"url(#{path.get('id')})")
        self.assertEqual(model.find('g/text').text, 'MODEL')
        self.assertIsNotNone(model.find('g/line'))

    def test_polygon_preserves_nonrectangular_edges_without_geometry_group(self):
        points = [(40, 100), (90, 50), (160, 90), (110, 160)]
        set_clip(self.window, self.layout.add_lwpolyline(points, close=True))
        layer = self.paint(ET.Element('svg'), self.marks(), top=300, geometry=False)
        path = layer.find('defs/clipPath')
        polygon = path.find('polygon')
        actual = [tuple(map(float, p.split(','))) for p in polygon.get('points').split()]
        self.assertCountEqual(actual, [(x, 500 - y) for x, y in points])
        self.assertEqual(layer.find('g[@clip-path]').get('clip-path'), f"url(#{path.get('id')})")

    def test_repeated_sections_and_different_paths_have_stable_unique_ids(self):
        set_clip(self.window, self.layout.add_circle((120, 90), 30))
        marks = self.marks()
        other = self.marks(replace(self.view, path=('AB', *self.view.path)), empty=True)

        def sheet():
            root = ET.Element('svg')
            for item, top in [(marks, 0), (marks, 300), (other, 0)]:
                layer = self.paint(root, item, top)
                key = layer.find('defs/clipPath').get('id')
                self.assertEqual(layer.find('g[@data-model-geometry]').get('clip-path'), f'url(#{key})')
            return [node.get('id') for node in root.iter('clipPath')]

        ids = sheet()
        self.assertEqual(len(set(ids)), 3)
        self.assertEqual(ids, sheet())

    def test_rectangular_viewport_retains_original_model_groups(self):
        layer = self.paint(ET.Element('svg'), self.marks())
        self.assertIsNone(layer.find('defs'))
        self.assertIsNone(layer.find('g[@clip-path]'))
        self.assertEqual(layer.find('g[@data-annotation="TEXT"]/text').text, 'MODEL')

    def test_real_sheet_preview_and_svg_use_same_reference(self):
        case = paper.PaperTests()
        case.setUp()
        case.fixture.face.add_text('MODEL', height=2).set_placement((1, 2))
        case.paper.add_text('PAPER', height=3).set_placement((70, 150))
        set_clip(case.window, case.paper.add_circle((210, 150), 125))
        preview = case.preview()
        root = ET.fromstring(preview['svg'])
        path, = root.findall('.//{*}clipPath')
        groups = root.findall('.//{*}g[@clip-path]')
        self.assertEqual(len(groups), 2)
        self.assertTrue(all(g.get('clip-path') == f"url(#{path.get('id')})" for g in groups))
        self.assertIsNotNone(groups[0].get('data-model-geometry'))
        self.assertEqual(groups[1].find('.//{*}text').text, 'MODEL')
        self.assertIsNone(root.find('.//{*}g[@data-frame]').get('clip-path'))
        self.assertIn('PAPER', preview['svg'])
        self.assertEqual(render(case.doc, sample.DIGEST, case.data), preview['svg'].encode())
