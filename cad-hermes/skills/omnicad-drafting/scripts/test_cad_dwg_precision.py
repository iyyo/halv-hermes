"""Geometry and label comparison for nested valve drawing views."""

import math
import os
from pathlib import Path
import unittest

import ezdxf
from pypdf import PdfWriter
from pypdf.generic import DecodedStreamObject, NameObject

from cad_valve_connection_pdf import connection_page_anchor, section_vector_evidence
from cad_dwg_precision import inspect_files, precision_review
from cad_valve_connection import _hatch_allowed, connection_geometry


REFERENCE = (Path(__file__).resolve().parents[4] / '.codex' /
             'valve-references-20261227' / 'UC_001_07_04.dwg')


class PrecisionTests(unittest.TestCase):
    def test_pdf_section_evidence_keeps_vector_candidates_reviewable(self):
        root = Path(self.id().replace('.', '-'))
        pdf = root.with_suffix('.pdf')
        writer = PdfWriter()
        page = writer.add_blank_page(width=300, height=300)
        content = b'100 100 m 150 100 l S 150 100 m 150 130 l S 100 100 m 150 100 l 150 130 l 100 130 l 100 100 l S'
        stream = DecodedStreamObject()
        stream.set_data(content)
        page[NameObject('/Contents')] = writer._add_object(stream)
        root.mkdir(exist_ok=True)
        with pdf.open('wb') as output:
            writer.write(output)
        self.addCleanup(lambda: pdf.unlink(missing_ok=True))
        self.addCleanup(lambda: root.rmdir() if root.exists() else None)

        result = section_vector_evidence(pdf, {
            'sectionView': {'segments': [{'handle': '1A', 'start': [0, 0], 'end': [50, 0]}]},
        }, {'modelCenter': [0, 0], 'pdfCenter': [100, 100], 'pointsPerUnit': 1}, 1)

        self.assertIsNotNone(result)
        self.assertGreaterEqual(result['segmentCount'], 4)
        self.assertGreaterEqual(result['contourCount'], 1)
        self.assertEqual(result['bindings'][0]['status'], 'matched')
        self.assertTrue(result['bindings'][0]['needsConfirmation'])
        self.assertRegex(result['bindings'][0]['evidenceFingerprint'], r'^[0-9a-f]{64}$')

    def test_pdf_section_evidence_filters_nested_page_frames_and_keeps_short_lines(self):
        root = Path(self.id().replace('.', '-'))
        pdf = root.with_suffix('.pdf')
        writer = PdfWriter()
        page = writer.add_blank_page(width=300, height=300)
        content = b'10 10 m 290 10 l 290 290 l 10 290 l 10 10 l S '
        content += b'20 20 m 280 20 l 280 280 l 20 280 l 20 20 l S '
        content += b'100 100 m 150 100 l 150 150 l 100 150 l h S '
        content += b'100 90 m 100.5 90 l S'
        stream = DecodedStreamObject()
        stream.set_data(content)
        page[NameObject('/Contents')] = writer._add_object(stream)
        root.mkdir(exist_ok=True)
        with pdf.open('wb') as output:
            writer.write(output)
        self.addCleanup(lambda: pdf.unlink(missing_ok=True))
        self.addCleanup(lambda: root.rmdir() if root.exists() else None)

        result = section_vector_evidence(pdf, {
            'connectionEnd': {'center': [0, 0], 'outer': {'diameter': 40}},
            'sectionView': {'segments': [{'handle': '1B', 'start': [0, -10], 'end': [0.5, -10]}]},
        }, {'modelCenter': [0, 0], 'pdfCenter': [100, 100], 'pointsPerUnit': 1,
            'confidence': 0.9}, 1)

        self.assertIsNotNone(result)
        self.assertEqual(result['contourCount'], 1)
        self.assertTrue(any(item['length'] < 1 for item in result['segments']))
        self.assertEqual(result['bindings'][0]['status'], 'matched')
        self.assertEqual({item['id'] for item in result['viewPartitions']},
                         {'drawing-body', 'connection-end-A', 'section-view', 'front-view'})
        self.assertEqual(next(item for item in result['viewPartitions'] if item['id'] == 'front-view')['status'],
                         'unresolved')
        self.assertTrue(all(len(item['evidenceFingerprint']) == 64
                            for item in result['viewPartitions']))

    def test_section_view_uses_independent_model_to_pdf_transform(self):
        root = Path(self.id().replace('.', '-'))
        pdf = root.with_suffix('.pdf')
        writer = PdfWriter()
        page = writer.add_blank_page(width=300, height=300)
        content = b'100 100 m 140 100 l 140 160 l 100 160 l h S'
        stream = DecodedStreamObject()
        stream.set_data(content)
        page[NameObject('/Contents')] = writer._add_object(stream)
        root.mkdir(exist_ok=True)
        with pdf.open('wb') as output:
            writer.write(output)
        self.addCleanup(lambda: pdf.unlink(missing_ok=True))
        self.addCleanup(lambda: root.rmdir() if root.exists() else None)

        result = section_vector_evidence(pdf, {
            'connectionEnd': {'center': [20, 20], 'outer': {'diameter': 40}},
            'sectionView': {
                'bounds': [300, 400, 340, 460],
                'segments': [{'handle': '1C', 'start': [300, 400], 'end': [340, 400]}],
                'regions': [{
                    'id': 'section-region-1C',
                    'points': [[300, 400], [340, 400], [340, 460], [300, 460], [300, 400]],
                    'area': 2400,
                }],
            },
        }, {'modelCenter': [20, 20], 'pdfCenter': [20, 20], 'pointsPerUnit': 1,
            'confidence': 0.9}, 1)

        self.assertIsNotNone(result)
        section = next(item for item in result['viewPartitions'] if item['id'] == 'section-view')
        self.assertEqual(section['coordinateTransform'], [1, 0, 0, 1, -200, -300])
        self.assertEqual(result['bindings'][0]['status'], 'matched')
        binding = result['regionBindings'][0]
        self.assertEqual(binding['status'], 'matched')
        self.assertEqual(binding['expectedBounds'], [100, 100, 140, 160])
        self.assertAlmostEqual(binding['expectedArea'], 2400)
        self.assertAlmostEqual(binding['candidates'][0]['areaError'], 0)
        self.assertEqual(binding['candidates'][0]['bounds'], [100, 100, 140, 160])

    def test_section_view_without_independent_geometry_stays_unresolved(self):
        root = Path(self.id().replace('.', '-'))
        pdf = root.with_suffix('.pdf')
        writer = PdfWriter()
        page = writer.add_blank_page(width=300, height=300)
        content = b'100 100 m 140 100 l 140 160 l 100 160 l h S'
        stream = DecodedStreamObject()
        stream.set_data(content)
        page[NameObject('/Contents')] = writer._add_object(stream)
        root.mkdir(exist_ok=True)
        with pdf.open('wb') as output:
            writer.write(output)
        self.addCleanup(lambda: pdf.unlink(missing_ok=True))
        self.addCleanup(lambda: root.rmdir() if root.exists() else None)

        result = section_vector_evidence(pdf, {
            'connectionEnd': {'center': [20, 20], 'outer': {'diameter': 40}},
            'sectionView': {},
        }, {'modelCenter': [20, 20], 'pdfCenter': [20, 20], 'pointsPerUnit': 1,
            'confidence': 0.9}, 1)

        self.assertIsNotNone(result)
        section = next(item for item in result['viewPartitions'] if item['id'] == 'section-view')
        self.assertEqual(section['status'], 'unresolved')
        self.assertNotIn('coordinateTransform', section)
        self.assertEqual(result['bindings'], [])
        self.assertEqual(result['regionBindings'], [])

    def test_section_transform_rejects_non_uniform_scale(self):
        root = Path(self.id().replace('.', '-'))
        pdf = root.with_suffix('.pdf')
        writer = PdfWriter()
        page = writer.add_blank_page(width=300, height=300)
        content = b'100 100 m 140 100 l 140 160 l 100 160 l h S'
        stream = DecodedStreamObject()
        stream.set_data(content)
        page[NameObject('/Contents')] = writer._add_object(stream)
        root.mkdir(exist_ok=True)
        with pdf.open('wb') as output:
            writer.write(output)
        self.addCleanup(lambda: pdf.unlink(missing_ok=True))
        self.addCleanup(lambda: root.rmdir() if root.exists() else None)

        result = section_vector_evidence(pdf, {
            'connectionEnd': {'center': [20, 20], 'outer': {'diameter': 40}},
            'sectionView': {
                'bounds': [300, 400, 340, 440],
                'segments': [{'handle': '1D', 'start': [300, 400], 'end': [340, 400]}],
            },
        }, {'modelCenter': [20, 20], 'pdfCenter': [20, 20], 'pointsPerUnit': 1,
            'confidence': 0.9}, 1)

        self.assertIsNotNone(result)
        section = next(item for item in result['viewPartitions'] if item['id'] == 'section-view')
        self.assertEqual(section['status'], 'unresolved')
        self.assertNotIn('coordinateTransform', section)
        self.assertEqual(result['bindings'][0]['status'], 'unmatched')
        self.assertEqual(result['bindings'][0]['candidateIndices'], [])

    def test_pdf_connection_anchor_uses_concentric_vector_circles(self):
        root = Path(self.id().replace('.', '-'))
        pdf = root.with_suffix('.pdf')
        writer = PdfWriter()
        page = writer.add_blank_page(width=595.276, height=841.89)

        def polygon(cx, cy, radius):
            points = []
            for index in range(16):
                angle = math.tau * index / 16
                points.append((cx + radius * math.cos(angle), cy + radius * math.sin(angle)))
            commands = [f'{points[0][0]} {points[0][1]} m']
            commands.extend(f'{x} {y} l' for x, y in points[1:])
            return ' '.join([*commands, 'h S'])

        content = (polygon(333.84, 653.49, 50.28) + ' ' + polygon(333.84, 653.49, 33.18)).encode('ascii')
        stream = DecodedStreamObject()
        stream.set_data(content)
        page[NameObject('/Contents')] = writer._add_object(stream)
        root.mkdir(exist_ok=True)
        with pdf.open('wb') as output:
            writer.write(output)
        self.addCleanup(lambda: pdf.unlink(missing_ok=True))
        self.addCleanup(lambda: root.rmdir() if root.exists() else None)

        anchor = connection_page_anchor(pdf, {'connectionEnd': {
            'center': [130, 145], 'outer': {'diameter': 200},
        }})

        self.assertIsNotNone(anchor)
        self.assertEqual(anchor['pdfCenter'], [333.84, 653.49])
        self.assertAlmostEqual(anchor['pointsPerUnit'], 0.5028, places=4)
        self.assertEqual(anchor['method'], 'vector-concentric-circles')

    def test_nested_views_keep_local_measurement_and_distinct_paths(self):
        doc = ezdxf.new(setup=True)
        detail = doc.blocks.new('detail')
        detail.add_circle((45, 0), 3.25)
        circle = detail.add_circle((0, 0), 3.25)
        dimension = detail.add_diameter_dim(center=(0, 0), radius=3.25, angle=0, text='7')
        dimension.render()
        parent = doc.blocks.new('flange')
        child = parent.add_blockref('detail', (10, 0))
        for x in (50, 100):
            doc.modelspace().add_blockref('flange', (x, 0), dxfattribs={'xscale': 2, 'yscale': 2})
        result = precision_review(doc)
        self.assertEqual(result['conflictCount'], 2)
        first, second = result['dimensions']
        self.assertEqual(first['circles'], [{'handle': circle.dxf.handle, 'value': 6.5}])
        self.assertNotEqual(first['insertPath'], second['insertPath'])
        self.assertEqual(first['insertPath'][1], child.dxf.handle)
        self.assertEqual(result['inserts'][1]['localToModel'][12], 70)
        self.assertAlmostEqual(first['definitionMeasurement'], 6.5)

    def test_toleranced_label_requires_review(self):
        doc = ezdxf.new(setup=True)
        dim = doc.modelspace().add_linear_dim(base=(0, 4), p1=(0, 0), p2=(22, 0), text='22 ±0.5')
        dim.render()
        row = precision_review(doc)['dimensions'][0]
        self.assertEqual(row['status'], '待核')
        self.assertIsNone(row['labels'][0]['value'])

    def test_empty_and_recursive_blocks(self):
        doc = ezdxf.new()
        detail = doc.blocks.new('detail')
        doc.modelspace().add_blockref('detail', (0, 0))
        self.assertFalse(precision_review(doc)['incomplete'])
        detail.add_blockref('detail', (0, 0))
        self.assertTrue(precision_review(doc)['incomplete'])

    def test_connection_geometry_keeps_hole_centres_and_projection_candidate(self):
        doc = ezdxf.new(units=4)
        model = doc.modelspace()
        geometry = 'CONNECTION_GEOMETRY_MM'
        notes = 'CONNECTION_NOTES'
        doc.layers.add(geometry)
        doc.layers.add(notes)
        center = (130, 145)
        model.add_circle(center, 100, dxfattribs={'layer': geometry})
        model.add_circle(center, 66, dxfattribs={'layer': geometry})
        model.add_circle(center, 80, dxfattribs={'layer': notes})
        for index in range(8):
            from math import cos, radians, sin
            angle = radians(index * 45)
            model.add_circle((130 + 80 * cos(angle), 145 + 80 * sin(angle)), 9,
                             dxfattribs={'layer': geometry})
        model.add_line((330, 45), (330, 245), dxfattribs={'layer': geometry})
        model.add_line((610, 45), (610, 245), dxfattribs={'layer': geometry})
        result = connection_geometry(doc, {'fields': [
            {'name': 'D', 'value': 200}, {'name': 'D1', 'value': 160}, {'name': 'D2', 'value': 132},
        ], 'holePattern': {'count': 8, 'diameter': 18}})
        self.assertIsNotNone(result)
        self.assertEqual(result['connectionEnd']['holeCount'], 8)
        self.assertAlmostEqual(result['connectionEnd']['pitch']['diameter'], 160)
        self.assertEqual(len(result['sectionView']['handles']), 2)
        self.assertEqual(result['sectionView']['segments'][0]['start'], [330.0, 45.0])
        self.assertTrue(result['projectionCandidates'][0]['needsConfirmation'])
        self.assertTrue(all(item['status'] == '一致' for item in result['tableChecks']))

    def test_connection_geometry_extracts_closed_section_regions(self):
        doc = ezdxf.new(units=4)
        model = doc.modelspace()
        geometry = 'CONNECTION_GEOMETRY_MM'
        notes = 'CONNECTION_NOTES'
        doc.layers.add(geometry)
        doc.layers.add(notes)
        center = (130, 145)
        model.add_circle(center, 100, dxfattribs={'layer': geometry})
        model.add_circle(center, 66, dxfattribs={'layer': geometry})
        model.add_circle(center, 80, dxfattribs={'layer': notes})
        for index in range(8):
            angle = math.tau * index / 8
            model.add_circle((130 + 80 * math.cos(angle), 145 + 80 * math.sin(angle)), 9,
                             dxfattribs={'layer': geometry})
        points = [(330, 45), (356, 45), (356, 245), (330, 245)]
        for start, end in zip(points, [*points[1:], points[0]]):
            model.add_line(start, end, dxfattribs={'layer': geometry})
        result = connection_geometry(doc)
        self.assertIsNotNone(result)
        regions = result['sectionView']['regions']
        self.assertEqual(len(regions), 1)
        self.assertEqual(regions[0]['kind'], 'material')
        self.assertEqual([item['kind'] for item in regions[0]['kindCandidates']],
                         ['material', 'void', 'shaft', 'fastener', 'adjacent-part'])
        self.assertTrue(all(item['needsConfirmation'] for item in regions[0]['kindCandidates']))
        self.assertEqual({item['kind']: item['hatchAllowed'] for item in regions[0]['kindCandidates']},
                         {'material': True, 'void': False, 'shaft': False, 'fastener': False,
                          'adjacent-part': False})
        self.assertTrue(regions[0]['hatchAllowed'])
        self.assertTrue(regions[0]['needsConfirmation'])
        candidate = result['projectionCandidates'][0]
        self.assertRegex(candidate['evidenceFingerprint'], r'^[0-9a-f]{64}$')
        self.assertEqual({link['relation'] for link in candidate['evidence']['links']}, {'outline', 'bore'})

    def test_connection_geometry_classifies_nested_section_void_without_approving_it(self):
        doc = ezdxf.new(units=4)
        model = doc.modelspace()
        geometry = 'CONNECTION_GEOMETRY_MM'
        notes = 'CONNECTION_NOTES'
        doc.layers.add(geometry)
        doc.layers.add(notes)
        center = (130, 145)
        model.add_circle(center, 100, dxfattribs={'layer': geometry})
        model.add_circle(center, 66, dxfattribs={'layer': geometry})
        model.add_circle(center, 80, dxfattribs={'layer': notes})
        for index in range(8):
            angle = math.tau * index / 8
            model.add_circle((130 + 80 * math.cos(angle), 145 + 80 * math.sin(angle)), 9,
                             dxfattribs={'layer': geometry})
        for points in (
                [(330, 45), (356, 45), (356, 245), (330, 245)],
                [(334, 80), (350, 80), (350, 210), (334, 210)]):
            for start, end in zip(points, [*points[1:], points[0]]):
                model.add_line(start, end, dxfattribs={'layer': geometry})
        result = connection_geometry(doc)
        self.assertIsNotNone(result)
        regions = result['sectionView']['regions']
        self.assertEqual([region['kind'] for region in regions], ['material', 'void'])
        self.assertEqual([region['hatchAllowed'] for region in regions], [True, False])
        self.assertTrue(all(region['needsConfirmation'] for region in regions))

    def test_non_section_engineering_kinds_never_allow_hatch(self):
        for kind in ('void', 'shaft', 'fastener', 'adjacent-part', 'axis', 'bolt', 'nut', 'washer',
                     '轴', '阀杆', '螺栓', '螺母', '垫片', 'unknown'):
            with self.subTest(kind=kind):
                self.assertFalse(_hatch_allowed(kind))
        self.assertTrue(_hatch_allowed('material'))

    @unittest.skipUnless(REFERENCE.is_file() and REFERENCE.with_suffix('.pdf').is_file()
                         and os.environ.get('HALV_CAD_DWGREAD'), 'F04 reference pair and DWG reader required')
    def test_rx_flange(self):
        result = inspect_files(REFERENCE, REFERENCE.with_suffix('.pdf'))
        self.assertEqual(result['titleEvidence'], {'dwg': [], 'pdf': [], 'pdfPageText': [True]})
        self.assertFalse(result['incomplete'])
        self.assertEqual(len(result['dimensions']), 9)
        self.assertEqual(result['conflictCount'], 3)
        found = []
        for row in result['dimensions']:
            if row['status'] != '显示值差异':
                continue
            actual = row['nativeMeasurement']
            geometry = row['linearEdges'] or row['circles'][0]
            self.assertAlmostEqual(geometry['value'], actual)
            self.assertAlmostEqual(row['definitionMeasurement'], actual)
            index, = row['pdfCandidateIndices']
            pdf = result['pdfCandidates'][index]
            self.assertEqual(pdf['page'], 1)
            self.assertTrue(math.isclose(pdf['value'], actual))
            found.append((pdf['value'], row['labels'][0]['text']))
        self.assertCountEqual(found, [(6.5, 'Ø7'), (51.3, 'Ø51'), (12.5, '13')])


if __name__ == '__main__':
    unittest.main()
