"""Read editable surface requirements alongside native dimensions."""

import hashlib
from io import StringIO
import json
import math
from pathlib import Path
import tempfile
import unittest

import ezdxf
from ezdxf.document import Drawing
from ezdxf.entities import Text

from cad_readback import dimension_readings, prepare_readback, write_readback
from cad_surface import callout_ends, draw_callout
from test_cad_angular_readback import add_linear, linear_item


def finish(index: int = 1) -> dict:
    return {'type': 'surface_finish', 'id': f'segment-{index + 1}-roughness',
            'layer': 'DIMENSIONS', 'targetId': 'stem-profile', 'edgeIndex': 2 * index,
            'point': [50 * index + 12, 15], 'base': [50 * index + 22, 28], 'height': 2.5,
            'parameter': 'Ra', 'value': 1.6, 'unit': 'μm', 'removal': 'required',
            'source': f'stem.segments[{index}].roughness.value'}


def add_text(doc: Drawing, item: dict, label: str = 'Ra 1.6') -> Text:
    x, y = item['base']
    height = item['height']
    insert = (x + (2.4 + 2 / math.sqrt(3)) * height, y + 2.5 * height)
    return doc.modelspace().add_text(label, height=height, dxfattribs={'layer': item['layer'], 'insert': insert})


class SurfaceReadbackTests(unittest.TestCase):
    def setUp(self):
        self.doc = ezdxf.new('R2000', units=4)
        self.item = finish()
        self.text = add_text(self.doc, self.item)

    def test_mixed_report_uses_restored_text_and_dimension_handles_in_manifest_order(self):
        linear = add_linear(self.doc)
        first = {**finish(0), 'parameter': 'Rz', 'value': 0.000001, 'removal': 'unspecified'}
        first_text = add_text(self.doc, first, 'Rz 0.000001')
        note = {'type': 'text', 'id': 'note', 'layer': 'NOTES', 'text': 'Ra 1.6',
                'insert': list(self.text.dxf.insert)[:2], 'height': self.item['height']}
        self.doc.modelspace().add_text(note['text'], height=note['height'],
                                       dxfattribs={'insert': note['insert'], 'layer': note['layer']})
        segments = [{'length': 50, 'diameter': 30,
                     'roughness': {key: item[key] for key in ('parameter', 'value', 'unit', 'removal')}}
                    for item in (first, self.item)]
        request = {'stem': {'recipe': {'segments': segments}},
                   'entities': [first, note, linear_item(), self.item]}
        stream = StringIO()
        self.doc.write(stream)
        stream.seek(0)
        restored = ezdxf.read(stream)
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            (root / 'input.json').write_text(json.dumps(request), encoding='utf-8')
            report = root / 'readback.json'
            report.write_text('{}', encoding='utf-8')
            items = prepare_readback(root)
            self.assertFalse(report.exists())
            self.assertEqual(items, [first, linear_item(), self.item])
            dwg = root / 'part.dwg'
            dwg.write_bytes(b'AC1032')
            write_readback(dwg, restored, items)
            payload = json.loads(report.read_text(encoding='utf-8'))
        self.assertEqual(payload['schemaVersion'], 1)
        self.assertEqual(payload['dwgSha256'], hashlib.sha256(b'AC1032').hexdigest())
        rows = payload['dimensions']
        self.assertEqual([row['dimensionId'] for row in rows], [item['id'] for item in items])
        self.assertEqual([row['handle'] for row in rows],
                         [first_text.dxf.handle, linear.dxf.handle, self.text.dxf.handle])
        self.assertEqual([row['value'] for row in rows], [0.000001, 90, 1.6])
        for index in (0, 2):
            row = rows[index]
            self.assertEqual(set(row), {'dimensionId', 'handle', 'value', 'anchor'})
            native = restored.entitydb[row['handle']]
            self.assertEqual(native.dxftype(), 'TEXT')
            x, y, _ = native.dxf.insert
            self.assertEqual(row['anchor'], [x + len(native.dxf.text) * 0.4 * 2.5, y + 1.25])

    def test_repeated_labels_follow_actual_insertion_and_height(self):
        first = finish(0)
        other = add_text(self.doc, first)
        data = self.text.dxf
        x, y, _ = data.insert
        data.insert = (x + 3e-10, y - 2e-10)
        data.height += 1e-10
        rows = dimension_readings([first, self.item], self.doc)
        self.assertEqual([row['handle'] for row in rows], [other.dxf.handle, data.handle])
        self.assertEqual(rows[1]['anchor'], [data.insert.x + len(data.text) * 0.4 * data.height,
                                             data.insert.y + data.height / 2])

    def test_retry_rejects_previous_render_after_a_stem_finish_revision(self):
        spec = {'parameter': 'Ra', 'value': 1.6, 'unit': 'μm', 'removal': 'required'}
        segments = [{'length': 50, 'diameter': 20}, {'length': 50, 'diameter': 30, 'roughness': spec}]
        profile = {'type': 'polyline', 'id': 'stem-profile', 'closed': True,
                   'points': [[0, 10], [50, 10], [50, 15], [100, 15],
                              [100, -15], [50, -15], [50, -10], [0, -10]]}
        request = {'stem': {'recipe': {'segments': segments}}, 'entities': [profile, self.item]}
        space = self.doc.modelspace()
        space.delete_entity(self.text)
        draw_callout(space, self.item, callout_ends(request)[self.item['id']])
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            source, report, dwg = root / 'input.json', root / 'readback.json', root / 'sample.dwg'
            source.write_text(json.dumps(request), encoding='utf-8')
            dwg.write_bytes(b'AC1032')
            write_readback(dwg, self.doc, prepare_readback(root))
            self.assertTrue(report.exists())
            spec['value'] = self.item['value'] = 3.2
            source.write_text(json.dumps(request), encoding='utf-8')
            with self.assertRaisesRegex(ValueError, 'TEXT'):
                write_readback(dwg, self.doc, prepare_readback(root))
            self.assertFalse(report.exists())

    def test_wrong_version_parameter_value_text_format_or_placement_fails(self):
        for change in ({'parameter': 'Rz'}, {'value': 1.61}, {'value': 1.6000001}, {'value': math.nan},
                       {'unit': 'µm'}, {'unit': 'mm'}, {'layer': 'NOTES'}, {'height': 0},
                       {'height': 3}, {'base': [72, 29]}, {'base': [72]}):
            with self.subTest(change=change), self.assertRaises(ValueError):
                dimension_readings([{**self.item, **change}], self.doc)
        for label in ('Rz 1.6', 'Ra 1.60', 'Ra 1,6', 'Ra 1.6 μm', 'Ra 1.5', 'Ra  1.6'):
            self.text.dxf.text = label
            with self.subTest(label=label), self.assertRaisesRegex(ValueError, 'TEXT'):
                dimension_readings([self.item], self.doc)

    def test_rejects_changed_native_text_alignment_orientation_and_geometry(self):
        data = self.text.dxf
        x, y, _ = data.insert
        for key, value in [('layer', 'NOTES'), ('halign', 1), ('valign', 1), ('rotation', 90),
                           ('oblique', 10), ('width', 1.5), ('text_generation_flag', 2),
                           ('invisible', 1), ('extrusion', (0, 0, -1)), ('height', 2.51),
                           ('insert', (x, y, 0.1)), ('insert', (x + 0.1, y)), ('insert', (x, math.nan))]:
            old = getattr(data, key)
            setattr(data, key, value)
            with self.subTest(key=key, value=value), self.assertRaisesRegex(ValueError, 'TEXT'):
                dimension_readings([self.item], self.doc)
            setattr(data, key, old)
        for key in ('insert', 'height'):
            old = getattr(data, key)
            data.discard(key)
            with self.subTest(key=key), self.assertRaisesRegex(ValueError, 'TEXT'):
                dimension_readings([self.item], self.doc)
            setattr(data, key, old)

    def test_missing_or_ambiguous_model_space_text_fails_without_publishing(self):
        duplicate = add_text(self.doc, self.item)
        with self.assertRaisesRegex(ValueError, 'found 2'):
            dimension_readings([self.item], self.doc)
        space = self.doc.modelspace()
        space.delete_entity(duplicate)
        space.delete_entity(self.text)
        space.add_mtext('Ra 1.6', dxfattribs={'layer': 'DIMENSIONS'})
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            with self.assertRaisesRegex(ValueError, 'found 0'):
                write_readback(root / 'sample.dwg', self.doc, [self.item])
            self.assertFalse((root / 'readback.json').exists())

    def test_ids_and_hex_handles_are_unique_across_text_and_dimensions(self):
        with self.assertRaisesRegex(ValueError, 'reused'):
            dimension_readings([self.item, {**self.item, 'id': 'other'}], self.doc)
        dim = add_linear(self.doc)
        with self.assertRaisesRegex(ValueError, 'duplicate'):
            dimension_readings([self.item, {**linear_item(), 'id': self.item['id']}], self.doc)
        for bad in ('0', 'G0', 'A' * 17, '0' + dim.dxf.handle.lower()):
            self.text.dxf.handle = bad
            with self.subTest(handle=bad), self.assertRaises(ValueError):
                dimension_readings([linear_item(), self.item], self.doc)

    def test_unrelated_text_is_not_a_finish_requirement(self):
        self.assertEqual(dimension_readings([], self.doc), [])
        with self.assertRaisesRegex(ValueError, 'Missing'):
            dimension_readings([self.item, linear_item()], self.doc)
        add_linear(self.doc)
        with self.assertRaisesRegex(ValueError, 'Missing'):
            dimension_readings([self.item], self.doc)


if __name__ == '__main__':
    unittest.main()
