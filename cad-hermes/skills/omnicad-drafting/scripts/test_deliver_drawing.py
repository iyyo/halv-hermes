"""Check Unicode text measurement after an R2000 DXF readback."""

import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import ezdxf
from ezdxf.enums import TextEntityAlignment

from deliver_drawing import main, read_drawing, sheet_bounds, verify_readback


class DrawingReadbackTests(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)
        self.root = Path(self.folder.name)
        (self.root / 'input.json').write_text(
            json.dumps({'sheet': {'bounds': [0, 0, 297, 210]}}), encoding='utf-8',
        )
        self.doc = ezdxf.new('R2000', units=4)
        self.doc.modelspace().add_text('矩形安装板', dxfattribs={
            'insert': (226, 32), 'height': 6,
        })
        self.path = self.root / 'readback.dxf'

    def save_and_read(self):
        self.doc.saveas(self.path)
        return read_drawing(self.path)

    def test_chinese_title_fits_sheet_after_readback(self):
        restored = self.save_and_read()
        self.assertEqual(restored.modelspace().query('TEXT')[0].dxf.text, '矩形安装板')
        self.assertEqual(sheet_bounds(restored, self.root), (0, 0, 297, 210))
        verify_readback(self.doc, restored)

    def test_dimension_block_text_decodes_unicode_and_keeps_cad_symbols(self):
        block = self.doc.blocks.new('DIMENSION_LABEL')
        block.add_text('孔径 %%c10 Φ10', dxfattribs={'height': 3})
        restored = self.save_and_read()
        self.assertEqual(restored.blocks['DIMENSION_LABEL'][0].dxf.text, '孔径 %%c10 Φ10')

    def test_real_sheet_overflow_remains_an_error(self):
        self.doc.modelspace().add_line((290, 40), (310, 40))
        with self.assertRaisesRegex(ValueError, 'exceeds the declared sheet bounds'):
            sheet_bounds(self.save_and_read(), self.root)

    def test_centered_text_checks_anchor_and_alignment_after_baseline_recalculation(self):
        text = self.doc.modelspace().add_text('A', dxfattribs={'height': 4})
        text.set_placement((38, 14), align=TextEntityAlignment.MIDDLE_CENTER)
        restored = self.save_and_read()
        letter = restored.modelspace().query('TEXT')[-1]
        letter.dxf.insert = (36.5, 12)
        verify_readback(self.doc, restored)
        letter.dxf.align_point = (39, 14)
        with self.assertRaisesRegex(ValueError, 'placement: TEXT'):
            verify_readback(self.doc, restored)
        letter.set_placement((38, 14), align=TextEntityAlignment.LEFT)
        with self.assertRaisesRegex(ValueError, 'placement: TEXT'):
            verify_readback(self.doc, restored)

    def test_changed_text_remains_an_error(self):
        restored = self.save_and_read()
        restored.modelspace().query('TEXT')[0].dxf.text = '安装板'
        with self.assertRaisesRegex(ValueError, 'changed geometry, layer or placement: TEXT'):
            verify_readback(self.doc, restored)

    def test_equivalent_unicode_layer_encodings_compare_equal(self):
        self.doc.layers.new('轮廓')
        self.doc.modelspace().add_circle((20, 20), 5, dxfattribs={'layer': '轮廓'})
        restored = self.save_and_read()
        restored.modelspace().query('CIRCLE')[0].dxf.layer = r'\U+8f6e\U+5ed3'
        verify_readback(self.doc, restored)

    def test_conversion_uses_installed_2019_engine_before_readback(self):
        source = self.root / 'source' / 'drawing.dxf'
        source.parent.mkdir()
        self.doc.saveas(source)
        self.doc.saveas(self.path)
        console = Path('C:/AutoCAD 2019/accoreconsole.exe')
        argv = ['deliver_drawing.py', str(self.root), 'convert', '--name', '安装板',
                '--converter', 'dxf2dwg', '--reader', 'dwgread']
        with patch('sys.argv', argv), \
                patch('deliver_drawing.autocad_2019_console', return_value=console), \
                patch('deliver_drawing.convert_native') as native, \
                patch('deliver_drawing.run') as run:
            main()
        native.assert_called_once_with(console, source, self.root / '安装板.dwg')
        run.assert_called_once_with('dwgread', '-O', 'DXF', '-o', str(self.path),
                                    str(self.root / '安装板.dwg'))

    @unittest.skipUnless(os.name == 'nt', 'Rendering requires the installed Windows CAD fonts')
    def test_pdf_uses_declared_millimetre_sheet_size(self):
        from pypdf import PdfReader

        self.save_and_read()
        with patch('sys.argv', ['deliver_drawing.py', str(self.root), 'render', '--name', 'preview']):
            main()
        page = PdfReader(self.root / 'preview.pdf').pages[0]
        self.assertAlmostEqual(float(page.mediabox.width), 297 / 25.4 * 72, places=5)
        self.assertAlmostEqual(float(page.mediabox.height), 210 / 25.4 * 72, places=5)


if __name__ == '__main__':
    unittest.main()
