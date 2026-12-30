"""旋转图块的完整读图、跨块冲突定位与检验草稿。"""

import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from xml.etree import ElementTree as ET

from cad_dwg_precision import precision_review
from cad_external_sheet import render
from deliver_drawing import read_dwg, run
from test_cad_section import tool
import test_cad_external_sheet as sample
import test_cad_precision_rotated_sources as rotated


class ProjectionTransformTests(unittest.TestCase):
    def setUp(self):
        self.case = rotated.RotatedSourceTests()
        self.case.setUp()
        self.doc = self.case.doc

    def test_quarter_turns_and_scale_preserve_measurements_and_projected_side(self):
        ref = self.case.root.dxf
        for angle, axis, direction in [(0, 'x', (1, 0)), (90, 'y', (0, -1)),
                                       (180, 'x', (-1, 0)), (270, 'y', (0, 1))]:
            ref.rotation = angle
            for scale in (.5, 1, 2):
                with self.subTest(angle=angle, scale=scale):
                    ref.xscale = ref.yscale = scale
                    report = precision_review(self.doc)
                    rows = report['viewMatches']
                    self.assertEqual([row['diameter'] for row in rows], [90, 56, 8])
                    self.assertEqual(rows[-1]['projections'][0]['axis'], axis)
                    self.assertEqual(rows[-1]['projections'][0]['edgeSegments'], [4, 2])
                    if angle or scale != 1:
                        self.assertEqual(rows[-1]['blockTransform'], {'rotation': angle, 'scale': scale})
                    else:
                        self.assertNotIn('blockTransform', rows[-1])
                    data = sample.payload(rows)
                    preview = json.loads(render(self.doc, sample.DIGEST, dict(data, format='preview')))
                    outer, _, hole = preview['targets']
                    self.assertAlmostEqual(hole['radius'] / outer['radius'], 4 / 45)
                    for field, sign in zip(('cx', 'cy'), direction):
                        self.assertAlmostEqual(hole[field] - outer[field], sign * outer['radius'] * 35 / 45)
                    self.assertEqual(render(self.doc, sample.DIGEST, data), preview['svg'].encode())

    def test_scaled_labels_must_match_original_circle_and_side_width(self):
        for scale in (.5, 2):
            with self.subTest(scale=scale):
                self.case.setUp()
                ref = self.case.root.dxf
                ref.xscale = ref.yscale = scale
                model = self.case.model
                center = (100, 200 + 35 * scale)
                x = 100 + 94 * scale
                for factor in (1, 1 / scale):
                    style = {'dimlfac': factor}
                    diameter = model.add_diameter_dim(center=center, radius=4 * scale, angle=45, override=style)
                    diameter.render()
                    width = model.add_linear_dim(base=(x + 15, center[1]), angle=90, override=style,
                                                 p1=(x, 200 + 31 * scale), p2=(x, 200 + 39 * scale))
                    width.render()
                report = precision_review(self.case.doc)
                self.assertEqual(report['conflictCount'], 2)
                for index, row in enumerate(report['dimensions']):
                    self.assertAlmostEqual(row['definitionMeasurement'], 8 * scale)
                    self.assertEqual(row['sourceEdges' if index % 2 else 'sourceCircle']['value'], 8)
                    self.assertEqual(row['status'], '显示值与块内原始尺寸不符' if index < 2 else '一致')
                diameter.dimension.dxf.actual_measurement = 99
                self.assertEqual(precision_review(self.case.doc)['dimensions'][2]['status'], '原生测量与定义点不符')

    def test_unpaired_rotations_and_stale_transform(self):
        self.case.dimensions()
        before = sample.payload(precision_review(self.doc)['viewMatches'])
        self.case.root.dxf.rotation = 270
        with self.assertRaisesRegex(ValueError, '投影与源圆'):
            render(self.doc, sample.DIGEST, before)
        self.case.root.dxf.rotation = 90
        for key, value in [('rotation', 90), ('xscale', 2), ('yscale', -1), ('insert', (10, -80, 5))]:
            with self.subTest(key=key):
                dxf = self.case.back.dxf
                previous = getattr(dxf, key)
                setattr(dxf, key, value)
                report = precision_review(self.doc)
                self.assertFalse(report['viewMatches'])
                self.assertFalse(any('sourceCircle' in row or 'sourceEdges' in row for row in report['dimensions']))
                setattr(dxf, key, previous)

    def vertical(self, x, start, end, base):
        dim = self.case.model.add_linear_dim(base=(base, 235), p1=(x, start), p2=(x, end), angle=90,
                                             override={'dimlfac': 1, 'dimtxt': 2.5, 'dimasz': 2.5})
        dim.render()
        dim.dimension.dxf.actual_measurement = 8
        return dim.dimension

    def test_missing_angle_keeps_conflict_and_requires_independent_dimension_line(self):
        dim = self.vertical(100, 231, 239, 153)
        dim.dxf.discard('angle')
        row, = precision_review(self.doc)['dimensions']
        self.assertEqual(row['definitionMeasurement'], 0)
        self.assertEqual(row['status'], '原生测量与定义点不符')
        self.assertEqual(row['sourceCircle']['handle'], self.case.hole.dxf.handle)
        dim.dxf.angle = 0
        self.assertNotIn('sourceCircle', precision_review(self.doc)['dimensions'][0])
        dim.dxf.discard('angle')
        dim.dxf.actual_measurement = 7
        self.assertNotIn('sourceCircle', precision_review(self.doc)['dimensions'][0])
        dim.dxf.actual_measurement = 8
        block = dim.get_geometry_block()
        for line in list(block.query('LINE')):
            block.delete_entity(line)
        self.assertNotIn('sourceCircle', precision_review(self.doc)['dimensions'][0])

    @unittest.skipUnless(tool('dxf2dwg') and tool('dwgread'), '需要 LibreDWG')
    def test_dwg_keeps_model_circle_and_segment_evidence_even_if_angle_was_lost(self):
        self.vertical(100, 231, 239, 153)
        self.vertical(194, 239, 231, 212)
        with TemporaryDirectory() as tmp:
            src = Path(tmp) / 'pair.dxf'
            self.doc.saveas(src)
            run(tool('dxf2dwg'), '--as', 'r2000', '-o', str(src.with_suffix('.dwg')), str(src))
            doc = read_dwg(tool('dwgread'), src.with_suffix('.dwg'), Path(tmp) / 'readback.dxf')
        report = precision_review(doc)
        front, side = report['dimensions']
        self.assertEqual(front['sourceCircle']['handle'], self.case.hole.dxf.handle)
        self.assertEqual(side['sourceEdges']['segments'], [2, 4])
        for row in (front, side):
            self.assertEqual(row['nativeMeasurement'], 8)
            if row['definitionMeasurement'] == 0:
                self.assertEqual(row['status'], '原生测量与定义点不符')
        data = sample.payload(report['viewMatches'])
        preview = json.loads(render(doc, sample.DIGEST, dict(data, format='preview')))
        root = ET.fromstring(preview['svg'])
        self.assertIsNotNone(root.find('.//{*}g[@data-annotation="DIMENSION"]'))
