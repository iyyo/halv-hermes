"""Desktop flange manifests through DXF, DWG and independent position readback."""

from copy import deepcopy
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from ezdxf.math import Vec2, Vec3

from cad_dwg_precision import inspect_files, precision_review
from cad_flange_position import prepare_position
from cad_flange_section_labels import confirm_section_labels
from cad_readback import dimension_readings, prepare_readback, read_drawing
from deliver_drawing import build_dxf, check_features, main, verify_readback
from test_cad_flange_cut_axis import item
from test_cad_flange_flatness import project
from test_cad_section import tool
from test_cad_surface import frame as generic_frame


def position(group='g1', tolerance=0.1, *datums):
    return dict(groupId=group, tolerance=tolerance, original=' 孔组位置度 ',
                datums=list(datums) or [dict(label='A', feature='front'), dict(label='B', feature='boreAxis')])


def extra(count=6, key='g2', **options):
    return dict(id=key, holeCount=count, holeDiameter=10, pitchDiameter=216, startAngleDegrees=120,
                direction='counterclockwise', **options)


class PositionTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.mixed = project('back', position=position())
        cls.second = project(None, position=position('g2', 0.000001, dict(label='BB', feature='outerAxis'),
                                                     dict(label='Z', feature='back')),
                             startAngleDegrees=-37.5, additionalGroups=[extra()])
        cls.located = project('front', position=position('g7', 1e6, dict(label='R', feature='holeAxis', groupId='g1'),
                                                         dict(label='M', feature='back'), dict(label='AX', feature='outerAxis')),
                              holeCount=1, additionalGroups=[extra(key='g7')])

    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.dxf = self.root / 'source' / 'drawing.dxf'

    def build(self, request):
        (self.root / 'input.json').write_text(json.dumps(request), encoding='utf-8')
        with patch('deliver_drawing.cad_symbol_font_path', return_value=Path('STXIHEI.TTF')):
            source = build_dxf(self.root, self.dxf, Path('simhei.ttf'))
        drawing = read_drawing(self.dxf)
        verify_readback(source, drawing)
        check_features(request, drawing)
        return drawing

    def assert_position(self, request, drawing, rows):
        frame = item(request, 'position-dimension')
        symbol, value = frame['cells'][:2]
        x, y = frame['insert']
        anchor = [x + symbol['width'] + value['width'] / 2, y + frame['height'] / 2]
        row, = [row for row in rows if row['dimensionId'] == frame['id']]
        text = drawing.entitydb[row['handle']]
        self.assertEqual(text.dxftype(), 'TEXT')
        self.assertEqual(text.dxf.text, value['value'])
        self.assertEqual(row['value'], request['flange']['recipe']['position']['tolerance'])
        self.assertEqual(row['anchor'], anchor)
        self.assertLess(Vec2(text.dxf.align_point).distance(anchor), 1e-9)
        self.assertEqual(len({r['handle'] for r in rows}), len(rows))
        self.assertEqual([r['dimensionId'] for r in rows], [e['id'] for e in request['entities']
                         if e['type'] in ('linear_dimension', 'angular_dimension', 'feature_control_frame')])

    def test_position_with_flatness_rotated_outer_and_stable_group_ids(self):
        for request in (self.mixed, self.second, self.located):
            with self.subTest(group=request['flange']['recipe']['position']['groupId']):
                drawing = self.build(request)
                rows = dimension_readings(prepare_readback(self.root), drawing)
                self.assert_position(request, drawing, rows)

    def test_primary_blind_pattern_and_independent_locator(self):
        request = project(None, kind='blind', boreDiameter=0, blindHole=dict(face='back', depth=8, tipDepth=2),
                          position=position('g1', 0.032, dict(label='T', feature='holeAxis', groupId='g9')),
                          additionalGroups=[extra(1, 'g9')])
        drawing = self.build(request)
        self.assert_position(request, drawing, dimension_readings(prepare_readback(self.root), drawing))

    def test_narrow_raised_face_recess_and_rear_group(self):
        body = dict(outerDiameter=200, boreDiameter=60, holeDiameter=12, pitchDiameter=160, startAngleDegrees=0)
        pin = dict(id='g9', holeCount=1, holeDiameter=8, pitchDiameter=100, startAngleDegrees=45, direction='clockwise')
        rear = dict(pin, id='g42', holeCount=5, pitchDiameter=128, startAngleDegrees=11,
                    blindHole=dict(face='back', depth=5, tipDepth=1))
        recess = dict(pin, id='g207', holeCount=6, counterbore=dict(diameter=13, depth=5, face='back'))
        narrow = project(None, **body, position=position(), raisedFace=dict(diameter=197, height=2, face='front'),
                         blindHole=dict(face='back', depth=8, tipDepth=0))
        stopped = project(None, **body, position=position('g42', 0.1, *position()['datums'],
                          dict(label='C', feature='holeAxis', groupId='g9')), additionalGroups=[pin, rear])
        stepped = project('back', **body, holeCount=1, additionalGroups=[recess],
                          position=position('g207', 999999.999999, dict(label='AA', feature='holeAxis', groupId='g1')))
        for request in (narrow, stopped, stepped):
            drawing = self.build(request)
            self.assert_position(request, drawing, dimension_readings(prepare_readback(self.root), drawing))
        leader = item(stepped, 'position-leader')
        leader['targetId'] = leader['targetId'].replace('g207-hole-', 'g207-counterbore-hole-')
        with self.assertRaises(ValueError):
            prepare_position(stepped)

    def test_moved_axis_marker_and_extension_cannot_substitute_for_diameter(self):
        changed = deepcopy(self.mixed)
        mark = item(changed, 'position-datum-B')
        extension = item(changed, mark['targetId'])
        for value in (mark['point'], mark['base'], extension['start'], extension['end']):
            value[0] += 2
        with self.assertRaisesRegex(ValueError, 'misses bore diameter'):
            self.build(changed)

    def test_endpoints_survive_recomputed_baselines_and_reordered_measurements(self):
        drawing = self.build(self.mixed)
        space = drawing.modelspace()
        for text in space.query('TEXT[layer=="DIMENSIONS"]'):
            text.dxf.insert += (1, 2, 0)
        for leader in space.query('LEADER'):
            leader.dxf.discard('has_hookline')
        rows = dimension_readings(prepare_readback(self.root)[::-1], drawing)
        self.assert_position(self.mixed, drawing, rows[::-1])

    def test_plain_section_does_not_count_symbol_or_dividers_as_pattern_geometry(self):
        for request in (self.mixed, self.second, self.located):
            self.build(request)
            rows = inspect_files(self.dxf)['dimensions']
            self.assertEqual({row['status'] for row in rows}, {'一致'})
            self.assertEqual(sum(bool(r.get('verifiedSectionLabel')) for r in rows), 2 if request is self.mixed else 4)

    def test_native_edits_block_dwg_readings_and_unlinked_section_confirmation(self):
        self.build(self.mixed)
        items = prepare_readback(self.root)
        leader = item(self.mixed, 'position-leader')
        target = item(self.mixed, leader['targetId'])
        marker = item(self.mixed, 'position-datum-A')
        for change in ('symbol', 'cross-x', 'cross-y', 'divider', 'border', 'triangle', 'datum', 'box', 'order',
                       'value', 'style', 'alignment', 'duplicate', 'hidden', 'origin', 'bend', 'end', 'arrow',
                       'extension', 'hole', 'note', 'side', 'face'):
            drawing = read_drawing(self.dxf)
            space = drawing.modelspace()
            lines = space.query('LINE[layer=="DIMENSIONS"]')
            polys = space.query('LWPOLYLINE[layer=="DIMENSIONS"]')
            labels = space.query('TEXT[layer=="DIMENSIONS"]')
            value = next(t for t in labels if t.dxf.text == 'Ø0.1')
            native = next(e for e in space.query('LEADER') if Vec2(e.vertices[0]).distance(leader['point']) < 1e-9)
            if change == 'symbol':
                space.query('CIRCLE[layer=="DIMENSIONS"]')[0].dxf.radius *= 0.8
            elif change in ('cross-x', 'cross-y', 'divider', 'extension'):
                index = {'cross-x': 1, 'cross-y': 2, 'divider': 3, 'extension': 7}[change]
                lines[index].dxf.start += (0.1, 0, 0)
            elif change in ('border', 'triangle', 'box'):
                polys[{'border': 2, 'triangle': 3, 'box': 4}[change]].closed = False
            elif change == 'datum':
                next(t for t in labels if t.dxf.text == 'A' and t.dxf.style == 'CADSymbols').dxf.invisible = 1
            elif change == 'order':
                a, b = [t for t in labels if t.dxf.style == 'Standard' and t.dxf.text in ('A', 'B')]
                a.dxf.text, b.dxf.text = 'B', 'A'
            elif change == 'value':
                value.dxf.text = '0.1'
            elif change == 'style':
                value.dxf.style = 'Standard'
            elif change == 'alignment':
                value.dxf.align_point += (0.1, 0, 0)
            elif change == 'duplicate':
                space.add_entity(value.copy())
            elif change == 'hidden':
                drawing.layers.get('DIMENSIONS').off()
            elif change == 'arrow':
                native.dxf.has_arrowhead = 0
            elif change in ('origin', 'bend', 'end'):
                index = ('origin', 'bend', 'end').index(change)
                native.vertices[index] = Vec3(native.vertices[index]) + (0.1, 0, 0)
            elif change == 'hole':
                circle = next(c for c in space.query('CIRCLE') if c.dxf.center.distance(target['center']) < 1e-9)
                circle.dxf.center += (1, 0, 0)
            elif change == 'note':
                next(t for t in space.query('TEXT') if t.dxf.text == 'G1  4 孔').dxf.text = 'G1  5 孔'
            elif change == 'side':
                next(t for t in space.query('TEXT') if t.dxf.text == '正面').dxf.text = '背面'
            else:
                points = item(self.mixed, marker['targetId'])['points']
                face = next(p for p in space.query('LWPOLYLINE') if list(p.vertices()) == list(map(tuple, points)))
                space.delete_entity(face)
            with self.subTest(change=change):
                with self.assertRaises(ValueError):
                    dimension_readings(items, drawing)
                with self.assertRaises(ValueError):
                    check_features(self.mixed, drawing)
                report = precision_review(drawing)
                confirm_section_labels(drawing, report)
                self.assertFalse(any(row.get('verifiedSectionLabel') for row in report['dimensions']))

    def test_invalid_specs_and_deletion_residue(self):
        for change in [dict(tolerance=t) for t in (True, 0, -0.1, 1.0000001, 1000001)] + [
                dict(original=' '), dict(original='x' * 257), dict(groupId='g2'), dict(datums=[]),
                dict(datums=[dict(label='AAA', feature='front')]), dict(datums=[dict(label='b', feature='front')]),
                dict(datums=[dict(label='A', feature='front'), dict(label='A', feature='boreAxis')]),
                dict(datums=[dict(label='X', feature='back'), dict(label='Y', feature='front')]),
                dict(datums=[dict(label='X', feature='boreAxis'), dict(label='Y', feature='outerAxis')]),
                dict(datums=[dict(label='A', feature='front', groupId='g1')]),
                dict(datums=[dict(label='A', feature='holeAxis', groupId='g1')])]:
            request = deepcopy(self.mixed)
            request['flange']['recipe']['position'].update(change)
            with self.subTest(change=change), self.assertRaises(ValueError):
                prepare_position(request)
        for key in ('thickness', 'position', 'nested', 'bore', 'taper'):
            request = deepcopy(self.mixed)
            recipe = request['flange']['recipe']
            if key == 'nested':
                recipe['additionalGroups'] = [extra(position=position())]
            elif key == 'bore':
                recipe.update(kind='blind', boreDiameter=0)
            elif key == 'taper':
                recipe['taperPin'] = {}
            else:
                del recipe[key]
            with self.subTest(key=key), self.assertRaises(ValueError):
                prepare_position(request)
        for operation in ('counterbore', 'countersink', 'taperPin', 'blindHole'):
            request = deepcopy(self.located)
            request['flange']['recipe'][operation] = {}
            with self.subTest(operation=operation), self.assertRaises(ValueError):
                prepare_position(request)

    def test_manifest_binding_rejects_wrong_faces_groups_frames_and_sources(self):
        drawing = self.build(self.mixed)
        for change in ('leader', 'annotation', 'target', 'symbol', 'value', 'order', 'source', 'duplicate',
                       'links', 'statement', 'label', 'feature', 'face', 'extension', 'group'):
            request = deepcopy(self.mixed)
            frame = item(request, 'position-dimension')
            cells = frame['cells']
            leader = item(request, 'position-leader')
            ref = next(r for r in request['requirements'] if r['id'] == 'position')
            if change == 'leader':
                request['entities'].remove(leader)
            elif change == 'annotation':
                leader['annotationId'] = 'flatness-dimension'
            elif change == 'target':
                leader['targetId'] = 'pitch-circle'
            elif change == 'symbol':
                cells[0]['symbol'] = 'flatness'
            elif change == 'value':
                cells[1]['value'] = 'Ø0.10'
            elif change == 'order':
                cells[2], cells[3] = cells[3], cells[2]
            elif change == 'source':
                item(request, 'position-extension-B')['source'] = 'bore'
            elif change == 'duplicate':
                request['entities'].append(frame)
            elif change == 'links':
                ref['entities'].remove('hole-0-of-1')
            elif change == 'statement':
                ref['statement'] = ref['statement'].replace('Ø', '')
            elif change == 'label':
                item(request, 'position-datum-B')['datum'] = 'C'
            elif change == 'feature':
                item(request, 'position-datum-A')['targetId'] = 'position-extension-B'
            elif change == 'face':
                request['flange']['recipe']['position']['datums'][0]['feature'] = 'back'
                ref['statement'] = ref['statement'].replace('正面', '背面')
                ref['entities'][ref['entities'].index('section-front')] = 'section-back'
            elif change == 'extension':
                item(request, 'position-extension-B')['start'][0] += 1
            else:
                item(request, 'position-group-note')['text'] = 'G2  4 孔'
            with self.subTest(change=change), self.assertRaises(ValueError):
                check_features(request, drawing)

    def test_generic_same_id_and_legacy_flange_have_no_position_reading(self):
        request = generic_frame()
        request['entities'][1]['id'] = request['entities'][0]['annotationId'] = 'position-dimension'
        self.build(request)
        self.assertIsNone(prepare_readback(self.root))
        drawing = self.build(project(None))
        rows = dimension_readings(prepare_readback(self.root), drawing)
        self.assertEqual(len(rows), len(drawing.modelspace().query('DIMENSION')))

    @unittest.skipUnless(tool('dxf2dwg') and tool('dwgread'), 'Requires LibreDWG')
    def test_real_dwg_reports_the_centered_diameter_text(self):
        self.assert_converted(self.mixed)

    @unittest.skipUnless(tool('dxf2dwg') and tool('dwgread'), 'Requires LibreDWG')
    def test_three_patterns_share_a_pitch_circle_and_keep_independent_dwg_labels(self):
        locating = dict(id='g2', holeCount=1, holeDiameter=8, pitchDiameter=150,
                        startAngleDegrees=45, direction='counterclockwise')
        controlled = dict(locating, id='g3', holeCount=2, holeDiameter=12, startAngleDegrees=135)
        spec = position('g3', 0.05, *position()['datums'], dict(label='C', feature='holeAxis', groupId='g2'))
        shared = project('front', outerDiameter=200, boreDiameter=100, pitchDiameter=150, thickness=24,
                         direction='counterclockwise', startAngleDegrees=0, position=spec,
                         additionalGroups=[locating, controlled])
        self.assert_converted(shared)

    def assert_converted(self, request):
        self.build(request)
        args = ['deliver_drawing.py', str(self.root), 'convert', '--name', 'position',
                '--converter', tool('dxf2dwg'), '--reader', tool('dwgread')]
        with patch('sys.argv', args), patch('deliver_drawing.autocad_2019_console', return_value=None):
            main()
        restored = read_drawing(self.root / 'readback.dxf')
        payload = json.loads((self.root / 'readback.json').read_text(encoding='utf-8'))
        self.assert_position(request, restored, payload['dimensions'])
        rows = inspect_files(self.root / 'readback.dxf')['dimensions']
        self.assertEqual({row['status'] for row in rows}, {'一致'})
