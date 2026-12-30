"""Check the actual project A-A cutting plane before and after conversion."""

from copy import deepcopy
import json
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from ezdxf.math import Vec2

from deliver_drawing import build_dxf, check_features, converter_input, read_dwg, run
from test_cad_flange_group_angles import MANIFEST, ROOT
from test_cad_section import tool


def manifest(angle=90, multi=True, patterns=True):
    recipe = dict(units='mm', outerDiameter=240, boreDiameter=80, thickness=20,
                  holeCount=4, holeDiameter=18, pitchDiameter=180,
                  startAngleDegrees=angle, direction='clockwise')
    if multi:
        recipe['additionalGroups'] = [
            dict(id='g2', holeCount=6, holeDiameter=10, pitchDiameter=216,
                 startAngleDegrees=120, direction='counterclockwise')
        ]
    script = MANIFEST if patterns else MANIFEST.replace('flangeManifest(flange)', 'flangeManifest(flange, false)')
    return json.loads(subprocess.check_output(
        ['node', '--import', 'tsx', '--input-type=module', '-e', script],
        input=json.dumps(recipe).encode(), cwd=ROOT, timeout=30))


def item(request, key):
    return next(entity for entity in request['entities'] if entity.get('id') == key)


class CutAxisTests(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.source = self.root / 'source' / 'drawing.dxf'

    def build(self, request):
        (self.root / 'input.json').write_text(json.dumps(request), encoding='utf8')
        with patch('deliver_drawing.cad_symbol_font_path', return_value=Path('STXIHEI.TTF')):
            return build_dxf(self.root, self.source, Path('simhei.ttf'))

    def test_reversed_pitch_uses_g1_not_larger_g2(self):
        request = manifest()
        self.build(request)
        axis = item(request, 'cut-axis')
        self.assertLess(Vec2(axis['end']).distance((0, 126)), 1e-9)
        for end in (Vec2.from_deg_angle(120, 126), Vec2(126, 0), Vec2(0, -126), Vec2(0, 125.99)):
            with self.subTest(end=end), self.assertRaisesRegex(ValueError, 'cut-axis'):
                axis.update(start=list(-end), end=list(end))
                self.build(request)

    def test_legacy_without_reference_diagrams(self):
        for angle, multi in ((-37.5, False), (0, True), (360, False)):
            with self.subTest(angle=angle):
                request = manifest(angle, multi, patterns=False)
                drawing = self.build(request)
                self.assertFalse(any(row['id'].startswith('pattern-') for row in request['entities']))
                changed = deepcopy(request)
                item(changed, 'cut-axis')['start'][0] += 0.001
                with self.assertRaisesRegex(ValueError, 'cut-axis'):
                    check_features(changed, drawing)
                request['entities'].remove(item(request, 'cut-axis'))
                with self.assertRaisesRegex(ValueError, 'cut-axis'):
                    self.build(request)

    def test_first_hole_and_axis_must_agree_even_without_diagram(self):
        request = manifest(45, False, patterns=False)
        drawing = self.build(request)
        hole = item(request, 'hole-0-of-1')
        center = Vec2(hole['center'])
        circle, = [e for e in drawing.modelspace().query('CIRCLE[layer=="HOLES"]')
                   if e.dxf.center.distance(center) < 1e-9]
        circle.dxf.center = center.rotate_deg(1)
        with self.assertRaisesRegex(ValueError, 'first hole'):
            check_features(request, drawing)
        hole['center'] = list(circle.dxf.center.xy)
        with self.assertRaisesRegex(ValueError, 'first hole'):
            self.build(request)

    @unittest.skipUnless(tool('dwgread') and tool('dxf2dwg'), '需要 LibreDWG')
    def test_native_line_after_libredwg(self):
        request = manifest()
        self.build(request)
        dwg = self.root / 'section.dwg'
        run(tool('dxf2dwg'), '--as', 'r2000', '-o', str(dwg), str(converter_input(self.source)))
        drawing = read_dwg(tool('dwgread'), dwg, self.root / 'readback.dxf')
        check_features(request, drawing)
        space = drawing.modelspace()
        axis, = [e for e in space.query('LINE[layer=="CENTER"]') if e.dxf.end.distance((0, 126)) < 1e-9]
        for start, end in [((0, -126), (0, 126, 1)), ((0, -126), (0, 125)),
                           ((0, 126), (0, -126)), ((-126, 0), (126, 0))]:
            axis.dxf.start, axis.dxf.end = start, end
            with self.subTest(end=end), self.assertRaisesRegex(ValueError, 'native A-A cut-axis'):
                check_features(request, drawing)
        axis.dxf.start, axis.dxf.end = (0, -126), (0, 126)
        axis.dxf.invisible = 1
        with self.assertRaisesRegex(ValueError, 'native A-A cut-axis'):
            check_features(request, drawing)
        axis.dxf.invisible = 0
        space.add_line(axis.dxf.start, axis.dxf.end, dxfattribs={'layer': 'CENTER'})
        with self.assertRaisesRegex(ValueError, 'native A-A cut-axis'):
            check_features(request, drawing)
