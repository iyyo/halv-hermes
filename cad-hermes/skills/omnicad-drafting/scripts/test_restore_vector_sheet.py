"""Preserve AutoCAD's required layer for the overall paper-space viewport."""

from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import ezdxf

from restore_vector_sheet import _sideways_title_block, restore


class RestoreViewportTests(unittest.TestCase):
    def test_outlined_sheet_rotates_model_and_layout_together(self):
        frame = [(10, 10), (190, 10), (190, 270), (10, 270), (10, 10)]
        grid = [[(40, 10), (40, 130)], *[[(10, y), (40, y)] for y in (50, 90, 130)]]
        vectors = [([frame, *grid], False, 0.5)]
        with tempfile.TemporaryDirectory() as folder:
            source = Path(folder) / 'source.pdf'
            target = Path(folder) / 'restored.dxf'
            source.write_bytes(b'outlined sheet')
            with patch('restore_vector_sheet.read_sheet', return_value=(vectors, [], 200, 300)):
                restore(source, target)
            doc = ezdxf.readfile(target)
            sheet = doc.layouts.get('SOURCE_SHEET')
            self.assertAlmostEqual(sheet.dxf.paper_width, 300 * 25.4 / 72)
            self.assertAlmostEqual(sheet.dxf.paper_height, 200 * 25.4 / 72)
            for space in (sheet, doc.modelspace()):
                outline = space.query('LWPOLYLINE')[0]
                self.assertAlmostEqual(outline[0][0], 290 * 25.4 / 72)
                self.assertAlmostEqual(outline[0][1], 10 * 25.4 / 72)

    def test_ambiguous_frames_keep_source_orientation(self):
        frame = [(10, 10), (190, 10), (190, 270), (10, 270), (10, 10)]
        box = [[(40, 10), (40, 130)], [(10, 130), (40, 130)]]
        self.assertFalse(_sideways_title_block([([frame, *box], False, 0.5)], 200, 300))
        grid = box + [[(10, y), (40, y)] for y in (50, 90)]
        self.assertFalse(_sideways_title_block([([frame, *grid], False, 0.5)], 200, 280))

    def test_overall_paperspace_viewport_uses_layer_zero(self):
        with tempfile.TemporaryDirectory() as folder:
            source = Path(folder) / 'source.pdf'
            target = Path(folder) / 'restored.dxf'
            source.write_bytes(b'test vector source')
            vectors = [([[(0, 0), (100, 100)]], False, 0.5)]
            with patch('restore_vector_sheet.read_sheet', return_value=(vectors, [], 300, 200)):
                restore(source, target)
            document = ezdxf.readfile(target)
            viewport = document.layouts.get('SOURCE_SHEET').query('VIEWPORT')[0]
            self.assertEqual(viewport.dxf.id, 1)
            self.assertEqual(viewport.dxf.layer, '0')
            self.assertGreater(len(document.modelspace()), 0)


if __name__ == '__main__':
    unittest.main()
