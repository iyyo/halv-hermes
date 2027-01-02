"""模型空间直画法兰的端侧视证据、对照图与气泡草稿。"""

from io import BytesIO
import json
import unittest
from unittest.mock import patch
from xml.etree import ElementTree as ET

import ezdxf
from PIL import Image

import cad_external_views as views
from cad_dwg_precision import precision_review
from cad_external_model import model_views
from cad_external_sheet import render
from cad_external_views import EPS, MAX_ENTITIES, MAX_OFFSET_RATIO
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


def add_dense_contour(space, segments):
    space.add_lwpolyline([(i / segments, 0) for i in range(segments + 1)])


def inserted_profile():
    doc, pairs = flange()
    model = doc.modelspace()
    side = doc.blocks.new('profile')
    for edge in list(model.query('LINE')):
        model.move_to_layout(edge, side)
    model.add_blockref('profile', (0, 0))
    return doc, pairs, side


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

    def test_dense_contours_require_two_concentric_references_before_expansion(self):
        doc = ezdxf.new(units=4)
        model = doc.modelspace()
        for _ in range(2):
            add_dense_contour(model, MAX_ENTITIES // 2 + 1)
        self.assertEqual(self.matches(doc), [])
        model.add_circle((0, 0), 30)
        inner = model.add_circle((2 * EPS, 0), 15)
        self.assertEqual(self.matches(doc), [])
        # A circle at the tolerance boundary still requires full edge evidence.
        inner.dxf.center = (EPS, 0)
        self.assert_edge_overflow(doc)

    def assert_edge_overflow(self, doc):
        report = precision_review(doc)
        self.assertFalse(report['incomplete'])
        self.assertTrue(report.get('viewMatchesIncomplete'))
        self.assertEqual(report['viewMatches'], [])

    def test_last_edge_may_still_invalidate_an_apparent_match(self):
        for multiple in (False, True):
            with self.subTest(multiple=multiple):
                doc, pairs = flange()
                model = doc.modelspace()
                if multiple:
                    model.add_circle((150, 0), 12)
                add_dense_contour(model, MAX_ENTITIES - len(model.query('LINE')))
                self.assertCountEqual([row['circleHandle'] for row in self.matches(doc)], pairs)
                model.add_line((31, -100), (31, -88))
                self.assert_edge_overflow(doc)

    def test_crossing_an_unmatched_strip_rejects_axis_before_dense_tail(self):
        for axis in ('x', 'y'):
            with self.subTest(axis=axis):
                doc, _ = flange(axis)
                model = doc.modelspace()
                center = (150, 0) if axis == 'x' else (0, 150)
                model.add_circle(center, 12)
                self.assertTrue(self.matches(doc))
                # Keep the isolated circle in the strip test, even though it cannot match.
                model.add_line((120, 120), center)
                add_dense_contour(model, MAX_ENTITIES - 1)
                self.assertEqual(self.matches(doc), [])

    def test_vertex_limit_still_applies_without_a_face(self):
        doc = ezdxf.new(units=4)
        add_dense_contour(doc.modelspace(), MAX_ENTITIES)
        self.assert_edge_overflow(doc)

    def test_arc_and_width_scans_share_a_budget_across_axes(self):
        doc, pairs = flange('y')
        model = doc.modelspace()
        model.add_circle((150, 150), 12)
        model.add_lwpolyline([(0, 0, 1), (1, 0, 1), (0, 1, 1)], format='xyb', close=True)
        wide = model.add_polyline2d([(0, 0), (1, 1), (1, 2)])
        wide.vertices[-1].dxf.start_width = 1
        with patch('cad_external_model.MAX_SCANNED_SEGMENTS', 5):
            self.assertCountEqual([row['circleHandle'] for row in self.matches(doc)], pairs)
            wide.close()
            self.assert_edge_overflow(doc)

    def test_strip_touching_and_last_duplicate_at_edge_limit(self):
        for axis in ('x', 'y'):
            with self.subTest(axis=axis):
                doc, pairs = flange(axis)
                model = doc.modelspace()
                model.add_circle((150, 150), 12)
                boundary = 150 + 12 * (1 + 2 * MAX_OFFSET_RATIO) + EPS
                start = (boundary, boundary)
                end = (boundary + 1, boundary + 1)
                crossing = model.add_line(end, start)
                self.assertEqual(self.matches(doc), [])
                crossing.translate(EPS, EPS, 0)
                add_dense_contour(model, MAX_ENTITIES - len(model.query('LINE')) - 1)
                self.assertCountEqual([row['circleHandle'] for row in self.matches(doc)], pairs)
                hole = next(h for h in pairs if doc.entitydb[h].dxf.radius == 4)
                duplicate = doc.entitydb[pairs[hole][0]]
                model.add_line(duplicate.dxf.end, duplicate.dxf.start)
                self.assertCountEqual([row['circleHandle'] for row in self.matches(doc)], set(pairs) - {hole})

    def test_reused_block_keeps_instance_ambiguity_and_distinct_block_budget(self):
        doc, pairs, side = inserted_profile()
        model = doc.modelspace()
        side.add_lwpolyline([(0, 0, 1), (1, 0, 1)], format='xyb')
        other = model.add_blockref('profile', (150, 0))
        with patch('cad_external_model.MAX_SCANNED_SEGMENTS', 1):
            report = precision_review(doc)
            self.assertFalse(report.get('viewMatchesIncomplete'))
            self.assertCountEqual([row['circleHandle'] for row in report['viewMatches']], pairs)
            other.dxf.insert = (0, -10)
            report = precision_review(doc)
            self.assertFalse(report.get('viewMatchesIncomplete'))
            self.assertEqual(report['viewMatches'], [])
            extra = doc.blocks.new('extra')
            extra.add_lwpolyline([(0, 0, 1), (1, 0, 1)], format='xyb')
            model.add_blockref('extra', (0, 0))
            self.assert_edge_overflow(doc)

    def test_later_nonplanar_circle_cannot_hide_bad_vertices(self):
        doc, _, _ = inserted_profile()
        model = doc.modelspace()
        self.assertTrue(precision_review(doc)['viewMatches'])
        bad = doc.blocks.new('bad')
        bad.add_lwpolyline([(0, 0), (float('nan'), 0)])
        bad.add_circle((0, 0, 1), 5)
        model.add_blockref('bad', (0, 0))
        self.assert_edge_overflow(doc)

    def test_index_rejects_two_tolerance_hits_on_either_side_of_target(self):
        doc, pairs = flange()
        model = doc.modelspace()
        hole = next(h for h in pairs if doc.entitydb[h].dxf.radius == 4)
        original = doc.entitydb[pairs[hole][0]]
        duplicate = model.add_line(original.dxf.start, original.dxf.end)
        for direction in (-1, 1):
            original.translate(direction * EPS / 4, 0, 0)
            duplicate.translate(direction * EPS / 2, 0, 0)
            self.assertCountEqual([row['circleHandle'] for row in self.matches(doc)], set(pairs) - {hole})
            duplicate.translate(direction * EPS, 0, 0)
            self.check_pairs(doc, pairs)
            original.translate(-direction * EPS / 4, 0, 0)
            duplicate.translate(-direction * 1.5 * EPS, 0, 0)

    def test_many_faces_scan_side_once_per_axis(self):
        doc, pairs, _ = inserted_profile()
        model = doc.modelspace()
        face = doc.blocks.new('face')
        for circle in list(model.query('CIRCLE')):
            model.move_to_layout(circle, face)
        for offset in range(8):
            model.add_blockref('face', (offset * 150, 0))
        with patch.object(views, '_edges', wraps=views._edges) as scan:
            report = precision_review(doc)
        self.assertFalse(report.get('viewMatchesIncomplete'))
        self.assertCountEqual([row['circleHandle'] for row in report['viewMatches']], pairs)
        self.assertEqual(scan.call_count, 2)
