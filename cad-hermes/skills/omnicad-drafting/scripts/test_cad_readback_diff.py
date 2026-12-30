"""Exercise conversion failures with independent DWG readings and changed geometry."""

import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import ezdxf

from cad_readback_diff import write_failure_diff
from deliver_drawing import build_dxf, main, read_dwg
from test_cad_flange_groups import sample
from test_cad_section import tool


def drawing(holes):
    doc = ezdxf.new('R2000', units=4)
    for x, y, radius in holes:
        doc.modelspace().add_circle((x, y), radius, dxfattribs={'layer': 'HOLES'})
    return doc


class ReadbackDiffTests(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.path = self.root / 'readback-diff.json'
        self.argv = ['deliver_drawing.py', str(self.root), 'convert', '--name', 'sample',
                     '--converter', tool('dxf2dwg') or 'dxf2dwg', '--reader', tool('dwgread') or 'dwgread']

    def rows(self):
        return json.loads(self.path.read_text(encoding='utf-8'))

    def convert(self):
        with patch('sys.argv', self.argv), patch('deliver_drawing.autocad_2019_console', return_value=None):
            main()

    @unittest.skipUnless(tool('dxf2dwg') and tool('dwgread'), 'Requires LibreDWG')
    def test_real_dwg_missing_hole_changed_diameter_and_successful_retry(self):
        (self.root / 'input.json').write_text(json.dumps(sample()), encoding='utf-8')
        with patch('deliver_drawing.cad_symbol_font_path', return_value=Path('STXIHEI.TTF')):
            build_dxf(self.root, self.root / 'source' / 'drawing.dxf', Path('simhei.ttf'))

        def changed_reading(*args):
            doc = read_dwg(*args)
            space = doc.modelspace()
            holes = space.query('CIRCLE[layer=="HOLES"]')
            space.delete_entity(holes[2])
            holes[0].dxf.radius = 7
            return doc

        with patch('deliver_drawing.read_dwg', changed_reading), self.assertRaisesRegex(
                ValueError, 'DWG conversion changed geometry, layer or placement: CIRCLE'):
            self.convert()
        self.assertEqual(self.rows(), [
            dict(label='法兰孔数量', expected=4, actual=3, unit='个'),
            dict(label='法兰孔 1 直径', expected=12, actual=14, unit='mm'),
        ])
        self.assertFalse((self.root / 'readback.json').exists())
        for name in ('sample.dwg', 'readback.dxf'):
            (self.root / name).unlink()
        self.convert()
        self.assertTrue((self.root / 'readback.json').exists())
        self.assertFalse(self.path.exists())

    def test_reader_error_replaces_previous_diff_with_empty_array(self):
        (self.root / 'input.json').write_text('{}', encoding='utf-8')
        (self.root / 'source').mkdir()
        drawing([(0, 0, 9)]).saveas(self.root / 'source' / 'drawing.dxf')
        self.path.write_text('[{}]', encoding='utf-8')
        with patch('deliver_drawing.run'), patch('deliver_drawing.read_dwg', side_effect=ValueError('broken')), \
                self.assertRaisesRegex(ValueError, 'broken'):
            self.convert()
        self.assertEqual(self.rows(), [])

    def test_reordered_moved_and_ambiguous_holes(self):
        source = drawing([(75, 0, 9), (0, 75, 9)])
        write_failure_diff(self.path, source, drawing([(0, 75, 9), (74, 2, 9)]))
        self.assertEqual(self.rows(), [
            dict(label='法兰孔 1 圆心 X 坐标', expected=75, actual=74, unit='mm'),
            dict(label='法兰孔 1 圆心 Y 坐标', expected=0, actual=2, unit='mm'),
        ])
        for holes in [[(0, 75, 9), (0, 75, 9)], [(0, 75, 9), (-75, 0, 9)],
                      [(0, 74, 9), (74, 0, 9)], [(0, 75, 9), (75, 0, 9)]]:
            write_failure_diff(self.path, source, drawing(holes))
            self.assertEqual(self.rows(), [])

    def test_limit_and_incompatible_units(self):
        source = drawing([(x, 0, 9) for x in range(0, 500, 20)])
        restored = drawing([(x, 0, 10) for x in range(0, 500, 20)])
        write_failure_diff(self.path, source, restored)
        self.assertEqual(len(self.rows()), 20)
        restored.units = 1
        write_failure_diff(self.path, source, restored)
        self.assertEqual(self.rows(), [])

    def test_finish_requires_unique_matching_location(self):
        source, restored = drawing([]), drawing([])
        attrs = dict(layer='DIMENSIONS', insert=(1, 2))
        source.modelspace().add_text('Ra 1.6', dxfattribs=attrs)
        restored.modelspace().add_text('Ra 3.2', dxfattribs=attrs)
        write_failure_diff(self.path, source, restored)
        self.assertEqual(self.rows(), [
            dict(label='表面粗糙度 Ra（标注 1）', expected=1.6, actual=3.2, unit='μm'),
        ])
        restored.modelspace().add_text('Ra 0.8', dxfattribs=attrs)
        write_failure_diff(self.path, source, restored)
        self.assertEqual(self.rows(), [dict(label='文字数量', expected=1, actual=2, unit='个')])


if __name__ == '__main__':
    unittest.main()
