"""法兰端视候选的几何约束、读图隔离与本机 DWG 实测。"""

from math import cos, radians, sin
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import ezdxf
from ezdxf.xclip import XClip

from cad_dwg_precision import inspect_files, precision_review
from cad_flange_candidate import flange_candidate
from deliver_drawing import run
from test_cad_section import tool


SAMPLE = Path(__file__).resolve().parents[3] / '.codex/HALV-CAD-zAq20F/法兰端视图-4孔.dwg'


def end(space, count=4, start=0, pitch=75, radius=9, bore=50):
    hub = (11, -5)
    outer = space.add_circle(hub, 100)
    inner = space.add_circle(hub, bore)
    holes = []
    for index in range(count):
        angle = radians(start - index * 360 / count)
        holes.append(space.add_circle((11 + pitch * cos(angle), -5 + pitch * sin(angle)), radius))
    return outer, inner, holes


def read(doc):
    with TemporaryDirectory() as tmp, patch.dict(os.environ, HALV_CAD_DWGREAD='reader'):
        source = Path(tmp) / 'test.dwg'
        source.write_bytes(b'test')
        with patch('cad_dwg_precision.read_dwg', return_value=doc):
            return inspect_files(source)


def dimension(space, text, start=77, width=18, y=-5):
    dim = space.add_linear_dim(base=(0, 20), p1=(start, y), p2=(start + width, y), text=text)
    dim.render()
    dim.dimension.dxf.actual_measurement = width
    return dim.dimension


class CandidateTests(unittest.TestCase):
    def setUp(self):
        self.doc = ezdxf.new(units=4)
        self.model = self.doc.modelspace()

    def test_model_three_reverse_order_offset_and_no_process_assumption(self):
        outer, bore, holes = end(self.model, 3, -20)
        candidate = read(self.doc)['flangeCandidate']
        self.assertAlmostEqual(candidate.pop('pitchDiameter'), 150)
        self.assertEqual(candidate, {
            'insertPath': [], 'outerHandle': outer.dxf.handle, 'boreHandle': bore.dxf.handle,
            'outerDiameter': 200, 'boreDiameter': 100, 'holeDiameter': 18,
            'holes': [{'handle': holes[index].dxf.handle, 'angleDegrees': angle}
                      for index, angle in [(2, 100), (1, 220), (0, 340)]],
        })

    def test_nested_scaled_rotated_local_geometry_and_repeated_instances(self):
        block = self.doc.blocks.new('part', base_point=(31, 45))
        end(block)
        parent = self.doc.blocks.new('assembly')
        child = parent.add_blockref('part', (9, 15), dxfattribs={'xscale': 3, 'yscale': 3, 'rotation': 33})
        ref = self.model.add_blockref('assembly', (-5, 13), dxfattribs={'rotation': 15})
        candidate = read(self.doc)['flangeCandidate']
        self.assertEqual(candidate['insertPath'], [ref.dxf.handle, child.dxf.handle])
        self.assertEqual(candidate['pitchDiameter'], 150)
        self.assertEqual([hole['angleDegrees'] for hole in candidate['holes']], [0, 90, 180, 270])
        self.model.add_blockref('assembly', (0, 0))
        self.assertNotIn('flangeCandidate', read(self.doc))

    def test_center_layer_requires_one_exact_pitch_circle(self):
        end(self.model)
        self.doc.layers.add('CENTER', linetype='CENTER')
        pitch = self.model.add_circle((11, -5), 75, dxfattribs={'layer': 'CENTER'})
        self.assertEqual(read(self.doc)['flangeCandidate']['pitchDiameter'], 150)
        for key, value in [('center', (11.001, -5)), ('radius', 75.01), ('linetype', 'CONTINUOUS')]:
            with self.subTest(key=key):
                old = getattr(pitch.dxf, key)
                setattr(pitch.dxf, key, value)
                self.assertNotIn('flangeCandidate', read(self.doc))
                setattr(pitch.dxf, key, old)
        self.model.add_circle((11, -5), 75, dxfattribs={'layer': 'CENTER'})
        self.assertNotIn('flangeCandidate', read(self.doc))

    def test_invalid_holes_and_touching_boundaries(self):
        for options in [dict(count=2), dict(count=0), dict(count=30), dict(radius=25),
                        dict(pitch=59), dict(pitch=92), dict(count=6, pitch=30, radius=15, bore=5)]:
            with self.subTest(options=options):
                doc = ezdxf.new(units=4)
                end(doc.modelspace(), **options)
                self.assertIsNone(flange_candidate(doc, {}))

    def test_irregular_nonplanar_hidden_or_complex_geometry(self):
        for change in [
            lambda m, b, h: b.dxf.set('center', (11.001, -5)),
            lambda m, b, h: h.dxf.set('center', (11, 70)),
            lambda m, b, h: h.dxf.set('center', (86, -5, 1)),
            lambda m, b, h: h.dxf.set('center', (11 + 75 * cos(.1), -5 + 75 * sin(.1))),
            lambda m, b, h: h.dxf.set('radius', 9.001),
            lambda m, b, h: h.dxf.set('extrusion', (0, 0, -1)),
            lambda m, b, h: h.dxf.set('invisible', 1),
            lambda m, b, h: h.dxf.set('linetype', 'DASHED'),
            lambda m, b, h: m.add_circle(h.dxf.center, 14),
            lambda m, b, h: m.add_circle(b.dxf.center, 70),
            lambda m, b, h: m.add_arc((20, 30), 10, 10, 20),
            lambda m, b, h: m.add_line((0, 0), (11, -5)),
            lambda m, b, h: m.add_lwpolyline([(0, 0), (5, 2), (7, 0)]),
            lambda m, b, h: end(m),
        ]:
            with self.subTest(change=change):
                doc = ezdxf.new(units=4)
                model = doc.modelspace()
                _, bore, holes = end(model)
                change(model, bore, holes[0])
                self.assertIsNone(flange_candidate(doc, {}))

    def test_second_pitch_group(self):
        end(self.model)
        for x, y in [(0, 60), (0, -60), (60, 0), (-60, 0)]:
            self.model.add_circle((11 + x, -5 + y), 3)
        self.assertNotIn('flangeCandidate', read(self.doc))

    def test_unsafe_insert_and_cancelled_transform(self):
        block = self.doc.blocks.new('part')
        end(block)
        parent = self.doc.blocks.new('parent')
        child = parent.add_blockref('part', (0, 0))
        ref = self.model.add_blockref('parent', (0, 0))
        for key, value in [('xscale', -1), ('yscale', 2), ('invisible', 1), ('extrusion', (1, 0, 0))]:
            with self.subTest(key=key):
                old = getattr(child.dxf, key)
                setattr(child.dxf, key, value)
                if key.endswith('scale'):
                    setattr(ref.dxf, key, 1 / value)
                self.assertIsNone(flange_candidate(self.doc, {}))
                setattr(child.dxf, key, old)
                setattr(ref.dxf, key, old)
        XClip(ref).set_block_clipping_path([(0, 0), (20, 20)])
        self.assertIsNone(flange_candidate(self.doc, {}))

    def test_nts_in_paper_text_or_instance_attribute(self):
        block = self.doc.blocks.new('part')
        end(block)
        ref = self.model.add_blockref('part', (0, 0))
        note = self.doc.layout().add_mtext('比例 1:2')
        self.assertIn('flangeCandidate', read(self.doc))
        for text in ['NTS', 'N.T.S.', 'Not to scale', '未 按 比 例', '非比例', '不按比例绘制']:
            note.text = text
            self.assertNotIn('flangeCandidate', read(self.doc))
        note.text = '1:1'
        ref.add_attrib('SCALE', 'NTS')
        self.assertNotIn('flangeCandidate', read(self.doc))

    def test_units_incomplete_and_optional_failure(self):
        end(self.model)
        for units in [0, 1, 6]:
            self.doc.units = units
            self.assertNotIn('flangeCandidate', read(self.doc))
        self.doc.units = 4
        for flag in [{'incomplete': True}, {'viewMatchesIncomplete': True}, {'titleEvidence': {'incomplete': True}}]:
            self.assertIsNone(flange_candidate(self.doc, flag))
        with patch('cad_flange_candidate.flange_candidate', side_effect=ValueError):
            report = read(self.doc)
        self.assertNotIn('flangeCandidate', report)
        for key, value in precision_review(self.doc).items():
            self.assertEqual(report[key], value)

    def test_only_full_matching_diameter_labels_at_correct_centers(self):
        end(self.model)
        dimension(self.model, 'PCD Ø150', -64, 150)
        dimension(self.model, '4×Ø18.0')
        for label in ['3×Ø18', '4×Ø19', '4×Ø18 ±0.1', 'A4×Ø18', '4×Ø18\n备注']:
            dimension(self.model, label)
        dimension(self.model, 'PCD Ø149', -64, 150)
        dimension(self.model, 'PCD Ø150', -64, 150, y=-4)
        dimension(self.model, '4×Ø18', start=78)
        dimension(self.model, '4×Ø18', start=76, width=20)
        dimension(self.model, '4×Ø18').dxf.discard('actual_measurement')
        dimension(self.model, '4×Ø18').dxf.actual_measurement = 17
        result = read(self.doc)
        rows = result['dimensions']
        self.assertEqual([row['labels'][0]['value'] for row in rows[:2]], [150, 18])
        self.assertEqual([row['status'] for row in rows[:2]], ['一致', '一致'])
        for row in rows[2:]:
            self.assertNotEqual(row['status'], '一致', row)
            self.assertIsNone(row['labels'][0]['value'])
        self.assertEqual(result['conflictCount'], 1)

        dimension(self.model, '4×Ø18 深6')
        with_depth = read(self.doc)
        self.assertNotIn('flangeCandidate', with_depth)
        self.assertEqual(with_depth['dimensions'], precision_review(self.doc)['dimensions'])
        self.assertEqual(with_depth['conflictCount'], 1)

    def test_label_requires_candidate_same_space_and_unscaled_measurement(self):
        block = self.doc.blocks.new('part')
        end(block)
        dim = dimension(block, '4×Ø18')
        ref = self.model.add_blockref('part', (0, 0))
        dimension(self.model, '4×Ø18')
        self.assertEqual([r['status'] for r in read(self.doc)['dimensions']], ['一致', '待核'])
        ref.dxf.xscale = ref.dxf.yscale = 2
        self.assertEqual([r['status'] for r in read(self.doc)['dimensions']], ['待核', '待核'])
        ref.dxf.xscale = ref.dxf.yscale = 1
        override = dim.override()
        override['dimlfac'] = 2
        override.commit()
        self.assertEqual(read(self.doc)['dimensions'][0]['status'], '待核')
        self.model.add_text('NTS')
        dimension(self.model, 'PCD Ø150', -64, 150)
        result = read(self.doc)
        self.assertNotIn('flangeCandidate', result)
        self.assertEqual(result['dimensions'][-1]['status'], '待核')

    @unittest.skipUnless(tool('dxf2dwg') and tool('dwgread'), '需要 LibreDWG')
    def test_scaled_dwg_round_trip(self):
        doc = ezdxf.new('R2000', units=4)
        block = doc.blocks.new('piece', base_point=(31, 45))
        end(block, 5, 17)
        ref = doc.modelspace().add_blockref('piece', (100, -25),
                                            dxfattribs={'xscale': 3, 'yscale': 3, 'rotation': 36})
        with TemporaryDirectory() as tmp, patch.dict(os.environ, HALV_CAD_DWGREAD=tool('dwgread')):
            source = Path(tmp) / 'test.dxf'
            dwg = source.with_suffix('.dwg')
            doc.saveas(source)
            run(tool('dxf2dwg'), '--as', 'r2000', '-o', str(dwg), str(source))
            candidate = inspect_files(dwg)['flangeCandidate']
        self.assertEqual(candidate['insertPath'], [ref.dxf.handle])
        self.assertEqual(candidate['outerDiameter'], 200)
        self.assertAlmostEqual(candidate['pitchDiameter'], 150)
        self.assertEqual([hole['angleDegrees'] for hole in candidate['holes']], [17, 89, 161, 233, 305])

    @unittest.skipUnless(SAMPLE.is_file() and tool('dwgread'), '需要本机四孔端视 DWG 与 LibreDWG')
    def test_local_four_hole_dwg(self):
        with patch.dict(os.environ, HALV_CAD_DWGREAD=tool('dwgread')):
            report = inspect_files(SAMPLE)
        self.assertEqual(len(report['dimensions']), 4)
        self.assertEqual(report['conflictCount'], 0)
        self.assertEqual([row['status'] for row in report['dimensions']], ['一致'] * 4)
        self.assertEqual([row['labels'][0]['value'] for row in report['dimensions']], [200, 100, 150, 18])
        self.assertEqual(report['flangeCandidate'], {
            'insertPath': [], 'outerHandle': '35', 'boreHandle': '36',
            'outerDiameter': 200, 'boreDiameter': 100, 'pitchDiameter': 150, 'holeDiameter': 18,
            'holes': [{'handle': handle, 'angleDegrees': index * 90}
                      for index, handle in enumerate(['37', '38', '39', '3A'])],
        })


if __name__ == '__main__':
    unittest.main()
