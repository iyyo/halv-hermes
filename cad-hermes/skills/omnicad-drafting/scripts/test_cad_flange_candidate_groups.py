"""外图端视多组孔候选、跨组净距及严格标注复核。"""

from math import cos, radians, sin
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import ezdxf

from cad_dwg_precision import inspect_files
from cad_flange_candidate import flange_candidate
from deliver_drawing import converter_input, run
from test_cad_flange_candidate import dimension, end, read
from test_cad_section import tool


def ring(space, pitch=60, radius=3, count=4, start=0):
    holes = []
    for index in range(count):
        angle = radians(start - index * 360 / count)
        holes.append(space.add_circle((11 + pitch * cos(angle), -5 + pitch * sin(angle)), radius))
    return holes


def auxiliary(space, radius):
    return space.add_circle((11, -5), radius, dxfattribs={'layer': 'CENTER'})


class GroupCandidateTests(unittest.TestCase):
    def setUp(self):
        self.doc = ezdxf.new('R2000', units=4, setup='linetypes')
        self.doc.layers.add('CENTER', linetype='CENTER')
        self.model = self.doc.modelspace()

    def assert_rejected(self):
        result = read(self.doc)
        self.assertNotIn('flangeCandidate', result)
        self.assertNotIn('flangeGroups', result)

    def test_old_single_group_and_new_field_are_exclusive(self):
        end(self.model)
        single = read(self.doc)
        self.assertIn('flangeCandidate', single)
        self.assertNotIn('verifiedSelection', single['flangeCandidate'])
        self.assertNotIn('flangeGroups', single)
        holes = ring(self.model)
        self.assertIsNone(flange_candidate(self.doc, {}))
        result = read(self.doc)
        self.assertNotIn('flangeCandidate', result)
        self.assertEqual(result['flangeGroups'], {
            **single['flangeCandidate'],
            'additionalGroups': [{
                'pitchDiameter': 120, 'holeDiameter': 6,
                'holes': [{'handle': holes[index].dxf.handle, 'angleDegrees': angle}
                          for index, angle in [(0, 0), (3, 90), (2, 180), (1, 270)]],
            }],
        })

    def test_descending_pcd_and_independent_center_circles(self):
        ring(self.model, 42, 2, 3, 15)
        ring(self.model, 81, 5, 5)
        end(self.model, bore=20, pitch=63, radius=4)
        for radius in [None, 42, 81, 63]:
            if radius:
                auxiliary(self.model, radius)
            result = read(self.doc)['flangeGroups']
            groups = [result, *result['additionalGroups']]
            for group in groups:
                self.assertNotIn('verifiedSelection', group)
            self.assertEqual([item['pitchDiameter'] for item in groups], [162, 126, 84])
            self.assertEqual([len(item['holes']) for item in groups], [5, 4, 3])
            self.assertEqual([hole['angleDegrees'] for hole in groups[-1]['holes']], [15, 135, 255])
        auxiliary(self.model, 63)
        self.assert_rejected()

    def test_unmatched_or_misplaced_center_circle(self):
        end(self.model)
        ring(self.model)
        extra = auxiliary(self.model, 59)
        self.assert_rejected()
        extra.dxf.radius = 60
        extra.dxf.center = (11.01, -5)
        self.assert_rejected()
        extra.dxf.center = (11, -5)
        extra.dxf.linetype = 'CONTINUOUS'
        self.assert_rejected()

    def test_maximum_eight_groups(self):
        end(self.model, bore=10, pitch=90, radius=2)
        for index in range(7):
            ring(self.model, 20 + index * 10, 2, 3)
        self.assertEqual(len(read(self.doc)['flangeGroups']['additionalGroups']), 7)
        ring(self.model, 85, 2, 3)
        self.assert_rejected()

    def test_mixed_center_layers_and_direction_note_do_not_fall_back_to_single(self):
        end(self.model)
        ring(self.model)
        auxiliary(self.model, 75)
        self.doc.layers.add('CENTERLINE', linetype='CENTER')
        other = auxiliary(self.model, 60)
        other.dxf.layer = 'CENTERLINE'
        self.assert_rejected()
        other.dxf.layer = 'CENTER'
        self.model.add_text('G2 首孔 90°（+X 起算）顺时针排孔')
        self.assert_rejected()

    def test_contact_between_two_secondary_groups(self):
        end(self.model, bore=15)
        ring(self.model, 45, 5, 4)
        ring(self.model, 37, 3, 3)
        self.assert_rejected()

    def test_invalid_second_ring(self):
        end(self.model)
        for options in [dict(count=2), dict(pitch=75.0001, start=45), dict(pitch=53),
                        dict(pitch=97), dict(pitch=63), dict(pitch=65), dict(pitch=75)]:
            with self.subTest(options=options):
                group = ring(self.model, **options)
                self.assert_rejected()
                for item in group:
                    self.model.delete_entity(item)

    def test_staggered_rings_check_actual_hole_clearance(self):
        end(self.model)
        ring(self.model, 70, 8, 4, 45)
        self.assertIn('flangeGroups', read(self.doc))

    def test_mixed_layer_unknown_geometry_and_nonuniform_ring(self):
        end(self.model)
        holes = ring(self.model)
        self.doc.layers.add('OTHER')
        for hole in holes:
            hole.dxf.layer = 'OTHER'
        self.assert_rejected()
        for hole in holes:
            hole.dxf.layer = '0'
        holes[0].dxf.radius = 3.01
        self.assert_rejected()
        holes[0].dxf.radius = 3
        holes[0].dxf.center = (11 + 60 * cos(.02), -5 + 60 * sin(.02))
        self.assert_rejected()
        holes[0].dxf.center = (71, -5)
        self.model.add_arc((60, -5), 2, 0, 90)
        self.assert_rejected()

    def test_same_diameter_and_count_require_correct_local_endpoints(self):
        end(self.model, radius=3)
        ring(self.model)
        dimension(self.model, '4×Ø6', 83, 6)
        dimension(self.model, '4×Ø6', 68, 6)
        dimension(self.model, 'PCD Ø150', -64, 150)
        dimension(self.model, 'PCD Ø120', -49, 120)
        dimension(self.model, 'PCD Ø120', -48, 120)
        dimension(self.model, '4×Ø6', 72, 6)
        dimension(self.model, '5×Ø6', 68, 6)
        rows = read(self.doc)['dimensions']
        self.assertEqual([row['status'] for row in rows], ['一致'] * 4 + ['待核'] * 3)
        self.assertEqual([row['labels'][0]['value'] for row in rows], [6, 6, 150, 120, None, None, None])

    def test_no_borrowing_count_or_diameter_from_another_ring(self):
        end(self.model)
        ring(self.model, count=3)
        dimension(self.model, '3×Ø6', 68, 6)
        dimension(self.model, '4×Ø6', 68, 6)
        dimension(self.model, '4×Ø18', 62, 18)
        dimension(self.model, '3×Ø6', 83, 6)
        rows = read(self.doc)['dimensions']
        self.assertEqual([row['status'] for row in rows], ['一致', '待核', '待核', '待核'])

    def test_block_local_values_no_scaled_label_confirmation_or_instance_mixing(self):
        block = self.doc.blocks.new('part', base_point=(11, -5))
        end(block)
        ring(block)
        dimension(block, '4×Ø6', 68, 6)
        ref = self.model.add_blockref('part', (2, 8), dxfattribs={'rotation': 30, 'xscale': 2, 'yscale': 2})
        result = read(self.doc)
        self.assertEqual(result['flangeGroups']['insertPath'], [ref.dxf.handle])
        self.assertEqual(result['flangeGroups']['additionalGroups'][0]['pitchDiameter'], 120)
        self.assertEqual(result['dimensions'][0]['status'], '待核')
        self.model.add_blockref('part', (0, 0))
        self.assert_rejected()

    @unittest.skipUnless(tool('dxf2dwg') and tool('dwgread'), '需要 LibreDWG')
    def test_dwg_round_trip_with_vertical_secondary_pcd(self):
        end(self.model)
        ring(self.model, count=3)
        auxiliary(self.model, 75)
        auxiliary(self.model, 60)
        dimension(self.model, '4×Ø18')
        dimension(self.model, 'PCD Ø150', -64, 150)
        dimension(self.model, '3×Ø6', 68, 6)
        dim = self.model.add_linear_dim(base=(-110, 0), p1=(11, -65), p2=(11, 55), angle=90, text='PCD Ø120')
        dim.render()
        dim.dimension.dxf.actual_measurement = 120
        with TemporaryDirectory() as tmp, patch.dict(os.environ, HALV_CAD_DWGREAD=tool('dwgread')):
            source = Path(tmp) / 'groups.dxf'
            dwg = source.with_suffix('.dwg')
            self.doc.saveas(source)
            run(tool('dxf2dwg'), '--as', 'r2000', '-o', str(dwg), str(converter_input(source)))
            result = inspect_files(dwg)
        self.assertNotIn('flangeCandidate', result)
        self.assertEqual(result['flangeGroups']['pitchDiameter'], 150)
        self.assertEqual(result['flangeGroups']['additionalGroups'][0]['pitchDiameter'], 120)
        self.assertEqual([row['status'] for row in result['dimensions']], ['一致'] * 4)


if __name__ == '__main__':
    unittest.main()
