"""Identity, precision and completeness of native DWG dimension observations."""

import hashlib
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import ezdxf

from cad_readback import dimension_readings, prepare_readback, write_readback
from deliver_drawing import build_dxf, main, read_drawing
from test_cad_group_taper import group_taper
from test_cad_raised_face import bored_flange
from test_cad_section import tool
from test_cad_stem import machining, mirrored


def repeated():
    # All five projections measure 10. Each pair differs in just one binding property.
    base = {'type': 'linear_dimension', 'layer': 'DIMENSIONS', 'expected': 10,
            'start': [2, 3], 'end': [12, 13], 'base': [2, 18], 'angle': 0}
    return [
        {**base, 'id': 'first'},
        {**base, 'id': 'offset', 'base': [9, 22]},
        {**base, 'id': 'vertical', 'angle': 90},
        {**base, 'id': 'layer', 'layer': 'SECOND'},
        {**base, 'id': 'origin', 'start': [2, 1]},
    ]


def restored(items):
    doc = ezdxf.new('R2000', units=4)
    actual = {}
    for item in items:
        dim = doc.modelspace().add_linear_dim(
            base=item['base'], p1=item['end'], p2=item['start'], angle=item['angle'],
            dxfattribs={'layer': item['layer']},
        )
        dim.render()
        actual[item['id']] = dim.dimension
    return doc, actual


class ReadbackTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.dwg = self.root / 'sample.dwg'
        self.dxf = self.root / 'source' / 'drawing.dxf'
        self.report = self.root / 'readback.json'

    def build(self, request):
        (self.root / 'input.json').write_text(json.dumps(request), encoding='utf-8')
        with patch('deliver_drawing.cad_symbol_font_path', return_value=Path('STXIHEI.TTF')):
            return build_dxf(self.root, self.dxf, Path('simhei.ttf'))

    def convert(self):
        argv = ['deliver_drawing.py', str(self.root), 'convert', '--name', 'sample',
                '--converter', tool('dxf2dwg') or 'dxf2dwg', '--reader', tool('dwgread') or 'dwgread']
        with patch('sys.argv', argv), patch('deliver_drawing.autocad_2019_console', return_value=None):
            main()

    def test_equal_values_reordered_and_reversed_extension_origins(self):
        items = repeated()
        doc, actual = restored(reversed(items))
        items[2]['angle'] = -270
        readings = dimension_readings(items, doc)
        self.assertEqual([row['dimensionId'] for row in readings], [item['id'] for item in items])
        for row in readings:
            dim = actual[row['dimensionId']]
            self.assertEqual(row['handle'], dim.dxf.handle)
            self.assertAlmostEqual(row['value'], 10)
            self.assertEqual(row['anchor'], list(dim.dxf.text_midpoint)[:2])

    def test_no_fallback_on_mismatch_ambiguity_duplicate_or_truncation(self):
        items = repeated()
        doc, _ = restored(items)
        for changes in [{'id': ''}, {'id': 'offset'}, {'base': [2, 19]}, {'angle': 45},
                        {'layer': 'WRONG'}, {'end': [12, 17]}, {'base': [2, 22]}]:
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                dimension_readings([{**items[0], **changes}, *items[1:]], doc)
        with self.assertRaisesRegex(ValueError, 'Missing'):
            dimension_readings(items[:-1], doc)
        truncated, _ = restored(items[:-1])
        with self.assertRaisesRegex(ValueError, 'Missing'):
            dimension_readings(items, truncated)
        ambiguous, _ = restored([items[0], *items[:-1]])
        with self.assertRaisesRegex(ValueError, 'found 2'):
            dimension_readings(items, ambiguous)

    def test_invalid_or_reused_hex_handles_and_missing_anchor_fail(self):
        items = repeated()
        doc, actual = restored(items)
        dim = actual['offset']
        handle = dim.dxf.handle
        for bad in ['00', 'G1', 'A' * 17, '0' + actual['first'].dxf.handle.lower()]:
            dim.dxf.handle = bad
            with self.subTest(handle=bad), self.assertRaises(ValueError):
                dimension_readings(items, doc)
        dim.dxf.handle = handle
        dim.dxf.discard('text_midpoint')
        with self.assertRaisesRegex(ValueError, 'anchor'):
            dimension_readings(items, doc)

    def test_full_file_hash_and_raw_measurement_survive_json(self):
        # More than one hash buffer. Only the DWG geometry has the unrounded value.
        data = b'AC1032' + bytes(range(256)) * 4096 + b'final bytes'
        self.dwg.write_bytes(data)
        item = {**repeated()[0], 'id': '轴径', 'start': [0, 0], 'end': [6.81234567891, 0],
                'expected': 6.81234568}
        doc, actual = restored([item])
        dim = actual['轴径']
        dim.dxf.actual_measurement = 6.812345679
        dim.dxf.text_midpoint = (7.87654321098, 1.00000001234)
        write_readback(self.dwg, doc, [item])
        self.assertEqual(json.loads(self.report.read_text(encoding='utf-8')), {
            'schemaVersion': 1,
            'dwgSha256': hashlib.sha256(data).hexdigest(),
            'dimensions': [{'dimensionId': '轴径', 'handle': dim.dxf.handle, 'value': 6.81234567891,
                            'anchor': [7.87654321098, 1.00000001234]}],
        })

    def test_failed_retry_drops_previous_report_and_rejects_missing_geometry(self):
        doc = self.build(machining())
        self.report.write_text('{}', encoding='utf-8')
        doc.modelspace().delete_entity(doc.modelspace().query('DIMENSION')[-1])
        doc.saveas(self.root / 'readback.dxf')
        with patch('deliver_drawing.run'), self.assertRaisesRegex(ValueError, 'DIMENSION'):
            self.convert()
        self.assertFalse(self.report.exists())

    def test_generic_drawings_and_text_do_not_supply_readings(self):
        text = {'type': 'text', 'text': 'M8×1.25', 'height': 2, 'insert': [0, 0]}
        doc = self.build({'entities': [text]})
        doc.saveas(self.root / 'readback.dxf')
        with patch('deliver_drawing.run'):
            self.convert()
        self.assertFalse(self.report.exists())
        request = machining()
        request['entities'] = [text]
        doc = self.build(request)
        self.assertEqual(dimension_readings(prepare_readback(self.root), doc), [])

    @unittest.skipUnless(tool('dxf2dwg') and tool('dwgread'), 'Requires LibreDWG')
    def test_convert_links_real_dwg_handles_and_preserves_all_measurements(self):
        for request in [machining(tip=2.125), mirrored(), bored_flange(), group_taper(), group_taper(True, ratio=10)]:
            with self.subTest(part=request.get('stem', 'flange')):
                self.build(request)
                self.convert()
                report = json.loads(self.report.read_text(encoding='utf-8'))
                self.assertEqual(report['schemaVersion'], 1)
                self.assertEqual(report['dwgSha256'], hashlib.sha256(self.dwg.read_bytes()).hexdigest())
                restored_doc = read_drawing(self.root / 'readback.dxf')
                native = {dim.dxf.handle: dim for dim in restored_doc.modelspace().query('DIMENSION')}
                expected = {e['id']: e for e in request['entities'] if e['type'] == 'linear_dimension'}
                self.assertEqual(len(report['dimensions']), len(expected))
                for row in report['dimensions']:
                    dim = native.pop(row['handle'])
                    item = expected.pop(row['dimensionId'])
                    self.assertEqual(row['value'], dim.get_measurement())
                    self.assertAlmostEqual(row['value'], item['expected'], places=8)
                    self.assertEqual(row['anchor'], list(dim.dxf.text_midpoint)[:2])
                self.assertFalse(native)
                self.assertFalse(expected)
                self.dwg.unlink()
                (self.root / 'readback.dxf').unlink()


if __name__ == '__main__':
    unittest.main()
