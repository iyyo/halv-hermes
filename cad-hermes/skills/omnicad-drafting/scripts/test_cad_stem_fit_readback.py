"""Verify shaft diameter text against the requested version, not only its source DXF."""

import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from cad_readback import dimension_readings, prepare_readback, read_drawing
from cad_section import dimension_label
from deliver_drawing import build_dxf, main
from test_cad_section import tool
from test_cad_stem import profile


def version(grade: str | None) -> dict:
    request = profile()
    segment = request['stem']['recipe']['segments'][1]
    if grade is None:
        del segment['designation']
    else:
        segment['designation'] = grade
    return request


class StemFitReadbackTests(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.dxf = self.root / 'source' / 'drawing.dxf'

    def request(self, data):
        (self.root / 'input.json').write_text(json.dumps(data), encoding='utf-8')

    def build(self, data):
        self.request(data)
        with patch('deliver_drawing.cad_symbol_font_path', return_value=Path('STXIHEI.TTF')):
            build_dxf(self.root, self.dxf, Path('simhei.ttf'))
        return read_drawing(self.dxf)

    def convert(self):
        argv = ['deliver_drawing.py', str(self.root), 'convert', '--name', 'fit',
                '--converter', tool('dxf2dwg'), '--reader', tool('dwgread')]
        with patch('sys.argv', argv), patch('deliver_drawing.autocad_2019_console', return_value=None):
            main()

    def test_reject_stale_post_block_and_literal_override_independently(self):
        self.build(version('h7'))
        items = prepare_readback(self.root)
        for change in ('post', 'block', 'literal', 'extra', 'missing'):
            doc = read_drawing(self.dxf)
            dim = doc.modelspace().query('DIMENSION')[3]
            block = dim.get_geometry_block()
            text = block.query('MTEXT')[0]
            if change == 'post':
                style = dim.override()
                style['dimpost'] = 'Ø<> k6'
                style.commit()
            elif change == 'block':
                text.text = 'Ø40 k6'
            elif change == 'literal':
                dim.dxf.text = 'Ø40 h7'
            elif change == 'extra':
                block.add_text('Ø40 k6')
            else:
                block.delete_entity(text)
            with self.subTest(change=change), self.assertRaisesRegex(ValueError, 'segment-fit-diameter'):
                dimension_readings(items, doc)

    def test_same_size_different_fits_bind_to_each_segment(self):
        data = version('js10')
        data['stem']['recipe']['segments'][0].update(diameter=40, designation='h7')
        data['entities'][1].update(start=[25, -20], end=[25, 20], expected=40)
        doc = self.build(data)
        dimension_readings(prepare_readback(self.root)[::-1], doc)
        data['stem']['recipe']['segments'][0]['designation'] = 'js10'
        self.request(data)
        with self.assertRaisesRegex(ValueError, 'segment-1-diameter'):
            dimension_readings(prepare_readback(self.root), doc)

    @unittest.skipUnless(tool('dxf2dwg') and tool('dwgread'), 'Requires LibreDWG')
    def test_real_dwg_fit_change_and_removal_reject_stale_source(self):
        for grade, label in [('k6', 'Ø40 k6'), ('h7', 'Ø40 h7'), (None, 'Ø40')]:
            with self.subTest(grade=grade):
                self.build(version(grade))
                self.convert()
                report = self.root / 'readback.json'
                rows = json.loads(report.read_text(encoding='utf-8'))['dimensions']
                row = next(r for r in rows if r['dimensionId'] == 'segment-fit-diameter')
                doc = read_drawing(self.root / 'readback.dxf')
                self.assertEqual(dimension_label(doc.entitydb[row['handle']])[2], (label,))
                self.assertEqual(row['value'], 40)
                (self.root / 'fit.dwg').unlink()
                (self.root / 'readback.dxf').unlink()
        # Simulate a retry that picked up the previous DXF. DXF and DWG agree with each other.
        self.build(version('k6'))
        for grade in ('h7', None):
            self.request(version(grade))
            with self.subTest(stale=grade), self.assertRaisesRegex(ValueError, 'segment-fit-diameter'):
                self.convert()
            self.assertFalse(report.exists())
            (self.root / 'fit.dwg').unlink()
            (self.root / 'readback.dxf').unlink()


if __name__ == '__main__':
    unittest.main()
