"""Three-point angle generation and independent countersink section checks."""

import json
import math
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from ezdxf.lldxf.const import DIM_ANGULAR_3P

from cad_countersink import check_countersinks
from cad_readback import dimension_readings
from cad_section import dimension_label
from deliver_drawing import build_dxf, main, read_drawing, verify_readback
from test_cad_countersink import flange
from test_cad_section import tool


def native_flange(back: bool = False) -> dict:
    request = flange(back)
    request['entities'][0]['id'] = 'countersink-note'
    if back:
        center = [50, -140 - 7 * math.tan(math.radians(48.75))]
        start, end, base = [57, -140], [43, -140], [50, -132]
    else:
        center = [-50, -145.6]
        start, end, base = [-56.4, -152], [-43.6, -152], [-50, -160]
    request['entities'].append({
        'type': 'angular_dimension', 'layer': 'DIMENSIONS', 'id': 'countersink-angle-dimension',
        'center': center, 'start': start, 'end': end, 'base': base,
        'height': 2.8, 'expected': 82.5 if back else 90,
    })
    return request


class AngularTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.dxf = self.root / 'source' / 'drawing.dxf'

    def build(self, request: dict):
        (self.root / 'input.json').write_text(json.dumps(request), encoding='utf-8')
        with patch('deliver_drawing.cad_symbol_font_path', return_value=Path('STXIHEI.TTF')):
            return build_dxf(self.root, self.dxf, Path('simhei.ttf'))

    def test_even_front_and_odd_back_keep_note_and_four_editable_dimensions(self):
        for back in (False, True):
            with self.subTest(back=back):
                request = native_flange(back)
                source = self.build(request)
                saved = read_drawing(self.dxf)
                verify_readback(source, saved)
                check_countersinks(request, saved)
                dimensions = [item for item in request['entities'] if item['type'].endswith('_dimension')]
                rows = dimension_readings(dimensions, saved)
                self.assertEqual(len(rows), 4)
                row = next(row for row in rows if row['dimensionId'] == 'countersink-angle-dimension')
                angle = saved.entitydb[row['handle']]
                self.assertEqual(angle.dimtype, DIM_ANGULAR_3P)
                self.assertAlmostEqual(row['value'], 82.5 if back else 90)
                self.assertAlmostEqual(angle.dxf.actual_measurement, math.radians(row['value']))
                self.assertEqual(angle.override().get('dimtxt'), 2.8)
                self.assertEqual(dimension_label(angle)[:3], ('<>', '<>', ('82.5°' if back else '90°',)))
                note = saved.modelspace().query('TEXT')[0]
                self.assertEqual(note.dxf.insert, (-28, -194, 0))
                self.assertEqual(note.dxf.text, request['entities'][0]['text'])

    def test_autocad_regeneration_moves_definition_point_along_same_arc(self):
        request = native_flange()
        source = self.build(request)
        restored = read_drawing(self.dxf)
        dim = restored.modelspace()[-1]
        center = dim.dxf.defpoint4
        offset = (dim.dxf.defpoint - center).rotate_deg(-15)
        dim.dxf.defpoint = center + offset
        verify_readback(source, restored)
        check_countersinks(request, restored)
        for invalid in (center - offset, center + offset * 1.01):
            dim.dxf.defpoint = invalid
            with self.assertRaisesRegex(ValueError, 'DIMENSION'):
                verify_readback(source, restored)
            with self.assertRaises(ValueError):
                check_countersinks(request, restored)

    def test_pdf_source_decodes_degree_escape_in_dimension_block(self):
        source = self.build(native_flange())
        block = source.modelspace()[-1].get_geometry_block()
        block.query('MTEXT')[0].text = r'90\U+00B0'
        source.saveas(self.dxf)
        restored = read_drawing(self.dxf)
        text = restored.modelspace()[-1].get_geometry_block().query('MTEXT')[0]
        self.assertEqual(text.text, '90°')

    def test_angular_precision_and_wrap_across_zero(self):
        degrees = 82.12345678
        slope = math.tan(math.radians(degrees / 2))
        item = dict(type='angular_dimension', center=[0, 0], base=[30, 1], height=3,
                    start=[10, -10 * slope], end=[10, 10 * slope], expected=degrees)
        source = self.build({'entities': [item]})
        dim = source.modelspace()[0]
        self.assertEqual(dim.override().get('dimadec'), 8)
        self.assertEqual(dimension_label(dim)[2], ('82.12345678°',))
        verify_readback(source, read_drawing(self.dxf))

    def test_rejects_invalid_angle_parameters_and_wrong_section_binding(self):
        for change in ({'base': [-50, -140]}, {'base': [-49, -160]}, {'height': 0},
                       {'expected': 45}, {'center': [-56.4, -152]}, {'layer': 'NOTES'},
                       {'start': [-43.6, -152], 'end': [-56.4, -152]},
                       {'start': [-55, -150.6], 'end': [-45, -150.6]}):
            request = native_flange()
            request['entities'][-1].update(change)
            with self.subTest(change=change), self.assertRaises(ValueError):
                self.build(request)
        request = native_flange()
        for key in ('center', 'start', 'end', 'base'):
            request['entities'][-1][key][0] += 100
        with self.assertRaisesRegex(ValueError, 'A-A'):
            self.build(request)

    def test_incomplete_new_pair_cannot_be_treated_as_legacy(self):
        for index in (0, -1):
            request = native_flange()
            request['entities'].pop(index)
            with self.subTest(index=index), self.assertRaisesRegex(ValueError, 'countersink-'):
                self.build(request)

    def test_detects_altered_vertex_cache_label_and_linetype(self):
        request = native_flange(True)
        source = self.build(request)
        for field, value in [('defpoint4', (50, -149)), ('actual_measurement', 82.5),
                             ('text', '82.5°'), ('linetype', 'DASHED')]:
            restored = read_drawing(self.dxf)
            dim = next(dim for dim in restored.modelspace().query('DIMENSION') if dim.dimtype == DIM_ANGULAR_3P)
            dim.dxf.set(field, value)
            with self.subTest(field=field), self.assertRaisesRegex(ValueError, 'DIMENSION'):
                verify_readback(source, restored)
            with self.assertRaises(ValueError):
                check_countersinks(request, restored)

    def test_rejects_angular_style_changes_even_with_original_display_text(self):
        request = native_flange(True)
        source = self.build(request)
        for key, value in [('dimtxt', 1.5), ('dimadec', 0), ('dimazin', 0), ('dimaunit', 3)]:
            restored = read_drawing(self.dxf)
            dim = restored.modelspace()[-1]
            style = dim.override()
            style[key] = value
            style.commit()
            with self.subTest(key=key), self.assertRaisesRegex(ValueError, 'DIMENSION'):
                verify_readback(source, restored)
            with self.assertRaises(ValueError):
                check_countersinks(request, restored)

    @unittest.skipUnless(tool('dxf2dwg') and tool('dwgread'), 'Requires LibreDWG')
    def test_libredwg_round_trip_reports_degrees(self):
        self.build(native_flange(True))
        args = ['deliver_drawing.py', str(self.root), 'convert', '--name', 'angle',
                '--converter', tool('dxf2dwg'), '--reader', tool('dwgread')]
        with patch('sys.argv', args), patch('deliver_drawing.autocad_2019_console', return_value=None):
            main()
        report = json.loads((self.root / 'readback.json').read_text(encoding='utf-8'))
        rows = {row['dimensionId']: row for row in report['dimensions']}
        self.assertEqual(len(rows), 4)
        self.assertAlmostEqual(rows['countersink-angle-dimension']['value'], 82.5)


if __name__ == '__main__':
    unittest.main()
