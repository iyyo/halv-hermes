"""明确的加工矛盾应阻断重建，普通通孔和尺寸说明仍可作为候选。"""

import unittest

import ezdxf

from cad_flange_candidate import _unsafe
from test_cad_flange_candidate import end, read
from test_cad_flange_candidate_groups import ring


class UnsafeNoteTests(unittest.TestCase):
    def test_contradictory_model_notes_block_both_candidate_types(self):
        notes = [
            '4x BLIND HOLES DEPTH 10', 'Blind hole', '4x M18 TAP', '4×Ø18 深10', '4x CBORE',
            '非通孔', '未钻穿', '4X Ø18 10 DEEP', 'NOT THRU', 'NON-THROUGH', '4×Ø18 ↧ 10',
            '钻深：10', '螺 纹 孔', '攻牙', '4×M12×1.5-6H', '４ＸＭ１８', 'M8', '1/4-20 UNC',
            'TAPPED HOLES', 'THREAD 1/2', 'G1/4', 'NPT', 'C/BORE', "C'SINK", 'CSK', '⌴ Ø24', '⌵90°',
            'Ø18 BLIND', 'TAPERED PIN HOLES', '4XM18X1.5', '钻孔不钻透',
        ]
        for index, note in enumerate(notes):
            with self.subTest(note=note):
                doc = ezdxf.new(units=4)
                space = doc.modelspace()
                end(space)
                if index % 2:
                    ring(space)
                    space.add_mtext(note)
                else:
                    space.add_text(note)
                self.assertTrue(_unsafe(note))
                report = read(doc)
                self.assertNotIn('flangeCandidate', report)
                self.assertNotIn('flangeGroups', report)

    def test_paper_attribute_and_native_dimension_notes(self):
        for source in ('paper', 'attribute', 'dimension'):
            with self.subTest(source=source):
                doc = ezdxf.new(units=4)
                space = doc.modelspace()
                if source == 'attribute':
                    block = doc.blocks.new('PART')
                    end(block)
                    space.add_blockref('PART', (0, 0)).add_attrib('NOTE', '4×M10')
                else:
                    end(space)
                    if source == 'paper':
                        doc.layout().add_mtext('4X TAPPED')
                    else:
                        dim = space.add_linear_dim(base=(0, 20), p1=(77, -5), p2=(95, -5), text='Ø18 深 10')
                        dim.render()
                self.assertNotIn('flangeCandidate', read(doc))

    def test_plain_through_holes_and_drawing_metadata(self):
        doc = ezdxf.new(units=4)
        end(doc.modelspace())
        for note in ('4×Ø18 通孔', '4X Ø18 THRU', 'PCD Ø150', 'THROUGH HOLES', '单位 mm',
                     'MATERIAL: ASTM A105', 'DWG NO. FM123', 'BLIND FLANGE', '150-BLIND-RF'):
            self.assertFalse(_unsafe(note), note)
            doc.modelspace().add_text(note)
        self.assertIn('flangeCandidate', read(doc))
