"""严格单组通孔模板：项目生成、实图回读与证据失效。"""

import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from cad_dwg_precision import inspect_files, precision_review
from cad_flange_section_labels import confirm_section_labels
from deliver_drawing import build_dxf, converter_input, read_drawing, run
from test_cad_flange_candidate import read
from test_cad_flange_cut_axis import manifest
from test_cad_section import tool


SAMPLES = Path(__file__).resolve().parents[3] / '.codex'
READER = tool('dwgread')


class SingleSectionTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        temp = TemporaryDirectory()
        cls.addClassCleanup(temp.cleanup)
        cls.root = Path(temp.name)
        cls.source = cls.build(90)

    @classmethod
    def build(cls, angle):
        source = cls.root / f'section-{angle}.dxf'
        request = manifest(angle, multi=False)
        (cls.root / 'input.json').write_text(json.dumps(request), encoding='utf8')
        with patch('deliver_drawing.cad_symbol_font_path', return_value=Path('STXIHEI.TTF')):
            build_dxf(cls.root, source, Path('simhei.ttf'))
        return source

    def assert_verified(self, report, total, pitch=180, hole=18, count=4):
        self.assertNotIn('flangeCandidate', report)
        self.assertNotIn('flangeGroups', report)
        self.assertEqual(report['conflictCount'], 0)
        self.assertEqual([r['status'] for r in report['dimensions']], ['一致'] * total)
        marked = [r['labels'][0] for r in report['dimensions'] if r.get('verifiedSectionLabel') is True]
        self.assertEqual([(label['text'], label['value']) for label in marked],
                         [(f'PCD Ø{pitch}', pitch), (f'{count}×Ø{hole}', hole)])

    def test_project_dxf(self):
        self.assert_verified(inspect_files(self.source), 6)
        for angle, total in [(0, 5), (180, 5), (-37.5, 6)]:
            with self.subTest(angle=angle):
                self.assert_verified(inspect_files(self.build(angle)), total)

    @unittest.skipUnless(READER and tool('dxf2dwg'), '需要 LibreDWG')
    def test_generated_dwg(self):
        dwg = self.root / 'rotated.dwg'
        run(tool('dxf2dwg'), '--as', 'r2000', '-o', str(dwg), str(converter_input(self.source)))
        with patch.dict(os.environ, HALV_CAD_DWGREAD=READER):
            self.assert_verified(inspect_files(dwg), 6)

    @unittest.skipUnless(READER and (SAMPLES / 'HALV-CAD-B494AV').exists()
                         and (SAMPLES / 'HALV-CAD-Dn5abS').exists(), '需要历史单组全剖及 LibreDWG')
    def test_local_dwg_and_pdf(self):
        for key, count, pitch, diameter in [('B494AV', 4, 160, 12), ('Dn5abS', 2, 75, 3)]:
            with self.subTest(key=key), patch.dict(os.environ, HALV_CAD_DWGREAD=READER):
                dwg = SAMPLES / f'HALV-CAD-{key}' / f'法兰端视图-{count}孔-A-A全剖.dwg'
                self.assert_verified(inspect_files(dwg), 5, pitch, diameter, count)
                paired = inspect_files(dwg, dwg.with_suffix('.pdf'))
                self.assertNotIn('pdfError', paired)
                self.assertIn('pdfSha256', paired)
                self.assert_verified(paired, 5, pitch, diameter, count)

    def test_missing_or_contradictory_evidence(self):
        for case in ('cut', 'circle', 'pitch', 'count', 'direction', 'angle', 'origin', 'wall', 'hatch',
                     'hidden', 'extra', 'paper', 'scale', 'native', 'unit', 'no-note'):
            with self.subTest(case=case):
                doc = read_drawing(self.source)
                space = doc.modelspace()
                dim = space.query('DIMENSION')[3]
                if case == 'cut':
                    space.query('LINE[layer=="CENTER"]')[0].dxf.start += (0, 1, 0)
                elif case == 'circle':
                    space.query('CIRCLE[layer=="HOLES"]')[1].dxf.radius -= 1
                elif case == 'pitch':
                    space.query('CIRCLE[layer=="CENTER"]')[0].dxf.center += (0.1, 0, 0)
                elif case == 'count':
                    dim.get_geometry_block().query('MTEXT')[0].text = '6×Ø18'
                elif case == 'direction':
                    space.query('TEXT')[-1].dxf.text = 'G1 首孔 90°（+X 起算）逆时针排孔'
                elif case == 'angle':
                    space.query('LINE[layer=="DIMENSIONS"]')[-1].dxf.end += (0, 1, 0)
                elif case == 'origin':
                    dim.dxf.defpoint2 += (0.01, 0, 0)
                    dim.dxf.defpoint3 += (0.01, 0, 0)
                elif case == 'wall':
                    space.query('LWPOLYLINE[layer=="SECTION"]')[2][1] = (80, -260)
                elif case == 'hatch':
                    space.query('HATCH')[2].paths[0].vertices[1] = (80, -260, 0)
                elif case == 'hidden':
                    doc.layers.get('CUT').off()
                elif case == 'extra':
                    space.add_circle((0, 0), 5, dxfattribs={'layer': 'HOLES'})
                elif case == 'paper':
                    doc.layout().add_text('M18 TAP')
                elif case == 'scale':
                    style = dim.override()
                    style['dimlfac'] = 2
                    style.commit()
                elif case == 'native':
                    dim.dxf.actual_measurement = 17
                elif case == 'unit':
                    doc.units = 1
                else:
                    space.delete_entity(space.query('TEXT')[-1])
                report = read(doc)
                self.assertEqual(report['dimensions'], precision_review(doc)['dimensions'])
                self.assertNotIn('flangeCandidate', report)
                self.assertNotIn('flangeGroups', report)

    def test_incomplete(self):
        doc = read_drawing(self.source)
        report = precision_review(doc)
        report['incomplete'] = True
        confirm_section_labels(doc, report)
        self.assertEqual(sum(row['status'] == '待核' for row in report['dimensions']), 2)
