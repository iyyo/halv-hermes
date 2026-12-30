"""Read the desktop's revised flange geometry back from DXF, DWG and vector PDF."""

import json
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from ezdxf.layouts import Modelspace
from ezdxf.math import Vec2
from pypdf import PdfReader

from cad_section import dimension_label
from deliver_drawing import build_dxf, check_features, main, read_drawing, verify_readback
from test_cad_flange_group_angles import MANIFEST, ROOT
from test_cad_section import tool


def project(count: int, section: bool) -> dict:
    recipe = dict(units='mm', outerDiameter=200, boreDiameter=100, holeCount=count,
                  holeDiameter=18, pitchDiameter=150, startAngleDegrees=0, direction='counterclockwise')
    if section:
        recipe['thickness'] = 22.5
    return json.loads(subprocess.check_output(
        ['node', '--import', 'tsx', '--input-type=module', '-e', MANIFEST],
        input=json.dumps(recipe).encode(), cwd=ROOT, timeout=30))


def pdf_circles(path: Path) -> list[tuple[Vec2, float]]:
    """Recover circular strokes made of four cubic quadrants in the local PDF renderer."""
    page, = PdfReader(path).pages
    operations = page.get_contents().operations
    circles = []
    for index, (point, op) in enumerate(operations):
        if op != b'm':
            continue
        curve = operations[index + 1:index + 6]
        if [kind for _, kind in curve] != [b'c', b'c', b'c', b'c', b'S']:
            continue
        start, opposite = Vec2(point), Vec2(curve[1][0][-2:])
        center = (start + opposite) / 2
        circles.append((center, center.distance(start)))
    return circles


def change_pattern(space: Modelspace, case: str) -> None:
    holes = space.query('CIRCLE[layer=="HOLES"]')
    hole = holes.last
    if case in ('extra', 'other-layer'):
        layer = 'HOLES' if case == 'extra' else '0'
        space.add_circle(Vec2.from_deg_angle(45, 75), 9, dxfattribs={'layer': layer})
    elif case == 'missing':
        space.delete_entity(hole)
    elif case == 'duplicate':
        hole.dxf.center = holes[1].dxf.center
    elif case == 'angle':
        hole.dxf.center = hole.dxf.center.rotate_deg(1)
    elif case == 'pcd':
        hole.dxf.center = hole.dxf.center.normalize(76)
    elif case == 'diameter':
        hole.dxf.radius = 9.1
    elif case == 'pitch-circle':
        space.query('CIRCLE[layer=="CENTER"]').first.dxf.radius = 76
    else:
        raise ValueError(case)


class FlangeRevisionTests(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.source = self.root / 'source' / 'drawing.dxf'

    def build(self, count: int, section: bool) -> dict:
        request = project(count, section)
        (self.root / 'input.json').write_text(json.dumps(request), encoding='utf8')
        with patch('deliver_drawing.cad_symbol_font_path', return_value=Path('STXIHEI.TTF')):
            build_dxf(self.root, self.source, Path('simhei.ttf'))
        return request

    def convert(self, name: str):
        args = ['deliver_drawing.py', str(self.root), 'convert', '--name', name,
                '--converter', tool('dxf2dwg'), '--reader', tool('dwgread')]
        with patch('sys.argv', args), patch('deliver_drawing.autocad_2019_console', return_value=None):
            main()

    def assert_pattern(self, circles: list[tuple[Vec2, float]], count: int):
        self.assertEqual(len(circles), count + 2)
        outer, bore, *holes = sorted(circles, key=lambda item: -item[1])
        origin, radius = outer
        scale = radius / 100
        self.assertAlmostEqual(origin.distance(bore[0]), 0, places=5)
        self.assertAlmostEqual(bore[1] / scale, 50, places=5)
        expected = [Vec2.from_deg_angle(index * 360 / count, 75) for index in range(count)]
        for center, radius in holes:
            self.assertAlmostEqual(radius / scale, 9, places=5)
            position = (center - origin) / scale
            match = min(expected, key=position.distance)
            self.assertLess(position.distance(match), 1e-5)
            expected.remove(match)

    @unittest.skipUnless(os.name == 'nt' and tool('dxf2dwg') and tool('dwgread'), 'Requires Windows CAD fonts and LibreDWG')
    def test_three_revisions_reopen_with_matching_dwg_and_pdf_holes(self):
        for section in (False, True):
            for count in (4, 8, 12):
                with self.subTest(section=section, count=count):
                    request = self.build(count, section)
                    name = f'flange-{count}-{"section" if section else "end"}'
                    self.convert(name)
                    readback = self.root / 'readback.dxf'
                    drawing = read_drawing(readback)
                    check_features(request, drawing)
                    space = drawing.modelspace()
                    circles = [(Vec2(c.dxf.center), c.dxf.radius) for c in space.query('CIRCLE')
                               if c.dxf.layer in ('OUTLINE', 'HOLES')]
                    self.assert_pattern(circles, count)
                    labels = [dimension_label(dim)[2] for dim in space.query('DIMENSION')]
                    self.assertIn((f'{count}×Ø18',), labels)
                    self.assertIn(('PCD Ø150',), labels)
                    self.assertEqual(len(space.query('HATCH')), 4 if section else 0)
                    self.assertEqual(len(space.query('LINE[layer=="CENTER"]')), 5 if section else 0)
                    with patch('sys.argv', ['deliver_drawing.py', str(self.root), 'render', '--name', name]):
                        main()
                    self.assert_pattern(pdf_circles(self.root / f'{name}.pdf'), count)
                    readback.unlink()

    def test_reopened_views_reject_nonfirst_hole_and_pitch_errors(self):
        for section in (False, True):
            request = self.build(12, section)
            for case in ('extra', 'other-layer', 'missing', 'duplicate', 'angle', 'pcd', 'diameter', 'pitch-circle'):
                with self.subTest(section=section, case=case):
                    drawing = read_drawing(self.source)
                    change_pattern(drawing.modelspace(), case)
                    with self.assertRaisesRegex(ValueError, 'circle'):
                        check_features(request, drawing)

    def test_rejects_stale_labels_and_missing_section_evidence(self):
        request = self.build(12, True)
        for label in ('12×Ø18', 'PCD Ø150'):
            drawing = read_drawing(self.source)
            dim, = [dim for dim in drawing.modelspace().query('DIMENSION') if dimension_label(dim)[2] == (label,)]
            dim.get_geometry_block().query('MTEXT').first.text = '8×Ø18' if label.startswith('12') else 'PCD Ø152'
            with self.subTest(label=label), self.assertRaisesRegex(ValueError, 'flange label'):
                check_features(request, drawing)
        for query in ('HATCH', 'LWPOLYLINE[layer=="SECTION"]', 'LINE[layer=="CENTER"]'):
            drawing = read_drawing(self.source)
            space = drawing.modelspace()
            space.delete_entity(space.query(query).last)
            with self.subTest(query=query), self.assertRaisesRegex(ValueError, 'A-A|CENTER'):
                check_features(request, drawing)

    @unittest.skipUnless(tool('dxf2dwg') and tool('dwgread'), 'Requires LibreDWG')
    def test_conversion_rejects_wrong_holes_even_when_both_files_agree(self):
        self.build(12, True)
        original = self.source.with_name('original.dxf')
        self.source.rename(original)
        report = self.root / 'readback.json'
        readback = self.root / 'readback.dxf'
        for case, count in [('extra', 13), ('missing', 11), ('angle', 12), ('pcd', 12)]:
            with self.subTest(case=case):
                source = read_drawing(original)
                change_pattern(source.modelspace(), case)
                source.saveas(self.source)
                report.write_text('{}', encoding='utf8')
                reason = f'circle count: expected 12, got {count}' if count != 12 else 'displaced DWG circle hole-11-of-12'
                with self.assertRaisesRegex(ValueError, reason):
                    self.convert(case)
                restored = read_drawing(readback)
                verify_readback(read_drawing(self.source), restored)
                self.assertEqual(len(restored.modelspace().query('CIRCLE[layer=="HOLES"]')), count)
                self.assertFalse(report.exists())
                readback.unlink()
