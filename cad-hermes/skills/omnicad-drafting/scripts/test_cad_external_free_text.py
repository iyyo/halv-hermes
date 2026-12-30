"""无引线文字在气泡草稿中的落图边界与视图归属。"""

import json
import unittest
from xml.etree import ElementTree as ET

import ezdxf

from cad_dwg_precision import precision_review
from cad_external_sheet import render
from test_cad_external_sheet import DIGEST, SVG, payload


class FreeTextTests(unittest.TestCase):
    def setUp(self):
        self.doc = ezdxf.new()
        self.model = self.doc.modelspace()
        self.parent = self.doc.blocks.new('assembly')
        self.face = self.doc.blocks.new('face')
        self.side = self.doc.blocks.new('side')
        for radius in (45, 28):
            self.face.add_circle((0, 0), radius)
        for x in (-45, 45):
            self.side.add_line((x, 0), (x, 12))
        for x in (-28, 28):
            self.side.add_line((x, 12), (x, 18))
        self.outer = self.model.add_blockref('assembly', (100, 100))
        self.inner = self.parent.add_blockref('face', (50, 0))
        self.parent.add_blockref('side', (50, -100))

    def report(self):
        result = precision_review(self.doc, sheet=True)
        self.assertFalse(result.get('viewMatchesIncomplete'))
        self.assertEqual(len(result['viewMatches']), 2)
        return result

    def test_nested_text_and_mtext_only_inside_face(self):
        label = self.model.add_text('THRU', height=2.5).set_placement((135, 105))
        note = self.parent.add_mtext('A1', dxfattribs={'char_height': 2.5, 'insert': (55, 0), 'rotation': 45})
        for text, x in [('REV: 04', 150), ('图号：ABC', 152), ('OUTSIDE', 220), ('STRADDLE', 190)]:
            self.model.add_text(text, height=2.5).set_placement((x, 100))
        self.model.add_text('HIDDEN', height=2.5, dxfattribs={'invisible': 1}).set_placement((140, 95))
        report = self.report()
        path = [self.outer.dxf.handle, self.inner.dxf.handle]
        self.assertEqual(report['viewText'], [
            {'insertPath': [], 'viewPath': path, 'textHandle': label.dxf.handle},
            {'insertPath': path[:1], 'viewPath': path, 'textHandle': note.dxf.handle},
        ])
        self.assertFalse(report['dimensions'])
        svg = ET.fromstring(render(self.doc, DIGEST, payload(report['viewMatches'])))
        self.assertCountEqual([node.text for group in svg.findall('.//' + SVG + 'g[@data-annotation]')
                               for node in group.findall(SVG + 'text')], ['THRU', 'A1'])

    def test_locked_bore_leader_crossing_independent_text_blocks_both_exports(self):
        self.model.add_text('THRU', height=2.5).set_placement((182, 99))
        data = payload([row for row in self.report()['viewMatches'] if row['diameter'] == 56])
        item, = data['items']
        item['position'] = {'x': 0.84, 'y': 0.5}
        preview = json.loads(render(self.doc, DIGEST, {**data, 'format': 'preview'}))
        self.assertEqual(preview['targets'][0]['issue'], 'annotation')
        for output in ('svg', 'xlsx'):
            with self.assertRaisesRegex(ValueError, '原图标注'):
                render(self.doc, DIGEST, {**data, 'format': output})
        del item['position']
        automatic = json.loads(render(self.doc, DIGEST, {**data, 'format': 'preview'}))
        self.assertNotIn('issue', automatic['targets'][0])

    def test_translated_plane_uses_only_coplanar_text(self):
        self.outer.dxf.insert = (100, 100, 9)
        self.model.add_text('OTHER PLANE', height=2.5).set_placement((140, 100))
        note = self.model.add_text('THRU', height=2.5).set_placement((140, 100, 9))
        report = self.report()
        entry, = report['viewText']
        self.assertEqual(entry['textHandle'], note.dxf.handle)
        svg = render(self.doc, DIGEST, payload(report['viewMatches']))
        self.assertIn(b'THRU', svg)
        self.assertNotIn(b'OTHER PLANE', svg)
        self.assertEqual(note.dxf.insert.z, 9)

    def test_overlapping_scaled_copy_disqualifies_label(self):
        self.model.add_text('A1', height=2.5).set_placement((150, 100))
        self.assertEqual(len(self.report()['viewText']), 1)
        self.model.add_blockref('face', (150, 100), dxfattribs={'xscale': 2, 'yscale': 2})
        self.assertFalse(self.report()['viewText'])

    def test_leader_text_is_not_reassigned_when_landing_is_ambiguous(self):
        self.model.add_text('A1', height=2.5).set_placement((150, 100))
        self.model.add_leader([(135, 100), (150, 100)])
        self.assertFalse(self.report()['viewText'])
