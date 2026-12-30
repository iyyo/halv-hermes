"""Geometry and label comparison for nested valve drawing views."""

import math
import os
from pathlib import Path
import unittest

import ezdxf
from pypdf import PdfWriter
from pypdf.generic import DecodedStreamObject, NameObject

from cad_valve_connection_pdf import connection_page_anchor
from cad_dwg_precision import inspect_files, precision_review
from cad_valve_connection import connection_geometry


REFERENCE = (Path(__file__).resolve().parents[4] / '.codex' /
             'valve-references-20261227' / 'UC_001_07_04.dwg')


class PrecisionTests(unittest.TestCase):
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
