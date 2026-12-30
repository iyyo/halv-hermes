"""A-A body flatness from the desktop manifest through native DWG and inspection readback."""

from copy import deepcopy
import json
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from ezdxf.math import Vec2, Vec3

from cad_dwg_precision import inspect_files, precision_review
from cad_flange_section_labels import confirm_section_labels
from cad_readback import dimension_readings, prepare_readback
from deliver_drawing import build_dxf, check_features, main, read_drawing, verify_readback
from test_cad_flange_cut_axis import item
from test_cad_flange_group_angles import MANIFEST, ROOT
from test_cad_section import tool
from test_cad_surface import frame as generic_frame


def project(face='front', tolerance=0.02, **changes):
    recipe = dict(units='mm', outerDiameter=240, boreDiameter=80, thickness=20, holeCount=4,
                  holeDiameter=18, pitchDiameter=180, startAngleDegrees=90, direction='clockwise')
    if face:
        recipe['flatness'] = dict(face=face, tolerance=tolerance, original=' 基体端面平面度 ')
    recipe.update(changes)
    return json.loads(subprocess.check_output(
        ['node', '--import', 'tsx', '--input-type=module', '-e', MANIFEST],
        input=json.dumps(recipe).encode(), cwd=ROOT, timeout=30))


class FlangeFlatnessTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.front = project()
        cls.back = project('back', 0.000001, additionalGroups=[
            dict(id='g2', holeCount=6, holeDiameter=10, pitchDiameter=216,
                 startAngleDegrees=120, direction='counterclockwise')])

    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.dxf = self.root / 'source' / 'drawing.dxf'

    def build(self, request):
        (self.root / 'input.json').write_text(json.dumps(request), encoding='utf-8')
        with patch('deliver_drawing.cad_symbol_font_path', return_value=Path('STXIHEI.TTF')):
            source = build_dxf(self.root, self.dxf, Path('simhei.ttf'))
        saved = read_drawing(self.dxf)
        verify_readback(source, saved)
        return saved

    def assert_reading(self, request, drawing, rows):
        expected = [entity['id'] for entity in request['entities']
                    if entity['type'] in ('linear_dimension', 'angular_dimension', 'feature_control_frame')]
        self.assertEqual([row['dimensionId'] for row in rows], expected)
        self.assertEqual(len({row['handle'] for row in rows}), len(rows))
        row = rows[expected.index('flatness-dimension')]
        text = drawing.entitydb[row['handle']]
        self.assertEqual(text.dxftype(), 'TEXT')
        frame = item(request, 'flatness-dimension')
        symbol, value = frame['cells']
        self.assertEqual(text.dxf.text, value['value'])
        self.assertEqual(row['value'], request['flange']['recipe']['flatness']['tolerance'])
        x, y = frame['insert']
        self.assertEqual(row['anchor'], [x + symbol['width'] + value['width'] / 2, y + frame['height'] / 2])
        self.assertLess(Vec2(text.dxf.align_point).distance(row['anchor']), 1e-9)
        leader, = drawing.modelspace().query('LEADER')
        point = item(request, 'flatness-leader')['point']
        self.assertLess(Vec2(leader.vertices[0]).distance(point), 1e-9)
        face = request['flange']['recipe']['flatness']['face']
        edge = item(request, 'thickness-dimension')['start' if face == 'front' else 'end']
        self.assertEqual(point[1], edge[1])

    def test_both_faces_and_group_angles_keep_their_own_handles(self):
        for request in (self.front, self.back):
            with self.subTest(face=request['flange']['recipe']['flatness']['face']):
                drawing = self.build(request)
                rows = dimension_readings(prepare_readback(self.root), drawing)
                self.assert_reading(request, drawing, rows)
                report = inspect_files(self.dxf)
                self.assertEqual({row['status'] for row in report['dimensions']}, {'一致'})
                self.assertEqual(sum(bool(r.get('verifiedSectionLabel')) for r in report['dimensions']),
                                 4 if request is self.back else 2)

    def test_raised_face_and_hole_shoulder_are_not_body_faces(self):
        request = project('back', 1e6, raisedFace=dict(face='back', diameter=110, height=3),
                          counterbore=dict(face='back', diameter=26, depth=5))
        drawing = self.build(request)
        self.assert_reading(request, drawing, dimension_readings(prepare_readback(self.root), drawing))
        for y in (-237, -245):
            changed = deepcopy(request)
            leader = item(changed, 'flatness-leader')
            target = item(changed, 'section-right-inner')
            points = target['points']
            index = next(i for i, p in enumerate(points) if p[1] == points[i - 1][1] == y)
            x = (points[index][0] + points[index - 1][0]) / 2
            item(changed, 'flatness-dimension')['insert'][0] += x - leader['point'][0]
            leader.update(targetId=target['id'], edgeIndex=(index - 1) % len(points), point=[x, y])
            leader['base'][0] = x
            changed['requirements'][-1]['entities'][1] = target['id']
            with self.subTest(surface=y), self.assertRaisesRegex(ValueError, 'flatness|Flatness'):
                self.build(changed)

    def test_blind_flange_with_stopped_holes_keeps_the_opposite_body_face(self):
        request = project('back', 0.015, kind='blind', boreDiameter=0,
                          blindHole=dict(face='front', depth=8, tipDepth=2))
        drawing = self.build(request)
        self.assert_reading(request, drawing, dimension_readings(prepare_readback(self.root), drawing))
        leader = item(request, 'flatness-leader')
        item(request, leader['targetId'])['source']['viewId'] = 'g2-detail'
        with self.assertRaisesRegex(ValueError, 'A-A body edge'):
            check_features(request, drawing)

    def test_invalid_recipe_frame_and_links(self):
        drawing = self.build(self.front)
        for change in ({'face': 'raised'}, {'face': 'back'}, {'tolerance': True}, {'tolerance': 0},
                       {'tolerance': 1.0000001}, {'tolerance': 1000001}, {'tolerance': 0.03},
                       {'original': '  '}, {'original': 'a' * 257}, {'datum': 'A'}):
            changed = deepcopy(self.front)
            changed['flange']['recipe']['flatness'].update(change)
            with self.subTest(change=change), self.assertRaises(ValueError):
                check_features(changed, drawing)
        for case in ('removed', 'thickness', 'face', 'symbol', 'datum', 'value', 'source', 'group', 'links'):
            changed = deepcopy(self.back)
            recipe = changed['flange']['recipe']
            cells = item(changed, 'flatness-dimension')['cells']
            if case == 'removed':
                del recipe['flatness']
            elif case == 'thickness':
                del recipe['thickness']
            elif case == 'face':
                recipe['flatness']['face'] = 'front'
                changed['requirements'][-1].update(statement='基体正面平面度 0.000001 mm')
                changed['requirements'][-1]['entities'][0] = 'section-front'
            elif case == 'symbol':
                cells[0]['symbol'] = 'position'
            elif case == 'datum':
                cells.append({'datum': 'A', 'width': 8})
            elif case == 'value':
                cells[1]['value'] = '1e-6'
            elif case == 'source':
                item(changed, 'flatness-leader')['source'] = 'flange.recipe.holeDiameter'
            elif case == 'group':
                recipe['additionalGroups'][0]['flatness'] = recipe['flatness']
            else:
                changed['requirements'][-1]['entities'].reverse()
            with self.subTest(case=case), self.assertRaises(ValueError):
                self.build(changed)

    def test_native_edits_fail_even_when_the_input_dxf_has_the_same_edit(self):
        self.build(self.front)
        for change in ('symbol', 'border', 'divider', 'arrow', 'origin', 'bend', 'end', 'target', 'hidden', 'side'):
            drawing = read_drawing(self.dxf)
            space = drawing.modelspace()
            leader, = space.query('LEADER')
            border, mark = space.query('LWPOLYLINE[layer=="DIMENSIONS"]')
            if change == 'symbol':
                mark[0] = mark[1]
            elif change == 'border':
                border.closed = False
            elif change == 'divider':
                space.query('LINE[layer=="DIMENSIONS"]')[0].dxf.end += (0.1, 0, 0)
            elif change == 'arrow':
                leader.dxf.has_arrowhead = 0
            elif change == 'target':
                for outline in space.query('LWPOLYLINE[layer=="SECTION"]'):
                    outline.dxf.invisible = 1
            elif change == 'hidden':
                drawing.layers.get('DIMENSIONS').off()
            elif change == 'side':
                side = next(t for t in space.query('TEXT') if t.dxf.text == '正面')
                side.dxf.text = '背面'
            else:
                index = ('origin', 'bend', 'end').index(change)
                leader.vertices[index] = Vec3(leader.vertices[index]) + (0.1, 0, 0)
            with self.subTest(change=change), self.assertRaises(ValueError):
                check_features(self.front, drawing)
            report = precision_review(drawing)
            confirm_section_labels(drawing, report)
            self.assertFalse(any(row.get('verifiedSectionLabel') for row in report['dimensions']))

    def test_reading_requires_a_unique_visible_centered_value(self):
        drawing = self.build(self.front)
        items = prepare_readback(self.root)
        label, = drawing.modelspace().query('TEXT[layer=="DIMENSIONS"]')
        label.dxf.insert += (4, 5, 0)
        other = label.copy()
        other.dxf.align_point += (1, 0, 0)
        drawing.modelspace().add_entity(other)
        self.assert_reading(self.front, drawing, dimension_readings(items, drawing))
        for case in ('duplicate', 'missing', 'text', 'align_point', 'rotation', 'height', 'invisible', 'layer', 'handle'):
            drawing = read_drawing(self.dxf)
            space = drawing.modelspace()
            label, = space.query('TEXT[layer=="DIMENSIONS"]')
            if case == 'duplicate':
                space.add_entity(label.copy())
            elif case == 'missing':
                space.delete_entity(label)
            else:
                values = dict(text='0.03', align_point=label.dxf.align_point + (1, 0, 0),
                              rotation=90, height=1, invisible=1, layer='NOTES', handle=space.query('LEADER')[0].dxf.handle)
                setattr(label.dxf, case, values[case])
            with self.subTest(case=case), self.assertRaisesRegex(ValueError, 'flatness-dimension'):
                dimension_readings(items, drawing)

    def test_generic_frame_and_older_flange_do_not_add_readings(self):
        request = generic_frame()
        request['entities'][1]['id'] = request['entities'][0]['annotationId'] = 'flatness-dimension'
        self.build(request)
        self.assertIsNone(prepare_readback(self.root))
        request['stem'] = {'recipe': {'segments': []}}
        with patch('cad_readback.read_request', return_value=request):
            self.assertEqual(prepare_readback(self.root), [])
        drawing = self.build(project(None))
        rows = dimension_readings(prepare_readback(self.root), drawing)
        self.assertEqual(len(rows), len(drawing.modelspace().query('DIMENSION')))
        self.assertFalse(drawing.modelspace().query('LEADER'))

    @unittest.skipUnless(tool('dxf2dwg') and tool('dwgread'), 'Requires LibreDWG')
    def test_real_dwg_report_links_the_text_not_the_leader(self):
        self.build(self.back)
        args = ['deliver_drawing.py', str(self.root), 'convert', '--name', 'flatness',
                '--converter', tool('dxf2dwg'), '--reader', tool('dwgread')]
        with patch('sys.argv', args), patch('deliver_drawing.autocad_2019_console', return_value=None):
            main()
        drawing = read_drawing(self.root / 'readback.dxf')
        report = json.loads((self.root / 'readback.json').read_text(encoding='utf-8'))
        self.assert_reading(self.back, drawing, report['dimensions'])
        labels = inspect_files(self.root / 'readback.dxf')['dimensions']
        self.assertEqual({row['status'] for row in labels}, {'一致'})


if __name__ == '__main__':
    unittest.main()
