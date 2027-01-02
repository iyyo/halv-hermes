"""Verify current-page assembly evidence through the source balloon reader."""

import unittest
from hashlib import sha256
from io import BytesIO
from pathlib import Path
from unittest.mock import patch

from pypdf import PdfWriter

import cad_pdf_evidence
from cad_source_balloons import read_page
from test_cad_pdf_dimension_candidates import ASSEMBLY, _page, _shaft, _text


def drawing(*, grid=True) -> bytes:
    writer = PdfWriter()
    writer.add_page(_page(_shaft(130), _text(90, 132, '8'), _text(55, 42, '图号')))
    rules = [f'{x} 30 m {x} 90 l S' for x in (50, 90, 160, 230, 270)] if grid else []
    writer.add_page(_page(
        *rules, _text(60, 42, '序号'), _text(100, 42, '零件名称'), _text(175, 42, '材  料'),
        _text(235, 42, '数量'), _text(60, 64, '1'), _text(100, 64, '阀杆'),
        _text(175, 64, '304'), _text(235, 64, '8'), _shaft(130), _text(90, 132, '8'),
        rotation=90,
    ))
    data = BytesIO()
    writer.write(data)
    return data.getvalue()


def read(data: bytes, page: int) -> dict:
    with patch.object(Path, 'open', return_value=BytesIO(data)):
        return read_page(Path('assembly.pdf'), sha256(data).hexdigest(), page)


class SourcePdfPartsTests(unittest.TestCase):
    def test_only_current_page_uses_the_precision_evidence_protocol(self):
        data = drawing()
        report = {}
        with patch.object(Path, 'open', return_value=BytesIO(data)):
            cad_pdf_evidence.pdf_evidence(Path('assembly.pdf'), [], report=report)
        actual = read(data, 2)
        self.assertEqual(actual['partEvidence'], report['partEvidence'])
        row, = actual['partEvidence']['partRows']
        self.assertEqual((row['page'], row['name'], row['material'], row['quantity']), (2, '阀杆', '304', 8))
        item, = actual['items']
        self.assertEqual(item['text'], '8')
        self.assertAlmostEqual(item['x'], 112 / 200)
        self.assertAlmostEqual(item['y'], 80 / 280)

    def test_no_header_skips_token_and_geometry_passes(self):
        data = drawing()
        with patch('cad_valve_table.page_text_tokens') as tokens, patch('cad_pdf_part_evidence.page_part_evidence') as parts:
            result = read(data, 1)
            tokens.assert_not_called()
            parts.assert_not_called()
        self.assertNotIn('partEvidence', result)
        self.assertEqual([item['text'] for item in result['items']], ['8'])

    def test_header_without_rules_does_not_suppress_the_dimension(self):
        result = read(drawing(grid=False), 2)
        self.assertNotIn('partEvidence', result)
        self.assertEqual([item['text'] for item in result['items']], ['8'])

    def test_precision_limits_skip_parts_but_keep_the_selected_page(self):
        data = drawing()
        for limit in ('MAX_PAGES', 'MAX_TEXT_CHARS'):
            with self.subTest(limit=limit), patch.object(cad_pdf_evidence, limit, 1):
                with patch('cad_valve_table.page_text_tokens') as tokens:
                    result = read(data, 2)
                    tokens.assert_not_called()
                self.assertNotIn('partEvidence', result)
                self.assertEqual((result['pages'], result['method']), (2, 'text'))
                self.assertEqual([item['text'] for item in result['items']], ['8'])

    @unittest.skipUnless(ASSEMBLY.is_file(), 'Local Q944F assembly unavailable')
    def test_q944f_split_headings_keep_assembly_and_inspection_separate(self):
        result = read_page(ASSEMBLY, sha256(ASSEMBLY.read_bytes()).hexdigest(), 1)
        evidence = result['partEvidence']
        self.assertEqual([row['serial'] for row in evidence['partRows']], [str(i) for i in range(1, 22)])
        self.assertEqual(len(evidence['leaderCandidates']), 19)
        self.assertEqual([row['serial'] for row in evidence['sharedLeaderCandidates']], ['4', '20'])
        self.assertEqual([item['text'] for item in result['items']], [
            '200', '160', '132', '2', '24', '280', '140', '8-∅18', '∅80', '∅132', '∅160', '∅200',
        ])
