"""端视轮廓外的独立说明仅按唯一近邻归属，参与显示与避让。"""

import json
import unittest
from xml.etree import ElementTree as ET

from cad_dwg_precision import precision_review
from cad_external_sheet import render
import test_cad_external_free_text as fixture
from test_cad_external_sheet import DIGEST, SVG, payload


class NearbyTextTests(unittest.TestCase):
    def setUp(self):
        self.case = fixture.FreeTextTests()
        self.case.setUp()
        self.doc = self.case.doc
        self.model = self.case.model
        self.parent = self.case.parent
        self.path = [self.case.outer.dxf.handle, self.case.inner.dxf.handle]

    def text(self, value, point, layer='0', height=2.5):
        return self.model.add_text(value, height=height, dxfattribs={'layer': layer}).set_placement(point)

    def handles(self):
        report = precision_review(self.doc, sheet=True)
        self.assertFalse(report.get('viewMatchesIncomplete'))
        return [row['textHandle'] for row in report['viewText']]

    def test_name_and_note_are_display_only_and_keep_original_owners(self):
        self.doc.layers.add('NOTES')
        note = self.text('4-%%c8 THRU', (198, 99), 'NOTES')
        title = self.parent.add_mtext('端视图', dxfattribs={'char_height': 3}).set_location((44, 52))
        report = self.case.report()
        self.assertEqual(report['viewText'], [
            {'insertPath': [], 'viewPath': self.path, 'textHandle': note.dxf.handle},
            {'insertPath': self.path[:1], 'viewPath': self.path, 'textHandle': title.dxf.handle},
        ])
        self.assertFalse(report['dimensions'])
        self.assertFalse(report['callouts'])
        self.assertEqual(report['conflictCount'], 0)
        self.assertNotIn('viewText', precision_review(self.doc))
        svg = ET.fromstring(render(self.doc, DIGEST, payload(report['viewMatches'])))
        self.assertCountEqual([node.text for group in svg.findall('.//' + SVG + 'g[@data-annotation]')
                               for node in group.findall(SVG + 'text')], ['4-Ø8 THRU', '端视图'])

    def test_bubble_leader_crosses_external_text_and_automatic_routing_avoids_it(self):
        data = payload([row for row in self.case.report()['viewMatches'] if row['diameter'] == 56])
        item, = data['items']
        item['position'] = {'x': .84, 'y': .5}

        def preview():
            return json.loads(render(self.doc, DIGEST, {**data, 'format': 'preview'}))

        self.assertNotIn('issue', preview()['targets'][0])
        self.text('4-%%c8 THRU', (198, 99))
        self.assertEqual(preview()['targets'][0]['issue'], 'annotation')
        for fmt in ('svg', 'xlsx'):
            with self.assertRaisesRegex(ValueError, '原图标注'):
                render(self.doc, DIGEST, {**data, 'format': fmt})
        del item['position']
        self.assertNotIn('issue', preview()['targets'][0])

    def test_rejects_straddling_long_distant_generic_title_and_wrong_plane(self):
        for value, point in [('去毛刺', (194, 100)), ('THRU', (195.1, 100)),
                             ('倒角', (212, 100)), ('通孔', (190, 135)),
                             ('OUTSIDE', (198, 99)), ('侧视图', (198, 99)), ('20.5', (198, 99)),
                             ('REV: THRU', (198, 99)), ('材料 M8', (198, 99)), ('通孔', (198, 99, 1)),
                             ('THRU ' * 7, (198, 99))]:
            self.text(value, point)
        self.model.add_mtext('端视图\\P去毛刺', dxfattribs={'char_height': 3}).set_location((148, 149))
        self.assertEqual(self.handles(), [])

    def test_hidden_inherited_and_spatial_title_regions(self):
        self.doc.layers.add('NOTES').off()
        self.doc.layers.add('TITLE_BLOCK')
        self.text('通孔', (198, 99), 'NOTES')
        self.text('主视图', (146, 150), 'TITLE_BLOCK')
        self.text('去毛刺', (198, 100))
        self.model.add_lwpolyline([(197, 98), (220, 98), (220, 110), (197, 110)],
                                  close=True, dxfattribs={'layer': 'TITLE_BLOCK'})
        self.assertEqual(self.handles(), [])
        self.doc.layers.add('STAMP')
        self.case.outer.dxf.layer = 'STAMP'
        self.parent.add_text('倒角', height=2).set_placement((47, 49))
        self.assertTrue(self.case.report()['viewMatches'])
        self.assertEqual(self.handles(), [])

    def test_neighboring_circles_and_line_only_views_veto_even_without_projection_pair(self):
        note = self.text('通孔', (198, 100))
        self.assertEqual(self.handles(), [note.dxf.handle])
        other = self.model.add_blockref('face', (253, 100))
        self.assertEqual(self.handles(), [])
        self.model.delete_entity(other)
        self.model.add_blockref('side', (256, 98))
        self.assertEqual(self.handles(), [])

    def test_two_complete_assemblies_do_not_share_a_nearby_note(self):
        self.model.add_blockref('assembly', (203, 100))
        self.text('通孔', (198, 100))
        self.assertEqual(self.handles(), [])

    def test_rotated_scaled_parent_uses_model_units_and_instance_path(self):
        self.case.outer.dxf.insert = (100, 100, 7)
        self.case.outer.dxf.rotation = 90
        self.case.outer.dxf.xscale = self.case.outer.dxf.yscale = 2
        note = self.parent.add_text('去毛刺', height=2.5).set_placement((98, 0))
        title = self.text('END VIEW', (90, 298, 7), height=4)
        self.text('倒角', (90, 298, 0))
        report = self.case.report()
        self.assertEqual([row['textHandle'] for row in report['viewText']], [title.dxf.handle, note.dxf.handle])
        root = ET.fromstring(render(self.doc, DIGEST, payload(report['viewMatches'])))
        nodes = {node.text: node for node in root.iter(SVG + 'text')}
        self.assertTrue(nodes['去毛刺'].get('transform').startswith('rotate(-90'))
        self.assertEqual(float(nodes['END VIEW'].get('transform').split('(')[1].split()[0]), 0)
        self.case.outer.dxf.xscale = self.case.outer.dxf.yscale = .5
        self.assertEqual(self.handles(), [note.dxf.handle])

    def test_existing_leader_binding_excludes_external_note(self):
        note = self.text('THRU', (198, 100))
        leader = self.model.add_leader([(195, 100), (210, 98)])
        leader.dxf.annotation_handle = note.dxf.handle
        self.assertEqual(self.handles(), [])
        leader.dxf.annotation_handle = '0'
        leader.set_vertices([(195, 100), (204, 101)])
        self.assertEqual(self.handles(), [])
