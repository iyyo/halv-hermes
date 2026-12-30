"""DXF 直读、跨视图定位及检验草稿共用的原图边界。"""

from hashlib import sha256
import json
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import ezdxf
from pypdf import PdfWriter

from cad_dwg_precision import inspect_files
from cad_external_sheet import sheet
from cad_view_preview import preview
from deliver_drawing import read_dwg
import test_cad_external_views as views
from test_cad_external_sheet import payload
from test_cad_flange_candidate import end
from test_cad_flange_candidate_groups import ring
from test_cad_pdf_evidence import REFERENCE
from test_cad_section import tool


SCRIPT = Path(__file__).resolve().with_name('cad_dwg_precision.py')
RINGS = SCRIPT.parents[3] / '.codex/A10-20261227/rings.dxf'


class DxfTests(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.source = Path(folder.name) / '原始图.DXF'
        env = patch.dict(os.environ)
        env.start()
        self.addCleanup(env.stop)
        os.environ.pop('HALV_CAD_DWGREAD', None)

    def cli(self, script, *args, data=None):
        return subprocess.run([sys.executable, '-B', str(SCRIPT.with_name(script)), str(self.source), *args],
                              input=json.dumps(data, ensure_ascii=False).encode(), capture_output=True,
                              timeout=45, check=True).stdout

    def test_ascii_binary_and_cli(self):
        doc = ezdxf.new(units=4)
        end(doc.modelspace())
        ring(doc.modelspace())
        for fmt in ('asc', 'bin'):
            with self.subTest(fmt=fmt):
                doc.saveas(self.source, fmt=fmt)
                original = self.source.read_bytes()
                report = inspect_files(self.source)
                self.assertEqual(report['sourceSha256'], sha256(original).hexdigest())
                self.assertEqual(report['units'], 4)
                self.assertNotIn('flangeCandidate', report)
                group = report['flangeGroups']
                self.assertEqual((group['pitchDiameter'], group['additionalGroups'][0]['pitchDiameter']), (150, 120))
                self.assertEqual(json.loads(self.cli(SCRIPT.name)), report)
                self.assertEqual(self.source.read_bytes(), original)

    @unittest.skipUnless(RINGS.is_file() or (RINGS.with_suffix('.dwg').is_file() and tool('dwgread')), '需要 rings 样图')
    def test_rings_sample(self):
        source = RINGS
        if not source.is_file():
            source = self.source.with_name('rings.dxf')
            read_dwg(tool('dwgread'), RINGS.with_suffix('.dwg'), source)
        report = inspect_files(source)
        group = report['flangeGroups']
        extra, = group['additionalGroups']
        self.assertEqual((group['pitchDiameter'], len(group['holes'])), (180, 4))
        self.assertEqual((extra['pitchDiameter'], len(extra['holes'])), (120, 6))

    @unittest.skipUnless(REFERENCE.is_file(), '需要 RX 参考 PDF')
    def test_original_units_conflict_and_pdf(self):
        doc = ezdxf.new('R2000', setup=True, units=1)
        space = doc.modelspace()
        circle = space.add_circle((0, 0), 3.25)
        dim = space.add_diameter_dim(center=(0, 0), radius=3.25, angle=0, text='7')
        dim.render()
        doc.saveas(self.source)
        report = inspect_files(self.source, REFERENCE)
        self.assertEqual(report['units'], 1)
        self.assertEqual(report['pdfSha256'], sha256(REFERENCE.read_bytes()).hexdigest())
        self.assertEqual(report['titleEvidence']['pdfPageText'], [True])
        self.assertEqual(report['conflictCount'], 1)
        row, = report['dimensions']
        self.assertEqual(row['circles'], [{'handle': circle.dxf.handle, 'value': 6.5}])
        self.assertEqual(row['status'], '显示值差异')
        index, = row['pdfCandidateIndices']
        self.assertEqual(report['pdfCandidates'][index]['value'], 6.5)

    def test_pdf_page_limit_without_conflicts(self):
        doc = ezdxf.new(units=4)
        end(doc.modelspace())
        doc.saveas(self.source)
        pdf = self.source.with_suffix('.pdf')
        for count in (0, 50, 51):
            with self.subTest(count=count):
                writer = PdfWriter()
                for _ in range(count):
                    writer.add_blank_page(width=200, height=200)
                writer.write(pdf)
                original = pdf.read_bytes()
                result = inspect_files(self.source, pdf)
                self.assertEqual(pdf.read_bytes(), original)
                self.assertEqual(result['pdfSha256'], sha256(original).hexdigest())
                self.assertEqual(result['conflictCount'], 0)
                titles = result['titleEvidence']
                if count == 50:
                    self.assertEqual(titles['pdfPageText'], [False] * count)
                    self.assertNotIn('incomplete', titles)
                    self.assertIn('flangeCandidate', result)
                else:
                    self.assertTrue(titles['incomplete'])
                    self.assertIn('pdfError', result)
                    self.assertNotIn('pdfPageText', titles)

    def test_dxf_projections_text_and_sheet(self):
        fixture = views.ExternalViewTests()
        fixture.setUp()
        fixture.end.add_text(r'\U+7AEF\U+9762精加工', height=2.5, dxfattribs={'insert': (-20, 12)})
        fixture.doc.saveas(self.source)
        report = inspect_files(self.source)
        digest = report['sourceSha256']
        match = next(m for m in report['viewMatches'] if m['diameter'] == 8)
        image = self.cli('cad_view_preview.py', digest, data=match)
        self.assertTrue(image.startswith(b'\x89PNG\r\n\x1a\n'))
        data = payload([match])
        output = json.loads(self.cli('cad_external_sheet.py', digest, data={**data, 'format': 'preview'}))
        self.assertIn('端面精加工', output['svg'])
        self.assertEqual(output['targets'][0]['id'], data['items'][0]['id'])
        self.assertEqual(sheet(self.source, digest, data).decode(), output['svg'])
        self.assertTrue(sheet(self.source, digest, {**data, 'format': 'xlsx'}).startswith(b'PK'))
        changed = {**match, 'diameter': 9}
        with self.assertRaisesRegex(ValueError, '投影'):
            preview(self.source, digest, changed)
        with self.assertRaisesRegex(ValueError, '投影'):
            sheet(self.source, digest, payload([changed]))
        self.source.write_bytes(b'changed')
        for read, item in [(preview, match), (sheet, data)]:
            for expected in (digest, None):
                with self.assertRaisesRegex(ValueError, '换版'):
                    read(self.source, expected, item)

    def test_reject_disguised_truncated_and_invalid_files(self):
        doc = ezdxf.new(units=4)
        doc.modelspace().add_circle((0, 0), 17.25)
        doc.saveas(self.source)
        original = self.source.read_bytes()
        cases = [b'', b'AC1015\0fake', b'%PDF-1.7', b'PK\x03\x04', b'0\nEOF\n',
                 b'0\nSECTION\n2\nENTITIES\n0\nCIRCLE\n0\nENDSEC\n0\nEOF\n',
                 original[:original.rfind(b'EOF')], original + b'%PDF-1.7',
                 original.replace(b'17.25', b'nan'), original.replace(b'17.25', b'-1'),
                 b'1\nunrelated\n' + original, original.replace(b'CIRCLE', b'\xff')]
        for index, contents in enumerate(cases):
            with self.subTest(index=index):
                self.source.write_bytes(contents)
                with self.assertRaisesRegex(ValueError, 'DXF'):
                    inspect_files(self.source)
        other = self.source.with_suffix('.txt')
        other.write_bytes(original)
        with self.assertRaises(ValueError):
            inspect_files(other)


if __name__ == '__main__':
    unittest.main()
