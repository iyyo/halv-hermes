"""多重引线的实例归属、详图消歧、气泡排布与两种导出。"""

from io import StringIO
import json
import unittest
from xml.etree import ElementTree as ET

import ezdxf
from ezdxf.math import Vec2, Vec3
from ezdxf.render.mleader import ConnectionSide, LeaderType

from cad_dwg_precision import precision_review
from cad_external_annotations import annotations
from cad_external_multileader import branches
from cad_external_sheet import render
from cad_external_views import _view
from cad_view_preview import comparison
import test_cad_external_sheet as sample
import test_cad_external_detail as detail


def add_note(space, text='DEBURR', tips=((35, 4), (28, 0)), curved=False):
    builder = space.add_multileader_mtext('Standard')
    builder.set_content(text, char_height=2.5)
    if curved:
        builder.set_leader_properties(leader_type=LeaderType.splines)
    for tip in tips:
        builder.add_leader_line(ConnectionSide.left, [Vec2(tip), Vec2(52, 18)])
    builder.build(insert=Vec2(65, 18))
    return space.query('MULTILEADER')[-1]


class MultiSourceTests(unittest.TestCase):
    def setUp(self):
        self.case = sample.SheetTests()
        self.case.setUp()
        self.doc = self.case.doc
        self.data = self.case.data
        self.path = [self.case.first.dxf.handle, self.case.ref.dxf.handle]

    def test_dxf_roundtrip_preserves_two_tips_one_note_and_external_view_title(self):
        note = add_note(self.case.model)
        self.case.model.add_text('END VIEW', height=3).set_placement((-9, 49))
        stream = StringIO()
        self.doc.write(stream)
        stream.seek(0)
        doc = ezdxf.read(stream)
        report = precision_review(doc, sheet=True)
        row, = report['callouts']
        self.assertEqual(row, {'insertPath': [], 'viewPath': self.path, 'leaderHandle': note.dxf.handle,
                               'branchCircles': [self.case.hole.dxf.handle, self.data['items'][1]['match']['circleHandle']]})
        result = json.loads(render(doc, sample.DIGEST, dict(self.data, format='preview')))
        self.assertFalse(any(t.get('issue') for t in result['targets']))
        self.assertEqual(render(doc, sample.DIGEST, self.data), result['svg'].encode())
        self.assertTrue(render(doc, sample.DIGEST, dict(self.data, format='xlsx')).startswith(b'PK'))
        svg = ET.fromstring(result['svg'])
        group, = svg.findall('.//{*}g[@data-annotation="MULTILEADER"]')
        self.assertEqual(group.get('data-handle'), note.dxf.handle)
        self.assertEqual(len(group.findall('{*}polygon')), 2)
        self.assertEqual(list(svg.itertext()).count('END VIEW'), 1)
        self.assertEqual(list(svg.itertext()).count('DEBURR'), 1)
        label = group.find('{*}text')
        x = float(label.get('x')) + float(label.get('textLength')) / 2
        y = float(label.get('y')) - float(label.get('font-size')) / 3
        item = result['targets'][2]
        self.data['items'][2]['position'] = {'x': x / result['width'],
                                            'y': (y - item['top']) / (item['bottom'] - item['top'])}
        locked = json.loads(render(doc, sample.DIGEST, dict(self.data, format='preview')))
        self.assertEqual(locked['targets'][2]['issue'], 'annotation')
        for fmt in ('svg', 'xlsx'):
            with self.assertRaisesRegex(ValueError, '气泡位置待调整'):
                render(doc, sample.DIGEST, dict(self.data, format=fmt))

    def test_parent_instances_and_stale_second_tip(self):
        note = add_note(self.case.parent)
        other = self.case.model.add_blockref('组件', (500, 0), dxfattribs={'rotation': 90, 'xscale': 2, 'yscale': 2})
        # 单一原图的同块放大副本不重复计入。缩小的独立成套视图则按实例分别归属。
        self.assertEqual([r['viewPath'] for r in precision_review(self.doc)['callouts']], [self.path])
        other.dxf.xscale = other.dxf.yscale = .5
        report = precision_review(self.doc)
        rows = report['callouts']
        self.assertEqual([r['viewPath'] for r in rows], [self.path, [other.dxf.handle, self.path[1]]])
        view = _view(self.doc, next(i for i in report['inserts'] if i['path'] == self.path))
        self.assertEqual(len(annotations(self.doc, view, (), rows).groups), 1)
        note.context.leaders[0].lines[1].vertices[0] = Vec3(27, 0)
        with self.assertRaisesRegex(ValueError, '落点'):
            annotations(self.doc, view, (), rows)
        self.assertFalse(precision_review(self.doc)['callouts'])

    def test_ambiguous_tip_and_mixed_targets_exclude_entire_note(self):
        note = add_note(self.case.model)
        other = self.doc.blocks.new('重复圆')
        other.add_circle((0, 0), 28)
        ref = self.case.model.add_blockref(other.name, (0, 0))
        self.assertFalse(precision_review(self.doc)['callouts'])
        ref.dxf.insert = (100, 0)
        note.context.leaders[0].lines[1].vertices[0] = Vec3(128, 0)
        self.assertFalse(precision_review(self.doc)['callouts'])

    def test_invalid_and_oversized_branches(self):
        note = add_note(self.case.model)
        group = note.context.leaders[0]
        for vertices in ([], [Vec3(1, 2, 3)], [Vec3(float('nan'), 0)], [Vec3(n, 0) for n in range(256)]):
            group.lines[1].vertices = vertices
            with self.assertRaises(ValueError):
                branches(note)
            self.assertFalse(precision_review(self.doc)['callouts'])

    def test_only_single_unambiguous_tip_can_locate_a_detail(self):
        for local in (True, False):
            for curved in (True, False):
                with self.subTest(local=local, curved=curved):
                    case = detail.ExternalDetailTests()
                    case.setUp()
                    case.face.delete_entity(case.title)
                    case.face.delete_entity(case.leader)
                    space = case.face if local else case.model
                    note = add_note(space, 'DETAIL A', [(39, 0)], curved)
                    row, = [r for r in case.matches() if 'detail' in r]
                    self.assertEqual(row['detail']['sourceTextHandle'], note.dxf.handle)
                    self.assertEqual(row['detail']['leaderHandle'], note.dxf.handle)
                    self.assertTrue(comparison(case.doc, row).startswith(b'\x89PNG'))
                    duplicate = add_note(case.model, 'DETAIL A')
                    case.assert_no_detail()
                    space.delete_entity(note)
                    case.assert_no_detail()
                    self.assertEqual(len(branches(duplicate)), 2)
