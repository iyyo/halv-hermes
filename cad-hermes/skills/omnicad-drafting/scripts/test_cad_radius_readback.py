"""Native radius measurements in mixed DWG dimension reports."""

import hashlib
from io import StringIO
import json
import math
from pathlib import Path
import tempfile
import unittest

import ezdxf
from ezdxf.document import Drawing
from ezdxf.entities import Dimension
from ezdxf.lldxf.const import DIM_DIAMETER, DIM_LINEAR

from cad_radius import draw_radius
from cad_readback import dimension_readings, prepare_readback, write_readback
from test_cad_angular_readback import add_angle, add_linear, angle_item, linear_item


def radius_item() -> dict:
    # The other two dimensions share the same x index as this center.
    return {'type': 'radius_dimension', 'id': 'stem-detail-2-slot-radius-dimension',
            'targetId': 'stem-detail-2-slot-right-arc-plan', 'layer': 'DIMENSIONS',
            'center': [-120, 0], 'point': [-117.6, 3.2], 'base': [-114, 8],
            'height': 2, 'expected': 4, 'reference': True}


def add_radius(doc: Drawing, item: dict) -> Dimension:
    space = doc.modelspace()
    draw_radius(space, item, stem=item['id'].startswith('stem-detail-'))
    return space.query('DIMENSION')[-1]


class RadiusReadbackTests(unittest.TestCase):
    def setUp(self):
        self.doc = ezdxf.new('R2000', units=4)
        self.item = radius_item()
        self.dim = add_radius(self.doc, self.item)

    def test_mixed_report_binds_restored_handles_in_manifest_order(self):
        arc = {'type': 'arc', 'id': self.item['targetId'], 'center': self.item['center'],
               'radius': 4, 'start_angle': -90, 'end_angle': 90}
        self.doc.modelspace().add_arc(arc['center'], 4, -90, 90)
        angular = add_angle(self.doc, angle_item())
        linear = add_linear(self.doc)
        stream = StringIO()
        self.doc.write(stream)
        stream.seek(0)
        restored = ezdxf.read(stream)
        stem = {'recipe': {'segments': [{}, {'slot': {'width': 8}}]}}
        request = {'stem': stem, 'entities': [linear_item(), arc, self.item, angle_item()]}
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            (root / 'input.json').write_text(json.dumps(request), encoding='utf-8')
            report = root / 'readback.json'
            report.write_text('{}', encoding='utf-8')
            items = prepare_readback(root)
            self.assertFalse(report.exists())
            self.assertEqual(items, [linear_item(), self.item, angle_item()])
            dwg = root / 'sample.dwg'
            dwg.write_bytes(b'AC1032')
            write_readback(dwg, restored, items)
            payload = json.loads(report.read_text(encoding='utf-8'))
        self.assertEqual(payload['schemaVersion'], 1)
        self.assertEqual(payload['dwgSha256'], hashlib.sha256(b'AC1032').hexdigest())
        self.assertEqual(len(payload['dimensions']), 3)
        for row, item, source in zip(payload['dimensions'], items, [linear, self.dim, angular]):
            dim = restored.entitydb[source.dxf.handle]
            self.assertEqual(row, {'dimensionId': item['id'], 'handle': source.dxf.handle,
                                   'value': dim.get_measurement(), 'anchor': list(dim.dxf.text_midpoint)[:2]})
            self.assertAlmostEqual(row['value'], item['expected'])

    def test_same_center_and_radius_distinguished_by_arrow_tip_and_text_location(self):
        second = {**self.item, 'id': 'circle-radius', 'targetId': 'circle',
                  'point': [-116, 0], 'base': [-110, 0]}
        del second['reference']
        dim = add_radius(self.doc, second)
        third = {**second, 'id': 'farther', 'base': [-108, 0]}
        farther = add_radius(self.doc, third)
        rows = dimension_readings([third, second, self.item], self.doc)
        self.assertEqual([row['handle'] for row in rows],
                         [farther.dxf.handle, dim.dxf.handle, self.dim.dxf.handle])

    def test_geometric_mm_and_native_anchor_survive_with_or_without_cache(self):
        data = self.dim.dxf
        data.defpoint4 = (-117.6, 3.2000000003)
        data.text_midpoint = (-114.0000000002, 8.0000000003)
        data.discard('actual_measurement')
        for cached in (None, 4):
            if cached is not None:
                data.actual_measurement = cached
            row = dimension_readings([self.item], self.doc)[0]
            self.assertNotEqual(row['value'], self.item['expected'])
            self.assertEqual(row['value'], (data.defpoint4 - data.defpoint).magnitude)
            self.assertEqual(row['anchor'], list(data.text_midpoint)[:2])

    def test_rejects_stale_non_mm_and_nonfinite_caches(self):
        for cached in (0, -1, 8, math.radians(4), 4.00001, math.nan, math.inf):
            self.dim.dxf.actual_measurement = cached
            with self.subTest(cached=cached), self.assertRaisesRegex(ValueError, '42'):
                dimension_readings([self.item], self.doc)

    def test_required_fields_and_outward_collinear_leader(self):
        for key in self.item.keys() - {'reference'}:
            item = self.item.copy()
            del item[key]
            with self.subTest(missing=key), self.assertRaises(ValueError):
                dimension_readings([item], self.doc)
        for changes in ({'reference': 1}, {'targetId': ' '}, {'targetId': self.item['id']},
                        {'expected': 8}, {'expected': math.nan}, {'height': 0},
                        {'center': [0]}, {'point': [math.nan, 0]}, {'point': self.item['center']},
                        {'base': self.item['point']}, {'base': [-123, -4]},
                        {'base': [-118.8, 1.6]}, {'base': [-114, 7]}):
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                dimension_readings([{**self.item, **changes}], self.doc)

    def test_native_points_layer_type_and_anchor_are_required(self):
        data = self.dim.dxf
        for key, value in [('defpoint', (-120, 1)), ('defpoint4', (-116, 0)),
                           ('defpoint4', (-117.6, 3.2, 1)), ('defpoint', (math.nan, 0)),
                           ('layer', 'OUTLINE'), ('dimtype', DIM_DIAMETER), ('dimtype', DIM_LINEAR),
                           ('extrusion', (0, 0, -1)), ('text_midpoint', (0, math.inf)),
                           ('text_midpoint', (-114, 8, 2)), ('text_midpoint', (-113, 8)), ('handle', '0')]:
            old = getattr(data, key)
            setattr(data, key, value)
            with self.subTest(key=key, value=value), self.assertRaises(ValueError):
                dimension_readings([self.item], self.doc)
            setattr(data, key, old)
        for key in ('defpoint', 'defpoint4', 'text_midpoint'):
            old = getattr(data, key)
            data.discard(key)
            with self.subTest(missing=key), self.assertRaises(ValueError):
                dimension_readings([self.item], self.doc)
            setattr(data, key, old)

    def test_missing_ambiguous_and_reused_bindings_fail(self):
        with self.assertRaisesRegex(ValueError, 'Missing'):
            dimension_readings([linear_item(), self.item], self.doc)
        linear = add_linear(self.doc)
        with self.assertRaisesRegex(ValueError, 'duplicate'):
            dimension_readings([linear_item(), {**self.item, 'id': linear_item()['id']}], self.doc)
        handle = linear.dxf.handle
        linear.dxf.handle = '0' + self.dim.dxf.handle.lower()
        with self.assertRaisesRegex(ValueError, 'reused'):
            dimension_readings([self.item, linear_item()], self.doc)
        linear.dxf.handle = handle
        add_radius(self.doc, self.item)
        with self.assertRaisesRegex(ValueError, 'found 2'):
            dimension_readings([self.item, linear_item(), {**self.item, 'id': 'duplicate'}], self.doc)


if __name__ == '__main__':
    unittest.main()
