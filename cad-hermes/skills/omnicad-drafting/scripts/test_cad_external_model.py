"""模型空间直画法兰的端侧视证据、对照图与气泡草稿。"""

from io import BytesIO
import json
import unittest
from xml.etree import ElementTree as ET

import ezdxf
from PIL import Image

from cad_dwg_precision import precision_review
from cad_external_model import model_views
from cad_external_sheet import render
from cad_view_preview import comparison
from test_cad_external_sheet import DIGEST, SVG, payload


def flange(axis='x'):
    doc = ezdxf.new(units=4)
    model = doc.modelspace()

    def point(x, y):
        return (x, y) if axis == 'x' else (y, -x)

    pairs = {}
    for center, radius, low, high in ((0, 45, -100, -88), (0, 28, -88, -82), (35, 4, -100, -88)):
        circle = model.add_circle(point(center, 0), radius)
        edges = [model.add_line(point(x, low), point(x, high)) for x in (center - radius, center + radius)]
        pairs[circle.dxf.handle] = [edge.dxf.handle for edge in edges]
    return doc, pairs


class ModelViewTests(unittest.TestCase):
    def matches(self, doc):
        report = precision_review(doc)
        self.assertFalse(report['incomplete'])
        self.assertFalse(report.get('viewMatchesIncomplete'))
        self.assertEqual(report['inserts'], [])
        self.assertFalse(list(doc.modelspace().query('INSERT')))
        return report['viewMatches']

    def check_pairs(self, doc, pairs, axis='x'):
        matches = self.matches(doc)
        path = [doc.modelspace().block_record_handle]
        self.assertCountEqual([row['circleHandle'] for row in matches], pairs.keys())
        for row in matches:
            handle = row['circleHandle']
            self.assertEqual(row['insertPath'], path)
            self.assertEqual(row['viewName'], '模型空间端视')
            self.assertEqual(row['diameter'], doc.entitydb[handle].dxf.radius * 2)
            side, = row['projections']
            self.assertEqual(side['insertPath'], path)
            self.assertEqual(side['viewName'], '模型空间侧视')
            self.assertEqual(side['axis'], axis)
            self.assertCountEqual(side['edgeHandles'], pairs[handle])
        return matches

    def test_orthogonal_projections(self):
        for axis in ('x', 'y'):
            with self.subTest(axis=axis):
                doc, pairs = flange(axis)
                self.check_pairs(doc, pairs, axis)

    def test_conflicting_diameter_and_reversed_side_dimension_keep_model_evidence(self):
        doc, pairs = flange()
        model = doc.modelspace()
        hole = next(handle for handle in pairs if doc.entitydb[handle].dxf.radius == 4)
        for handle in pairs[hole]:
            model.delete_entity(doc.entitydb[handle])
        outline = model.add_lwpolyline([(31, -100), (39, -100), (39, -88), (31, -88)], close=True)
        model.add_diameter_dim(center=(35, 0), radius=4, angle=0, text='9').render()
        model.add_linear_dim(base=(35, -111), p1=(39, -94), p2=(31, -94), text='10').render()
        report = precision_review(doc, sheet=True)
        self.assertFalse(report.get('viewMatchesIncomplete'))
        self.assertEqual(report['conflictCount'], 2)
        diameter, width = report['dimensions']
        path = [model.block_record_handle]
        self.assertEqual(diameter['insertPath'], [])
        self.assertEqual(diameter['sourceCircle'], {'insertPath': path, 'handle': hole, 'value': 8})
        self.assertEqual(width['sourceEdges'], {
            'insertPath': path, 'handles': [outline.dxf.handle] * 2, 'segments': [2, 4], 'value': 8,
        })
        row, = [m for m in report['viewMatches'] if m['circleHandle'] == hole]
        self.assertEqual(row['projections'][0]['edgeSegments'], [4, 2])
        svg = ET.fromstring(render(doc, DIGEST, payload([row])))
        texts = [text.text for text in svg.findall('.//' + SVG + 'text')]
        self.assertIn('9', texts)
        self.assertNotIn('10', texts)

    def test_comparison_highlights_hole_and_side_edges_in_separate_panels(self):
        doc, pairs = flange()
        hole, = [row for row in self.check_pairs(doc, pairs) if row['diameter'] == 8]
        with Image.open(BytesIO(comparison(doc, hole))) as image:
            self.assertEqual(image.format, 'PNG')
            mid = image.width // 2
            for left in (0, mid):
                panel = image.crop((left, 0, left + mid, image.height)).convert('RGB')
                colors = panel.getcolors(maxcolors=panel.width * panel.height)
                self.assertTrue(any(r > 150 and g < 100 and b < 100 for _, (r, g, b) in colors))

    def test_sheet_and_preview_preserve_source_ids_and_numbers(self):
        doc, pairs = flange()
        data = payload(self.check_pairs(doc, pairs))
        path = doc.modelspace().block_record_handle
        expected = {item['id']: i for i, item in enumerate(data['items'], 1)}
        root = ET.fromstring(render(doc, DIGEST, data))
        section, = root.findall(SVG + 'g[@data-insert]')
        self.assertEqual(section.get('data-insert'), path)
        circles = section.findall('.//' + SVG + 'circle[@data-handle]')
        self.assertCountEqual([circle.get('data-handle') for circle in circles], pairs.keys())
        bubbles = section.findall(SVG + 'g[@data-source]')
        self.assertEqual(len(bubbles), 3)
        self.assertCountEqual([g.attrib['data-source'] for g in bubbles], pairs.keys())
        for group in bubbles:
            key = path + '/' + group.attrib['data-source']
            self.assertEqual(int(group.find(SVG + 'text').text), expected[key])
        preview = json.loads(render(doc, DIGEST, {**data, 'format': 'preview'}))
        targets = preview['targets']
        self.assertCountEqual([(t['id'], t['number']) for t in targets], expected.items())
        self.assertFalse(any(t.get('issue') for t in targets))

    def test_frame_filtered_from_both_views(self):
        doc, pairs = flange()
        model = doc.modelspace()
        mark = model.add_line((-8, -8), (8, 8))
        doc.layers.add('图框')
        model.add_lwpolyline([(-150, -150), (150, -150), (150, 100), (-150, 100)],
                             close=True, dxfattribs={'layer': '图框'})
        face, side = model_views(doc)
        for view in (face, side):
            self.assertEqual(view.path, (model.block_record_handle,))
            self.assertEqual(view.block_handle, model.block_record_handle)
            self.assertEqual(view.name, model.block_record.dxf.name)
        self.assertCountEqual([c.dxf.handle for c in face.circles], pairs.keys())
        self.assertEqual([line[2] for line in face.lines], [mark.dxf.handle])
        self.assertCountEqual([line[2] for line in side.lines], [h for pair in pairs.values() for h in pair])
        self.check_pairs(doc, pairs)

    def test_equal_projected_holes_are_ambiguous(self):
        doc, pairs = flange()
        doc.modelspace().add_circle((35, 12), 4)
        references = {h: edges for h, edges in pairs.items() if doc.entitydb[h].dxf.radius != 4}
        self.check_pairs(doc, references)

    def test_stale_hole_projection_rejected_when_edge_is_duplicated(self):
        doc, pairs = flange()
        matches = self.check_pairs(doc, pairs)
        hole, = [row for row in matches if row['diameter'] == 8]
        data = payload([hole])
        doc.modelspace().add_line((31, -100), (31, -88))
        self.assertNotIn(hole['circleHandle'], [row['circleHandle'] for row in self.matches(doc)])
        with self.assertRaises(ValueError):
            render(doc, DIGEST, data)

    def test_two_side_views_on_same_axis_cannot_be_chosen_by_distance(self):
        doc, _ = flange()
        model = doc.modelspace()
        for edge in list(model.query('LINE')):
            model.add_line(edge.dxf.start + (0, 200, 0), edge.dxf.end + (0, 200, 0))
        self.assertEqual(self.matches(doc), [])

    def test_side_overlapping_face_is_not_a_projection(self):
        doc, _ = flange()
        for edge in doc.modelspace().query('LINE'):
            edge.translate(0, 65, 0)
        self.assertEqual(self.matches(doc), [])

    def test_missing_second_concentric_reference(self):
        doc, _ = flange()
        model = doc.modelspace()
        for edge in list(model.query('LINE')):
            if abs(edge.dxf.start.x) == 28:
                model.delete_entity(edge)
        self.assertEqual(self.matches(doc), [])
