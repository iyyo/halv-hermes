"""项目多组法兰端视图：原图孔序、方向示意与按分度圆降序输出的候选。"""

import json
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from ezdxf.lldxf.const import DIM_ANGULAR_3P, DIM_LINEAR

from deliver_drawing import build_dxf, converter_input, read_drawing, read_dwg, run
from test_cad_flange_candidate import read
from test_cad_section import tool


ROOT = Path(__file__).resolve().parents[3]
MANIFEST = """
import { readFileSync } from 'node:fs'
import { flangeManifest } from './apps/desktop/src/cad-flange-manifest.ts'
const flange = { drawingId: '6de31263-2a85-4d41-affc-2618259e944d', recipe: JSON.parse(readFileSync(0, 'utf8')) }
process.stdout.write(JSON.stringify({ ...flangeManifest(flange), flange }))
"""


def project(folder: Path, angles: tuple[float, float], pitches: tuple[int, int], extra_count=8) -> Path:
    extra = dict(id='g2', holeCount=extra_count, holeDiameter=10, pitchDiameter=pitches[1],
                 startAngleDegrees=angles[1], direction='counterclockwise')
    recipe = dict(units='mm', outerDiameter=240, boreDiameter=80, holeCount=4, holeDiameter=18,
                  pitchDiameter=pitches[0], startAngleDegrees=angles[0], direction='clockwise',
                  additionalGroups=[extra])
    result = subprocess.run(['node', '--import', 'tsx', '--input-type=module', '-e', MANIFEST],
                            input=json.dumps(recipe).encode(), cwd=ROOT, stdout=subprocess.PIPE,
                            timeout=30, check=True)
    (folder / 'input.json').write_bytes(result.stdout)
    source = folder / 'project.dxf'
    with patch('deliver_drawing.cad_symbol_font_path', return_value=Path('STXIHEI.TTF')):
        build_dxf(folder, source, Path('simhei.ttf'))
    return source


class GroupAngleTests(unittest.TestCase):
    def assert_groups(self, doc, angles, pitches):
        report = read(doc)
        self.assertNotIn('flangeCandidate', report)
        self.assertEqual(report['conflictCount'], 0)
        self.assertIn('flangeGroups', report, f'未识别项目多组法兰：{angles=}, {pitches=}')
        primary = report['flangeGroups']
        second, = primary['additionalGroups']
        self.assertEqual((primary['outerDiameter'], primary['boreDiameter']), (240, 80))
        order = sorted(range(2), key=pitches.__getitem__, reverse=True)
        self.assertEqual(primary.get('sourceOrder', [1, 2]), [index + 1 for index in order])
        for group, index in zip((primary, second), order):
            self.assertAlmostEqual(group['pitchDiameter'], pitches[index])
            self.assertAlmostEqual(group['holeDiameter'], (18, 10)[index])
            layer = ('HOLES', 'HOLES_EXTRA')[index]
            circles = [item for item in doc.modelspace().query('CIRCLE') if item.dxf.layer == layer]
            self.assertEqual(len(circles), (4, 8)[index])
            self.assertEqual(group['verifiedSelection'], {
                'firstHandle': circles[0].dxf.handle,
                'direction': ('clockwise', 'counterclockwise')[index],
            })
            step = (-90, 45)[index]
            expected = sorted(((angles[index] + i * step) % 360, c.dxf.handle) for i, c in enumerate(circles))
            self.assertEqual([hole['handle'] for hole in group['holes']], [handle for _, handle in expected])
            for item, (angle, _) in zip(group['holes'], expected):
                self.assertAlmostEqual(item['angleDegrees'], angle)

    def test_project_angles(self):
        for angles in [(0, 0), (22.5, -37.25), (270, 0), (0, 123.456), (180, -90),
                       (360, -360), (0.009, 179.991), (0.01, -179.99), (12.123456789, -345.678)]:
            with self.subTest(angles=angles), TemporaryDirectory() as tmp:
                pitches = (180, 120)
                self.assert_groups(read_drawing(project(Path(tmp), angles, pitches)), angles, pitches)

    @unittest.skipUnless(tool('dwgread') and tool('dxf2dwg'), '需要 LibreDWG')
    def test_reversed_pitch_dwg(self):
        for angles in [(0, 0), (-25.125, 312.5)]:
            with self.subTest(angles=angles), TemporaryDirectory() as tmp:
                folder = Path(tmp)
                pitches = (120, 180)
                source = project(folder, angles, pitches)
                dwg = folder / 'project.dwg'
                run(tool('dxf2dwg'), '--as', 'r2000', '-o', str(dwg), str(converter_input(source)))
                doc = read_dwg(tool('dwgread'), dwg, folder / 'readback.dxf')
                self.assert_groups(doc, angles, pitches)

    @unittest.skipUnless(tool('dwgread') and tool('dxf2dwg'), '需要 LibreDWG')
    def test_ten_hole_dwg_chord_arrows(self):
        with TemporaryDirectory() as tmp:
            folder = Path(tmp)
            source = project(folder, (90, 120), (180, 216), extra_count=6)
            doc = read_drawing(source)
            gap = 6.449179183409756
            for dim in doc.modelspace().query('DIMENSION'):
                if dim.dimtype == DIM_ANGULAR_3P:
                    arc, = dim.get_geometry_block().query('ARC')
                    arc.dxf.start_angle = gap
                    arc.dxf.end_angle = dim.get_measurement() - gap
            doc.saveas(source)
            dwg = folder / 'project.dwg'
            run(tool('dxf2dwg'), '--as', 'r2000', '-o', str(dwg), str(converter_input(source)))
            doc = read_dwg(tool('dwgread'), dwg, folder / 'readback.dxf')
            report = read(doc)
        self.assertEqual([item['status'] for item in report['dimensions']], ['一致'] * 8)
        self.assertEqual(report['conflictCount'], 0)
        self.assertNotIn('flangeCandidate', report)
        primary = report['flangeGroups']
        second, = primary['additionalGroups']
        self.assertEqual(primary['sourceOrder'], [2, 1])
        for group, angle, direction in [(primary, 120, 'counterclockwise'), (second, 90, 'clockwise')]:
            first, = [hole for hole in group['holes'] if hole['angleDegrees'] == angle]
            self.assertEqual(group['verifiedSelection'], {'firstHandle': first['handle'], 'direction': direction})
        self.assertEqual([(g['pitchDiameter'], g['holeDiameter'], len(g['holes'])) for g in (primary, second)],
                         [(216, 10, 6), (180, 18, 4)])

    def test_inside_arrows_require_matching_offsets(self):
        angles, pitches = (90, -120), (180, 120)
        with TemporaryDirectory() as tmp:
            doc = read_drawing(project(Path(tmp), angles, pitches))
            dims = [dim for dim in doc.modelspace().query('DIMENSION') if dim.dimtype == DIM_ANGULAR_3P]
            self.assertEqual(len(dims), 2)
            chord_gap = 6.449179183409756  # 实图箭长 3.24，半径 28.8
            for dim, angle in zip(dims, angles):
                arc, = dim.get_geometry_block().query('ARC')
                arc.dxf.start_angle = min(0, angle) + chord_gap
                arc.dxf.end_angle = max(0, angle) - chord_gap
            self.assert_groups(doc, angles, pitches)
            arc.dxf.end_angle = -6.445775195221762  # 仅另一端改为按弧长留角
            self.assertNotIn('flangeGroups', read(doc))

    def test_reject_tampered_angle_arc(self):
        angles, pitches = (22.5, -37.25), (120, 180)
        with TemporaryDirectory() as tmp:
            doc = read_drawing(project(Path(tmp), angles, pitches))
            self.assert_groups(doc, angles, pitches)
            first, _ = [dim for dim in doc.modelspace().query('DIMENSION') if dim.dimtype == DIM_ANGULAR_3P]
            # 只改可见的主弧，保留箭头延伸弧、标注定义点、缓存和文字。
            main, = [arc for arc in first.get_geometry_block().query('ARC')
                     if abs(arc.dxf.start_angle) < 1e-7 and abs(arc.dxf.end_angle - 22.5) < 1e-7]
            main.dxf.end_angle = 67.5
            report = read(doc)
            self.assertNotIn('flangeCandidate', report)
            self.assertIsNone(report.get('flangeGroups'))

    def test_reject_tampered_pattern(self):
        angles, pitches = (22.5, -37.25), (120, 180)
        with TemporaryDirectory() as tmp:
            source = project(Path(tmp), angles, pitches)
            self.assert_groups(read_drawing(source), angles, pitches)
            for change in ('首孔', '方向', '孔序', '射线', '角标定义点', '角标缺失', '孔径尺寸'):
                with self.subTest(change=change):
                    doc = read_drawing(source)
                    space = doc.modelspace()
                    notes = list(space.query('TEXT'))
                    angular = [dim for dim in space.query('DIMENSION') if dim.dimtype == DIM_ANGULAR_3P]
                    self.assertEqual(len(angular), 2)
                    if change == '首孔':
                        note = next(item for item in notes if item.dxf.text.startswith('G2 首孔'))
                        self.assertIn('-37.25°', note.dxf.text)
                        note.dxf.text = note.dxf.text.replace('-37.25°', '7.75°')
                    elif change == '方向':
                        note = next(item for item in notes if '逆时针均布' in item.dxf.text)
                        note.dxf.text = note.dxf.text.replace('逆时针均布', '顺时针均布')
                    elif change == '孔序':
                        a, b, *_ = space.query('CIRCLE[layer=="HOLES_EXTRA"]')
                        a.dxf.center, b.dxf.center = b.dxf.center, a.dxf.center
                    elif change == '射线':
                        space.query('LINE')[-1].dxf.end += (0.1, 0, 0)
                    elif change == '角标定义点':
                        angular[0].dxf.defpoint2 += (0, 1, 0)
                    elif change == '角标缺失':
                        space.delete_entity(angular[1])
                    else:
                        hole = [dim for dim in space.query('DIMENSION') if dim.dimtype == DIM_LINEAR][-1]
                        hole.dxf.defpoint2 += (1, 0, 0)
                        hole.dxf.defpoint3 += (1, 0, 0)
                    report = read(doc)
                    self.assertNotIn('flangeCandidate', report)
                    self.assertNotIn('flangeGroups', report)


if __name__ == '__main__':
    unittest.main()
