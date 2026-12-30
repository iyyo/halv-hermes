"""新会话仅凭原 DWG 复读首孔方向示意，拒绝受损或混入其他轮廓的图。"""

import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from ezdxf.lldxf.const import DIM_ANGULAR_3P

from cad_dwg_precision import inspect_files, precision_review
from cad_flange_candidate import flange_candidate
from deliver_drawing import read_drawing, read_dwg
from test_cad_section import tool


FOLDER = Path(__file__).resolve().parents[3] / '.codex/HALV-CAD-Y8kTeC'
SAMPLES = list(FOLDER.glob('*.dwg'))
READER = tool('dwgread')


@unittest.skipUnless(SAMPLES and READER, '需要新会话复读样图和 LibreDWG')
class FlangeDirectionTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.sample, = SAMPLES
        temp = TemporaryDirectory()
        cls.addClassCleanup(temp.cleanup)
        cls.readback = Path(temp.name) / 'readback.dxf'
        read_dwg(READER, cls.sample, cls.readback)

    def test_reopen_dwg_without_session_or_manifest(self):
        with patch.dict(os.environ, HALV_CAD_DWGREAD=READER):
            result = inspect_files(self.sample)
        self.assertIn('flangeCandidate', result)
        candidate = result['flangeCandidate']
        self.assertEqual(candidate['insertPath'], [])
        self.assertEqual(candidate['holeDiameter'], 20)
        self.assertEqual(candidate['verifiedSelection'], {'firstHandle': '38', 'direction': 'clockwise'})
        self.assertEqual([hole['angleDegrees'] for hole in candidate['holes']], [0, 90, 180, 270])
        self.assertEqual(result['conflictCount'], 0)
        self.assertEqual([row['status'] for row in result['dimensions']], ['一致'] * 5)
        self.assertCountEqual([row['labels'][0]['value'] for row in result['dimensions']], [200, 100, 150, 20, 90])

    def test_candidate_before_mutation(self):
        doc = read_drawing(self.readback)
        self.assertIsNotNone(flange_candidate(doc, precision_review(doc)))

    def test_direction_note_alone_cannot_override_written_order(self):
        doc = read_drawing(self.readback)
        note, = doc.modelspace().query('TEXT')
        note.dxf.text = note.dxf.text.replace('顺时针', '逆时针')
        candidate = flange_candidate(doc, precision_review(doc))
        self.assertNotIn('verifiedSelection', candidate or {})

    def assert_rejected(self, doc):
        self.assertIsNone(flange_candidate(doc, precision_review(doc)))

    def test_reference_ray_endpoint_changed_without_changing_angle(self):
        doc = read_drawing(self.readback)
        reference, = [line for line in doc.modelspace().query('LINE') if line.dxf.end.x > 1]
        reference.dxf.end += (1, 0, 0)
        self.assert_rejected(doc)

    def test_additional_line_on_dimension_layer(self):
        doc = read_drawing(self.readback)
        doc.modelspace().add_line((0, 206), (-30, 206), dxfattribs={'layer': 'DIMENSIONS'})
        self.assert_rejected(doc)

    def test_hidden_ray(self):
        for handle in ('7D', '7E'):
            with self.subTest(handle=handle):
                doc = read_drawing(self.readback)
                ray = doc.entitydb[handle]
                self.assertEqual(ray.dxftype(), 'LINE')
                ray.dxf.invisible = 1
                self.assert_rejected(doc)

    def test_rendered_angle_disagrees_with_native_dimension(self):
        doc = read_drawing(self.readback)
        angle, = [dim for dim in doc.modelspace().query('DIMENSION') if dim.dimtype == DIM_ANGULAR_3P]
        label, = angle.get_geometry_block().query('MTEXT')
        self.assertEqual(label.plain_text(), '90°')
        label.text = '91°'
        self.assert_rejected(doc)

    def test_first_hole_note_points_to_another_existing_hole(self):
        doc = read_drawing(self.readback)
        note, = [text for text in doc.modelspace().query('TEXT') if '首孔' in text.plain_text()]
        self.assertIn('90°', note.dxf.text)
        note.dxf.text = note.dxf.text.replace('90°', '180°')
        self.assert_rejected(doc)


if __name__ == '__main__':
    unittest.main()
