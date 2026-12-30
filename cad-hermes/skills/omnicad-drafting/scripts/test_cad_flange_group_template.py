"""项目双层多组端视图复读。先验证原图，再对同一份回读图逐项篡改。"""

import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from cad_dwg_precision import inspect_files, precision_review
from cad_flange_candidate import flange_candidate
from cad_flange_group_template import valid_group_template
from deliver_drawing import read_drawing, read_dwg
from test_cad_flange_candidate import end, read
from test_cad_flange_candidate_groups import ring
from test_cad_section import tool

import ezdxf


SAMPLE = Path(__file__).resolve().parents[3] / '.codex/HALV-CAD-4DFjJw/法兰端视图-2组12孔.dwg'
READER = tool('dwgread')


class MixedLayerTests(unittest.TestCase):
    def test_layer_names_alone_are_not_a_template(self):
        doc = ezdxf.new(units=4)
        model = doc.modelspace()
        for layer in ['HOLES', 'HOLES_EXTRA']:
            doc.layers.add(layer)
        _, _, primary = end(model)
        for item in primary:
            item.dxf.layer = 'HOLES'
        for item in ring(model):
            item.dxf.layer = 'HOLES_EXTRA'
        result = read(doc)
        self.assertNotIn('flangeCandidate', result)
        self.assertNotIn('flangeGroups', result)


@unittest.skipUnless(SAMPLE.is_file() and READER, '需要本机两组十二孔端视图及 LibreDWG')
class GroupTemplateTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        temp = TemporaryDirectory()
        cls.addClassCleanup(temp.cleanup)
        cls.readback = Path(temp.name) / 'project.dxf'
        read_dwg(READER, SAMPLE, cls.readback)

    def assert_rejected(self, doc):
        self.assertIsNone(flange_candidate(doc, precision_review(doc), include_groups=True))

    def test_reopen_without_feature_sheet(self):
        with patch.dict(os.environ, HALV_CAD_DWGREAD=READER):
            result = inspect_files(SAMPLE)
        self.assertNotIn('flangeCandidate', result)
        primary = result['flangeGroups']
        extra, = primary['additionalGroups']
        self.assertEqual(primary['insertPath'], [])
        self.assertEqual((primary['outerDiameter'], primary['boreDiameter']), (240, 80))
        self.assertEqual((primary['pitchDiameter'], primary['holeDiameter']), (180, 18))
        self.assertEqual((extra['pitchDiameter'], extra['holeDiameter']), (120, 10))
        self.assertEqual([item['angleDegrees'] for item in primary['holes']], list(range(0, 360, 90)))
        self.assertEqual([item['angleDegrees'] for item in extra['holes']], list(range(0, 360, 45)))
        self.assertNotIn('sourceOrder', primary)
        for group, direction in [(primary, 'clockwise'), (extra, 'counterclockwise')]:
            self.assertEqual(group['verifiedSelection'], {
                'firstHandle': group['holes'][0]['handle'], 'direction': direction,
            })
        self.assertEqual(result['conflictCount'], 0)
        self.assertEqual([item['status'] for item in result['dimensions']], ['一致'] * 6)
        self.assertEqual([item['labels'][0]['value'] for item in result['dimensions']], [240, 80, 180, 18, 120, 10])

    def test_last_group_failure_leaves_no_partial_selection(self):
        doc = read_drawing(self.readback)
        report = precision_review(doc)
        candidate = flange_candidate(doc, report, include_groups=True)
        groups = [candidate, *candidate['additionalGroups']]
        for group in groups:
            del group['verifiedSelection']
        doc.entitydb['A8'].dxf.invisible = 1
        self.assertFalse(valid_group_template(doc, candidate, report))
        for group in groups:
            self.assertNotIn('verifiedSelection', group)

    def test_incorrect_group_notes(self):
        for handle, original, replacement in [
            ('87', 'G1', 'G2'), ('87', '4 孔', '8 孔'), ('87', '180', '120'), ('87', '顺时针', '逆时针'),
            ('A7', 'G2', 'G3'), ('A7', '8×', '4×'), ('A7', '通孔', '销孔'), ('A7', 'Ø10', 'Ø18'),
            ('A8', 'Ø120', 'Ø180'), ('A8', '0°', '45°'), ('A8', '逆时针', '顺时针'), ('A8', '均布', '均布 REF'),
        ]:
            with self.subTest(handle=handle, original=original):
                doc = read_drawing(self.readback)
                data = doc.entitydb[handle].dxf
                self.assertIn(original, data.text)
                data.text = data.text.replace(original, replacement)
                self.assert_rejected(doc)

    def test_shifted_missing_hidden_or_duplicate_line(self):
        for handle in ['87', 'A7', 'A8']:
            with self.subTest(handle=handle):
                doc = read_drawing(self.readback)
                note = doc.entitydb[handle]
                note.dxf.insert += (0, .1, 0)
                self.assert_rejected(doc)
                note.dxf.insert -= (0, .1, 0)
                note.dxf.invisible = 1
                self.assert_rejected(doc)
                note.dxf.invisible = 0
                doc.modelspace().add_entity(note.copy())
                self.assert_rejected(doc)
                doc = read_drawing(self.readback)
                doc.modelspace().delete_entity(doc.entitydb[handle])
                self.assert_rejected(doc)

    def test_wrong_layer_height_or_orientation(self):
        for handle, key, value in [
            ('39', 'layer', 'HOLES'), ('3B', 'layer', 'HOLES_EXTRA'), ('7F', 'layer', 'HOLES'),
            ('A7', 'layer', 'DIMENSIONS'), ('87', 'height', 6), ('A8', 'rotation', 180),
            ('89', 'layer', 'NOTES'), ('98', 'invisible', 1), ('A9', 'linetype', 'CONTINUOUS'),
        ]:
            with self.subTest(handle=handle, key=key):
                doc = read_drawing(self.readback)
                setattr(doc.entitydb[handle].dxf, key, value)
                self.assert_rejected(doc)

    def test_swapped_hole_order_and_unknown_rays(self):
        doc = read_drawing(self.readback)
        a, b = doc.entitydb['80'].dxf, doc.entitydb['86'].dxf
        a.center, b.center = b.center, a.center
        self.assert_rejected(doc)
        doc = read_drawing(self.readback)
        doc.modelspace().add_line((0, 206), (30, 206), dxfattribs={'layer': 'DIMENSIONS'})
        self.assert_rejected(doc)

    def test_both_pitch_circles_required(self):
        for handle in ['88', 'A9']:
            with self.subTest(handle=handle):
                doc = read_drawing(self.readback)
                circle = doc.entitydb[handle]
                circle.dxf.radius += 1
                self.assert_rejected(doc)
                doc.modelspace().delete_entity(circle)
                self.assert_rejected(doc)

    def test_displaced_or_overridden_dimensions(self):
        for handle in ['61', '70', '89', '98']:
            with self.subTest(handle=handle):
                doc = read_drawing(self.readback)
                data = doc.entitydb[handle].dxf
                data.defpoint2 += (1, 0, 0)
                data.defpoint3 += (1, 0, 0)
                self.assert_rejected(doc)
                doc = read_drawing(self.readback)
                doc.entitydb[handle].dxf.defpoint += (1, 1, 0)
                self.assert_rejected(doc)
                doc = read_drawing(self.readback)
                dim = doc.entitydb[handle]
                dim.dxf.text = 'PCD Ø180'
                self.assert_rejected(doc)
                dim.dxf.text = '<>'
                label, = dim.get_geometry_block().query('MTEXT')
                label.text = 'PCD Ø181'
                self.assert_rejected(doc)


if __name__ == '__main__':
    unittest.main()
