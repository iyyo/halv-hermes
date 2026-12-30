"""跨块 LEADER 的几何唯一性、文字归属及 LibreDWG 回读。"""

from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import ezdxf
from ezdxf.enums import TextEntityAlignment
from ezdxf.xclip import XClip

from cad_dwg_precision import precision_review
from cad_precision_callouts import scan_callouts
from deliver_drawing import read_dwg, run
from test_cad_section import tool


class CalloutTests(unittest.TestCase):
    def setUp(self):
        self.doc = ezdxf.new('R2000', setup=True)
        self.model = self.doc.modelspace()
        self.face = self.doc.blocks.new('face', base_point=(10, 20))
        self.circle = self.face.add_circle((45, 20), 4)
        self.parent = self.doc.blocks.new('assembly')
        self.child = self.parent.add_blockref('face', (0, 0))
        self.root = self.model.add_blockref('assembly', (100, 50))
        self.path = [self.root.dxf.handle, self.child.dxf.handle]
        self.leader = self.model.add_leader([(139, 50), (150, 60), (155, 60)])

    def rows(self):
        return precision_review(self.doc)['callouts']

    def model_row(self, text=None):
        row = {'insertPath': [], 'leaderHandle': self.leader.dxf.handle,
               'sourceCircle': {'insertPath': self.path, 'handle': self.circle.dxf.handle}}
        if text is not None:
            row['textHandle'] = text.dxf.handle
        return row

    def text(self, value='8 THRU', point=(155, 60)):
        return self.model.add_text(value, height=2.5).set_placement(point)

    def test_model_and_repeated_ancestor_keep_instance_paths(self):
        self.face.add_circle((45, 40), 4)
        self.face.add_circle((45, 20), 8)
        note = self.parent.add_mtext('通孔', dxfattribs={'insert': (55, 10), 'char_height': 2.5})
        arrow = self.parent.add_leader([(39, 0), (50, 10), (55, 10)])
        second = self.model.add_blockref('assembly', (200, 50))
        expected = [self.model_row()]
        for ref in (self.root, second):
            expected.append({'insertPath': [ref.dxf.handle], 'leaderHandle': arrow.dxf.handle,
                             'textHandle': note.dxf.handle, 'sourceCircle': {
                                 'insertPath': [ref.dxf.handle, self.child.dxf.handle],
                                 'handle': self.circle.dxf.handle}})
        self.assertEqual(self.rows(), expected)

    def test_only_first_vertex_and_straight_visible_leader(self):
        for points in [[(135, 50), (139, 50)], [(139.001, 50), (155, 60)],
                       [(139, 50), (139, 50), (150, 60)], [(139, 50, 1), (155, 60)]]:
            self.leader.set_vertices(points)
            self.assertEqual(self.rows(), [])
        self.leader.set_vertices([(139, 50), (155, 60)])
        self.leader.dxf.path_type = 1
        self.assertEqual(self.rows(), [])
        self.leader.dxf.path_type = 0
        self.leader.dxf.invisible = 1
        self.assertEqual(self.rows(), [])

    def test_direct_sibling_and_tangent_circles_block_unique_hit(self):
        direct = self.model.add_circle((143, 50), 4)
        self.assertEqual(self.rows(), [])
        self.model.delete_entity(direct)
        self.assertEqual(self.rows(), [self.model_row()])
        other = self.doc.blocks.new('other')
        other.add_leader([(139, 50), (160, 60)])
        self.model.add_blockref('other', (0, 0))
        self.assertEqual(self.rows(), [self.model_row()])
        other.add_circle((139, 54), 4)
        self.assertEqual(self.rows(), [])

    def test_hidden_clipped_and_dashed_candidates_never_supply_geometry(self):
        layer = self.doc.layers.add('hidden')
        layer.off()
        for entity in (self.root, self.child, self.circle, self.leader):
            entity.dxf.layer = 'hidden'
            self.assertEqual(self.rows(), [])
            entity.dxf.layer = '0'
        self.circle.dxf.linetype = 'DASHED'
        self.assertEqual(self.rows(), [])
        self.circle.dxf.linetype = 'CONTINUOUS'
        clip = XClip(self.child)
        clip.set_block_clipping_path([(-1, -1), (1, 1)])
        self.assertEqual(self.rows(), [])
        clip.disable_clipping()
        self.assertEqual(self.rows(), [self.model_row()])

    def test_coincident_hidden_clipped_and_transformed_copies_still_block(self):
        duplicate = self.model.add_blockref('assembly', (100, 50))
        self.assertEqual(self.rows(), [])
        duplicate.dxf.invisible = 1
        self.assertEqual(self.rows(), [])
        duplicate.dxf.invisible = 0
        XClip(duplicate).set_block_clipping_path([(0, 0), (1, 1)])
        self.assertEqual(self.rows(), [])
        self.model.delete_entity(duplicate)
        other = self.doc.blocks.new('ellipse')
        other.add_circle((0, 0), 2)
        self.model.add_blockref('ellipse', (135, 50), dxfattribs={'xscale': 2})
        self.assertEqual(self.rows(), [])

    def test_z_translation_requires_leader_and_text_on_the_target_plane(self):
        text = self.text()
        self.root.dxf.insert = (100, 50, 7)
        self.assertEqual(self.rows(), [])
        self.leader.translate(0, 0, 7)
        self.assertEqual(self.rows(), [self.model_row()])
        text.translate(0, 0, 7)
        self.assertEqual(self.rows(), [self.model_row(text)])
        self.leader.dxf.annotation_handle = text.dxf.handle
        text.translate(0, 0, -7)
        self.assertEqual(self.rows(), [self.model_row()])

    def test_cancelled_rotations_do_not_make_a_translation(self):
        self.root.dxf.rotation = 90
        self.child.dxf.rotation = -90
        self.assertEqual(self.rows(), [])

    def test_explicit_reference_wins_and_invalid_reference_never_falls_back(self):
        self.text()
        explicit = self.model.add_mtext('M8', dxfattribs={'insert': (200, 80), 'char_height': 3})
        self.leader.dxf.annotation_handle = explicit.dxf.handle
        self.assertEqual(self.rows(), [self.model_row(explicit)])
        explicit.dxf.invisible = 1
        self.assertEqual(self.rows(), [self.model_row()])
        foreign = self.face.add_text('M6', height=2).set_placement((155, 60))
        for handle in (foreign.dxf.handle, self.circle.dxf.handle, 'FFFFFF'):
            self.leader.dxf.annotation_handle = handle
            self.assertEqual(self.rows(), [self.model_row()])

    def test_unreferenced_text_requires_unique_actual_anchor(self):
        self.text(point=(157, 60))
        self.assertEqual(self.rows(), [self.model_row()])
        text = self.model.add_text('Ø8', height=2.5)
        text.set_placement((155, 61), align=TextEntityAlignment.MIDDLE_RIGHT)
        text.dxf.insert = (0, 0)
        self.assertEqual(self.rows(), [self.model_row(text)])
        self.model.add_mtext('M8', dxfattribs={'insert': (155, 60), 'char_height': 2.5})
        self.assertEqual(self.rows(), [self.model_row()])

    def test_title_fields_never_attach_even_when_referenced(self):
        for label in ('图号：RX-07', '版次 B', 'DWG NO. 35', 'Revision: C', 'TITLE BLOCK', '审核：王'):
            text = self.text(label)
            self.leader.dxf.annotation_handle = '0'
            self.assertEqual(self.rows(), [self.model_row()])
            self.leader.dxf.annotation_handle = text.dxf.handle
            self.assertEqual(self.rows(), [self.model_row()])
            self.model.delete_entity(text)
        self.leader.dxf.annotation_handle = '0'
        text = self.text('R5')
        self.assertEqual(self.rows(), [self.model_row(text)])

    def test_limits_and_partial_paths_raise_instead_of_claiming_uniqueness(self):
        self.text()
        inserts = precision_review(self.doc)['inserts']
        with self.assertRaises(ValueError):
            scan_callouts(self.doc, inserts[:-1])
        for limit in ('MAX_INSERTS', 'MAX_ENTITIES', 'MAX_LEADERS', 'MAX_VERTICES',
                      'MAX_CIRCLE_INSTANCES', 'MAX_TEXTS'):
            with self.subTest(limit=limit), patch('cad_precision_callouts.' + limit, 0):
                with self.assertRaisesRegex(ValueError, '超限'):
                    scan_callouts(self.doc, inserts)
                self.assertTrue(precision_review(self.doc)['viewMatchesIncomplete'])

    @unittest.skipUnless(tool('dxf2dwg') and tool('dwgread'), '需要 LibreDWG')
    def test_libredwg_model_and_ancestor_roundtrip(self):
        explicit = self.model.add_mtext('8 THRU', dxfattribs={'insert': (165, 60), 'char_height': 2.5})
        self.leader.dxf.annotation_handle = explicit.dxf.handle
        self.text('nearby')
        arrow = self.parent.add_leader([(31, 0), (20, 10), (15, 10)])
        note = self.parent.add_text('M8', height=2.5).set_placement((15, 10))
        with TemporaryDirectory() as temp:
            dxf = Path(temp) / 'source.dxf'
            dwg = Path(temp) / 'source.dwg'
            self.doc.saveas(dxf)
            run(tool('dxf2dwg'), '--as', 'r2000', '-o', str(dwg), str(dxf))
            restored = read_dwg(tool('dwgread'), dwg, Path(temp) / 'restored.dxf')
        self.assertEqual(precision_review(restored)['callouts'], [
            self.model_row(explicit),
            {'insertPath': self.path[:1], 'leaderHandle': arrow.dxf.handle, 'textHandle': note.dxf.handle,
             'sourceCircle': {'insertPath': self.path, 'handle': self.circle.dxf.handle}},
        ])


if __name__ == '__main__':
    unittest.main()
