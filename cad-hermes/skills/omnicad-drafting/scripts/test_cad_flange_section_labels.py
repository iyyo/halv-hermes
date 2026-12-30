"""项目通孔全剖复合尺寸，覆盖实际 DWG、独立 DXF 和篡改。"""

import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from cad_dwg_precision import inspect_files, precision_review
from cad_flange_section_labels import confirm_section_labels
from cad_pdf import render_pdf
from deliver_drawing import (build_dxf, cad_symbol_font_path, chinese_font_path,
                             converter_input, read_drawing, run)
from test_cad_flange_candidate import read
from test_cad_flange_cut_axis import manifest
from test_cad_section import tool


class SectionLabelsTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        temp = TemporaryDirectory()
        cls.addClassCleanup(temp.cleanup)
        cls.root = Path(temp.name)
        cls.source = cls.build(90)

    @classmethod
    def build(cls, angle):
        source = cls.root / f'section-{angle}.dxf'
        (cls.root / 'input.json').write_text(json.dumps(manifest(angle)), encoding='utf8')
        with patch('deliver_drawing.cad_symbol_font_path', return_value=Path('STXIHEI.TTF')):
            build_dxf(cls.root, source, Path('simhei.ttf'))
        return source

    def assert_no_candidate(self, report):
        self.assertNotIn('flangeCandidate', report)
        self.assertNotIn('flangeGroups', report)

    def assert_verified(self, report, count=6, total=9):
        self.assert_no_candidate(report)
        self.assertEqual(report['conflictCount'], 0)
        self.assertEqual([d['status'] for d in report['dimensions']], ['一致'] * total)
        labels = {r['labels'][0]['text']: r['labels'][0]['value'] for r in report['dimensions']}
        for text, value in [('PCD Ø180', 180), ('4×Ø18', 18), ('PCD Ø216', 216), (f'{count}×Ø10', 10)]:
            self.assertEqual(labels[text], value)

    def assert_unverified(self, doc):
        original = precision_review(doc)
        report = read(doc)
        self.assert_no_candidate(report)
        self.assertEqual(report['dimensions'], original['dimensions'])
        self.assertEqual(report['conflictCount'], original['conflictCount'])
        self.assertTrue(any(d['status'] == '待核' for d in report['dimensions']))

    @unittest.skipUnless(tool('dxf2dwg') and tool('dwgread'), '需要 LibreDWG')
    def test_dwg_alone_and_with_pdf(self):
        drawing = self.source.with_suffix('.dwg')
        pdf = self.source.with_suffix('.pdf')
        run(tool('dxf2dwg'), '--as', 'r2000', '-o', str(drawing), str(converter_input(self.source)))
        with patch.dict(os.environ, HALV_CAD_DWGREAD=tool('dwgread')):
            single = inspect_files(drawing)
            self.assert_verified(single)
            render_pdf(read_drawing(self.source), pdf, (chinese_font_path(), cad_symbol_font_path()), None)
            paired = inspect_files(drawing, pdf)
        self.assert_verified(paired)
        self.assertEqual(sum(bool(row.get('verifiedSectionLabel')) for row in paired['dimensions']), 4)
        self.assertEqual(single['sourceSha256'], paired['sourceSha256'])
        self.assertIn('pdfCandidates', paired)
        self.assertNotIn('pdfError', paired)

    def test_project_reversed_pitch_and_oblique_section(self):
        self.assert_verified(inspect_files(self.source))
        self.assert_verified(inspect_files(self.build(0)), total=8)
        self.assert_verified(inspect_files(self.build(-37.5)))

    def test_text_count_override_scale_and_measurement(self):
        for field in ('count', 'post', 'override', 'scale', 'native', 'hidden', 'suffix'):
            with self.subTest(field=field):
                doc = read_drawing(self.source)
                dim = doc.modelspace().query('DIMENSION')[3]
                text, = dim.get_geometry_block().query('TEXT MTEXT')
                if field == 'count':
                    text.text = '6×Ø18'
                    style = dim.override()
                    style['dimpost'] = '6×Ø<>'
                    style.commit()
                elif field == 'post':
                    style = dim.override()
                    style['dimpost'] = '5×Ø<>'
                    style.commit()
                elif field == 'override':
                    dim.dxf.text = '4×Ø18'
                elif field == 'scale':
                    style = dim.override()
                    style['dimlfac'] = 2
                    style.commit()
                elif field == 'native':
                    dim.dxf.actual_measurement = 17
                elif field == 'hidden':
                    text.dxf.invisible = 1
                else:
                    text.text = '4×Ø18 REF'
                self.assert_unverified(doc)

    def test_wrong_origin_with_same_measurement(self):
        for index in (2, 3, 4, 5, 6):
            with self.subTest(index=index):
                doc = read_drawing(self.source)
                dim = doc.modelspace().query('DIMENSION')[index]
                dim.dxf.defpoint2 += (0.1, 0, 0)
                dim.dxf.defpoint3 += (0.1, 0, 0)
                self.assert_unverified(doc)

    def test_profile_axis_hatch_and_group_evidence(self):
        for case in ('wall', 'hatch', 'axis', 'cut', 'hole', 'pitch', 'angle', 'note', 'hidden', 'nts', 'extra'):
            with self.subTest(case=case):
                doc = read_drawing(self.source)
                space = doc.modelspace()
                if case == 'wall':
                    wall = space.query('LWPOLYLINE[layer=="SECTION"]')[2]
                    wall[1] = (80, -260)
                elif case == 'hatch':
                    hatch = space.query('HATCH')[2]
                    hatch.paths[0].vertices[1] = (80, -260, 0)
                elif case == 'axis':
                    space.query('LINE[layer=="CENTER"]')[-1].dxf.start += (1, 0, 0)
                elif case == 'cut':
                    space.query('LINE[layer=="CENTER"]')[0].dxf.end = (126, 0)
                elif case == 'hole':
                    space.query('CIRCLE[layer=="HOLES"]')[0].dxf.center += (1, 0, 0)
                elif case == 'pitch':
                    space.query('CIRCLE[layer=="CENTER"]')[0].dxf.radius += 0.1
                elif case == 'angle':
                    space.query('LINE[layer=="DIMENSIONS"]')[-1].dxf.end += (1, 0, 0)
                elif case == 'note':
                    space.query('TEXT')[-1].dxf.text = 'G2 首孔 121°（+X 起算）逆时针排孔'
                elif case == 'hidden':
                    doc.layers.get('HATCH').off()
                elif case == 'nts':
                    doc.layout().add_text('NTS')
                else:
                    space.add_line((0, 0), (1, 1))
                self.assert_unverified(doc)

    def test_eccentric_chord_is_not_a_diameter(self):
        # G2 距离剖切轴 2°，只切到孔弦，G2 直径仍须落在端视首孔。
        path = self.build(118)
        self.assert_verified(inspect_files(path))
        doc = read_drawing(path)
        space = doc.modelspace()
        self.assertEqual(len(space.query('HATCH')), 6)
        dim = space.query('DIMENSION')[6]
        edges = sorted({round(x, 10) for poly in space.query('LWPOLYLINE[layer=="SECTION"]')
                        for x, _ in poly.vertices() if 99 < x < 120})
        left, right = edges
        self.assertLess(right - left, 10)
        dim.dxf.defpoint2, dim.dxf.defpoint3 = (left, -260), (right, -260)
        dim.dxf.actual_measurement = right - left
        text, = dim.get_geometry_block().query('TEXT MTEXT')
        text.text = f'6×Ø{right - left:.6f}'
        self.assert_unverified(doc)

    def test_incomplete_never_promoted(self):
        doc = read_drawing(self.source)
        for flag in ({'incomplete': True}, {'viewMatchesIncomplete': True}, {'titleEvidence': {'incomplete': True}}):
            report = {**precision_review(doc), **flag}
            confirm_section_labels(doc, report)
            self.assertEqual(sum(r['status'] == '待核' for r in report['dimensions']), 4)
