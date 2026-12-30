"""Bind restored three-point angles and linear dimensions to the same DWG report."""

import hashlib
import json
import math
from pathlib import Path
import tempfile
import unittest

import ezdxf
from ezdxf.lldxf.const import DIM_ANGULAR, DIM_LINEAR

from cad_readback import dimension_readings, prepare_readback, write_readback


def angle_item() -> dict:
    return {'type': 'angular_dimension', 'id': 'countersink-angle-dimension', 'layer': 'DIMENSIONS',
            'center': [-75, 45], 'start': [-120, 0], 'end': [-30, 0], 'base': [-75, -12],
            'height': 4, 'expected': 90}


def linear_item() -> dict:
    # Same extension origins, base, layer and value as the angle.
    return {'type': 'linear_dimension', 'id': 'countersink-diameter-dimension', 'layer': 'DIMENSIONS',
            'start': [-120, 0], 'end': [-30, 0], 'base': [-75, -12], 'angle': 0, 'expected': 90}


def add_angle(doc, item):
    dim = doc.modelspace().add_angular_dim_3p(
        base=item['base'], center=item['center'], p1=item['start'], p2=item['end'],
        dxfattribs={'layer': item['layer']}, override={'dimtxt': item['height']},
    )
    dim.render()
    return dim.dimension


def add_linear(doc):
    item = linear_item()
    dim = doc.modelspace().add_linear_dim(
        base=item['base'], p1=item['end'], p2=item['start'], dxfattribs={'layer': item['layer']},
    )
    dim.render()
    return dim.dimension


class AngularReadbackTests(unittest.TestCase):
    def setUp(self):
        self.doc = ezdxf.new('R2000', units=4)
        self.item = angle_item()
        self.dim = add_angle(self.doc, self.item)

    def test_mixed_report_uses_manifest_order_native_handles_and_text_anchors(self):
        linear = add_linear(self.doc)
        self.dim.dxf.actual_measurement = math.pi / 2
        self.dim.dxf.text_midpoint = (-75.0123456789, -16.125)
        note = {'id': 'countersink-note', 'type': 'text', 'text': '4×正面锥形沉孔 Ø90×90°'}
        request = {'flange': {}, 'entities': [linear_item(), note, self.item]}
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            (root / 'input.json').write_text(json.dumps(request), encoding='utf-8')
            report = root / 'readback.json'
            report.write_text('{}', encoding='utf-8')
            items = prepare_readback(root)
            self.assertFalse(report.exists())
            self.assertEqual(items, [linear_item(), self.item])
            dwg = root / 'sample.dwg'
            dwg.write_bytes(b'AC1032')
            write_readback(dwg, self.doc, items)
            self.assertEqual(json.loads(report.read_text(encoding='utf-8')), {
                'schemaVersion': 1, 'dwgSha256': hashlib.sha256(b'AC1032').hexdigest(),
                'dimensions': [
                    {'dimensionId': linear_item()['id'], 'handle': linear.dxf.handle, 'value': 90,
                     'anchor': list(linear.dxf.text_midpoint)[:2]},
                    {'dimensionId': self.item['id'], 'handle': self.dim.dxf.handle, 'value': 90,
                     'anchor': [-75.0123456789, -16.125]},
                ],
            })

    def test_old_angle_text_does_not_require_a_native_angle(self):
        note = {'type': 'text', 'id': self.item['id'], 'text': '4×正面锥形沉孔 Ø90×90°'}
        request = {'flange': {}, 'entities': [note, linear_item()]}
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            (root / 'input.json').write_text(json.dumps(request), encoding='utf-8')
            items = prepare_readback(root)
        self.doc.modelspace().delete_entity(self.dim)
        add_linear(self.doc)
        self.assertEqual(items, [linear_item()])
        self.assertEqual(dimension_readings(items, self.doc)[0]['dimensionId'], linear_item()['id'])

    def test_back_face_reads_unrounded_degrees_from_geometry_with_or_without_cache(self):
        measured = 105.5000000002
        depth = 13 / math.tan(math.radians(measured / 2))
        item = {**self.item, 'id': 'back', 'center': [75, 0], 'start': [88, depth],
                'end': [62, depth], 'base': [75, 23], 'expected': 105.5}
        dim = add_angle(self.doc, item)
        for cached in (None, math.radians(measured + 1e-10)):
            if cached is not None:
                dim.dxf.actual_measurement = cached
            row = dimension_readings([item, self.item], self.doc)[0]
            self.assertEqual(row['handle'], dim.dxf.handle)
            self.assertAlmostEqual(row['value'], measured, places=12)

    def test_invalid_cache_or_units_fail(self):
        for cached in (90, math.pi / 4, 0, -1, math.nan, math.inf):
            self.dim.dxf.actual_measurement = cached
            with self.subTest(cached=cached), self.assertRaisesRegex(ValueError, '42'):
                dimension_readings([self.item], self.doc)
        self.dim.dxf.discard('actual_measurement')
        self.doc.units = 1
        with self.assertRaisesRegex(ValueError, 'units'):
            dimension_readings([self.item], self.doc)
        self.doc.units = 4
        self.doc.dimstyles.get('Standard').dxf.dimaunit = 3
        with self.assertRaisesRegex(ValueError, 'degrees'):
            dimension_readings([self.item], self.doc)

    def test_required_manifest_fields_and_angle_domain(self):
        for key in self.item:
            incomplete = self.item.copy()
            del incomplete[key]
            with self.subTest(missing=key), self.assertRaises(ValueError):
                dimension_readings([incomplete], self.doc)
        for change in ({'expected': 45}, {'expected': 180}, {'expected': math.nan},
                       {'height': 0}, {'center': [0]}, {'end': [math.nan, 0]},
                       {'start': self.item['end'], 'end': self.item['start']}):
            with self.subTest(change=change), self.assertRaises(ValueError):
                dimension_readings([{**self.item, **change}], self.doc)

    def test_native_geometry_layer_anchor_and_dimension_subtype(self):
        data = self.dim.dxf
        for key, value in [('defpoint4', (-74, 45)), ('defpoint2', (-121, -1)),
                           ('defpoint3', (-29, -1)), ('defpoint', (-75, -13)),
                           ('defpoint', (-75, 102)), ('defpoint4', (-75, 45, 1)),
                           ('extrusion', (0, 0, -1)), ('layer', 'WRONG'), ('dimtype', DIM_LINEAR),
                           ('dimtype', DIM_ANGULAR), ('text_midpoint', (math.nan, 0)),
                           ('text_midpoint', (0, 0, 1)), ('handle', '0')]:
            old = getattr(data, key)
            setattr(data, key, value)
            with self.subTest(key=key, value=value), self.assertRaises(ValueError):
                dimension_readings([self.item], self.doc)
            setattr(data, key, old)
        for key in ('defpoint', 'defpoint2', 'defpoint3', 'defpoint4', 'text_midpoint'):
            old = getattr(data, key)
            data.discard(key)
            with self.subTest(missing=key), self.assertRaises(ValueError):
                dimension_readings([self.item], self.doc)
            setattr(data, key, old)

    def test_matching_invalid_direction_or_arc_is_still_rejected(self):
        data = self.dim.dxf
        for base in (self.item['center'], self.item['start'], self.item['end'], [-75, 102]):
            data.defpoint = base
            with self.subTest(base=base), self.assertRaises(ValueError):
                dimension_readings([{**self.item, 'base': base}], self.doc)
        data.defpoint = self.item['base']
        data.defpoint2, data.defpoint3 = data.defpoint3, data.defpoint2
        with self.assertRaises(ValueError):
            dimension_readings([{**self.item, 'start': self.item['end'], 'end': self.item['start']}], self.doc)

    def test_mixed_missing_duplicate_or_ambiguous_bindings_fail(self):
        with self.assertRaisesRegex(ValueError, 'Missing'):
            dimension_readings([self.item, linear_item()], self.doc)
        linear = add_linear(self.doc)
        with self.assertRaisesRegex(ValueError, 'duplicate'):
            dimension_readings([self.item, {**linear_item(), 'id': self.item['id']}], self.doc)
        handle = linear.dxf.handle
        linear.dxf.handle = '0' + self.dim.dxf.handle.lower()
        with self.assertRaisesRegex(ValueError, 'reused'):
            dimension_readings([self.item, linear_item()], self.doc)
        linear.dxf.handle = handle
        add_angle(self.doc, self.item)
        with self.assertRaisesRegex(ValueError, 'found 2'):
            dimension_readings([self.item, linear_item(), {**self.item, 'id': 'duplicate'}], self.doc)


if __name__ == '__main__':
    unittest.main()
