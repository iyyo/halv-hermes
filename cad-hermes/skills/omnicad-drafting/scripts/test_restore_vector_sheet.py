"""Preserve AutoCAD's required layer for the overall paper-space viewport."""

from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import ezdxf

from restore_vector_sheet import restore


class RestoreViewportTests(unittest.TestCase):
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
