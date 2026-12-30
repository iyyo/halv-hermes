"""Editable diameter callouts represented by native linear dimensions."""

import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from cad_section import dimension_label
from deliver_drawing import build_dxf, read_drawing, verify_readback
from cad_readback import dimension_readings, prepare_readback


def drawing() -> dict:
    return {'entities': [
        {'type': 'diameter_dimension', 'id': 'outer-diameter', 'layer': 'DIMENSIONS', 'targetId': 'rim',
         'center': [0, 0], 'start': [-80, 0], 'end': [80, 0], 'base': [0, -105], 'angle': 0, 'expected': 160},
        {'type': 'circle', 'id': 'rim', 'layer': 'OUTLINE', 'center': [0, 0], 'radius': 80},
    ]}


class DiameterTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.dxf = self.root / 'source' / 'drawing.dxf'

    def build(self, request: dict):
        (self.root / 'input.json').write_text(json.dumps(request), encoding='utf-8')
        with patch('deliver_drawing.cad_symbol_font_path', return_value=Path('STXIHEI.TTF')):
            return build_dxf(self.root, self.dxf, Path('simhei.ttf'))

    def test_builds_editable_diameter_and_reads_it_back(self):
        source = self.build(drawing())
        restored = read_drawing(self.dxf)
        dimension = next(item for item in restored.modelspace().query('DIMENSION'))
        self.assertAlmostEqual(dimension.get_measurement(), 160)
        self.assertEqual(dimension_label(dimension)[:2], ('<>', 'Ø<>'))
        self.assertEqual(dimension_label(dimension)[2], ('Ø160',))
        self.assertAlmostEqual(dimension.dxf.actual_measurement, 160)
        verify_readback(source, restored)
        items = prepare_readback(self.root)
        self.assertEqual(dimension_readings(items, restored)[0]['value'], 160)

    def test_rejects_unbalanced_diameter_or_wrong_editable_prefix(self):
        for change in ({'center': [1, 0]}, {'start': [-70, 0]}, {'targetId': 'missing'}):
            request = drawing()
            request['entities'][0].update(change)
            with self.subTest(change=change), self.assertRaises(ValueError):
                self.build(request)
        self.build(drawing())
        restored = read_drawing(self.dxf)
        dimension = next(item for item in restored.modelspace().query('DIMENSION'))
        dimension.dxf.text = '160'
        with self.assertRaisesRegex(ValueError, 'diameter'):
            dimension_readings([drawing()['entities'][0]], restored)


if __name__ == '__main__':
    unittest.main()
