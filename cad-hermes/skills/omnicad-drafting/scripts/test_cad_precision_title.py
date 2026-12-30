"""Explicit title evidence at the DWG/PDF inspection boundary."""

from io import BytesIO
import os
from pathlib import Path
import unittest
from unittest.mock import MagicMock, patch

import ezdxf
from ezdxf.xclip import XClip

from cad_dwg_precision import inspect_files
from cad_pdf_evidence import pdf_evidence
from cad_precision_title import MAX_TITLES
from test_cad_section import tool


REFERENCES = Path(__file__).resolve().parents[4] / '.codex' / 'valve-references-20261227'
PLATES = [('PL05-04', 'PL05-4', '182D'), ('PL10-08C', 'PL10-8c', 'ADC9')]


class TitleTests(unittest.TestCase):
    def inspect(self, doc, pdf=None):
        with patch.dict(os.environ, HALV_CAD_DWGREAD='reader'), \
                patch('cad_dwg_precision.read_dwg', return_value=doc), \
                patch('cad_dwg_precision._stage', return_value='0' * 64):
            return inspect_files(Path('DWG_NO-RX-001_REV-A.dwg'), pdf)

    def test_nested_titles_and_conflicting_instance_attributes(self):
        doc = ezdxf.new()
        block = doc.blocks.new('frame')
        block.add_attdef('REV', (0, 0), text='DEFAULT')
        title = block.add_mtext(r'图号：RX-001\P版次：A')
        parent = doc.blocks.new('sheet')
        parent.add_blockref('frame', (0, 0))
        parent.add_blockref('sheet', (0, 0))
        first = doc.modelspace().add_blockref('sheet', (0, 0))
        number = first.add_attrib('DWG_NO', '002-B')
        revision = first.add_attrib('REVISION', '02')
        second = doc.modelspace().add_blockref('sheet', (100, 0))
        other = second.add_attrib('版次', '03')
        paper = doc.layout().add_text('Drawing No. AB_123')
        evidence = self.inspect(doc)['titleEvidence']
        self.assertEqual(evidence['pdf'], [])
        self.assertCountEqual(evidence['dwg'], [
            {'field': 'number', 'value': 'RX-001', 'handle': title.dxf.handle},
            {'field': 'revision', 'value': 'A', 'handle': title.dxf.handle},
            {'field': 'number', 'value': '002-B', 'handle': number.dxf.handle},
            {'field': 'revision', 'value': '02', 'handle': revision.dxf.handle},
            {'field': 'revision', 'value': '03', 'handle': other.dxf.handle},
            {'field': 'number', 'value': 'AB_123', 'handle': paper.dxf.handle},
        ])

    def test_ignore_unplaced_defaults_bare_values_and_unrelated_labels(self):
        doc = ezdxf.new()
        doc.blocks.new('unused').add_text('图号: RX-001')
        for text in ['RX-001', 'B', '图号', '001', 'REV', 'Revision history', 'Part No: X', '参考图号：RX']:
            doc.modelspace().add_text(text)
        doc.blocks.new('frame')
        doc.modelspace().add_blockref('frame', (0, 0)).add_attrib('PART_NO', 'RX-001')
        self.assertEqual(self.inspect(doc)['titleEvidence'], {'dwg': [], 'pdf': []})

    @unittest.skipUnless(tool('dwgread') and all((REFERENCES / (name + ext)).is_file()
                         for name, _, _ in PLATES for ext in ('.dwg', '.pdf')), '需要 LibreDWG 与 PL 原图对')
    def test_real_plate_numbers_keep_original_handle_case_and_page_without_revision(self):
        for name, number, handle in PLATES:
            with self.subTest(name=name), patch.dict(os.environ, HALV_CAD_DWGREAD=tool('dwgread')):
                report = inspect_files(REFERENCES / (name + '.dwg'), REFERENCES / (name + '.pdf'))
                self.assertEqual(report['titleEvidence'], {
                    'dwg': [{'field': 'number', 'value': number, 'handle': handle}],
                    'pdf': [{'field': 'number', 'value': number, 'page': 1}],
                    'pdfPageText': [True],
                })

    def test_plate_fields_require_one_visible_instance_and_keep_conflicts(self):
        doc = ezdxf.new()
        doc.blocks.new('plate')
        model = doc.modelspace()

        def plate(number, date='072315'):
            ref = model.add_blockref('plate', (0, 0))
            ref.add_attrib('SCALE', 'NOT TO SCALE')
            if date:
                ref.add_attrib('ISDATE', date)
            return ref.add_attrib('DETNAM', number)

        first = plate('PL05-4')
        other = plate('PL10-8c', '110309')
        plate('PL09-7', '023115')
        plate('PL06-5', None)
        model.add_blockref('plate', (0, 0)).add_attrib('ISDATE', '072315')
        plate('PL07-4').is_invisible = True
        doc.layers.add('hidden').off()
        plate('PL08-7').dxf.layer = 'hidden'
        plate('PL-XX')
        self.assertEqual(self.inspect(doc)['titleEvidence']['dwg'], [
            {'field': 'number', 'value': 'PL05-4', 'handle': first.dxf.handle},
            {'field': 'number', 'value': 'PL10-8c', 'handle': other.dxf.handle},
        ])

    def test_hidden_revision_cannot_complete_a_dated_plate(self):
        doc = ezdxf.new()
        doc.blocks.new('plate')
        parent = doc.blocks.new('sheet')
        ref = parent.add_blockref('plate', (0, 0))
        ref.add_attrib('SCALE', 'NOT TO SCALE')
        number = ref.add_attrib('DETNAM', 'PL05-4')
        ref.add_attrib('ISDATE', '072315')
        ref.add_attrib('REV', 'A').is_invisible = True
        doc.layers.add('old').freeze()
        parent.add_text('Rev: B', dxfattribs={'layer': 'old'})
        doc.blocks.new('previous').add_text('Rev: C')
        parent.add_blockref('previous', (0, 0), dxfattribs={'invisible': 1})
        root = doc.modelspace().add_blockref('sheet', (0, 0))
        self.assertEqual(self.inspect(doc)['titleEvidence']['dwg'], [
            {'field': 'number', 'value': 'PL05-4', 'handle': number.dxf.handle},
        ])
        XClip(root).set_block_clipping_path([(10, 10), (20, 20)])
        evidence = self.inspect(doc)['titleEvidence']
        self.assertFalse(evidence['dwg'])
        self.assertTrue(evidence['incomplete'])

    def test_clipped_title_cannot_supply_revision_or_mask_visible_instance(self):
        doc = ezdxf.new()
        frame = doc.blocks.new('frame')
        frame.add_text('NOT TO SCALE')
        clipped = doc.modelspace().add_blockref('frame', (0, 0))
        XClip(clipped).set_block_clipping_path([(10, 10), (20, 20)])
        self.assertEqual(self.inspect(doc)['titleEvidence'], {'dwg': [], 'pdf': []})
        clipped.add_attrib('REV', 'A')
        number = frame.add_text('DWG NO: PL05-4')
        doc.modelspace().add_blockref('frame', (100, 0))
        self.assertEqual(self.inspect(doc)['titleEvidence'], {
            'dwg': [{'field': 'number', 'value': 'PL05-4', 'handle': number.dxf.handle}],
            'pdf': [], 'incomplete': True,
        })

    def test_duplicate_plate_numbers_remain_ambiguous(self):
        doc = ezdxf.new()
        doc.blocks.new('plate')
        ref = doc.modelspace().add_blockref('plate', (0, 0))
        ref.add_attrib('SCALE', 'NOT TO SCALE')
        ref.add_attrib('ISDATE', '072315')
        first = ref.add_attrib('DETNAM', 'PL05-4')
        second = ref.add_attrib('DETNAM', 'PL05-7')
        self.assertEqual(self.inspect(doc)['titleEvidence']['dwg'], [
            {'field': 'number', 'value': 'PL05-4', 'handle': first.dxf.handle},
            {'field': 'number', 'value': 'PL05-7', 'handle': second.dxf.handle},
        ])

    def test_pdf_plate_number_requires_complete_title_line_on_its_own_page(self):
        with patch('cad_pdf_evidence.PdfReader') as reader:
            pages = [MagicMock() for _ in range(3)]
            pages[0].extract_text.return_value = 'SEE NOT TO SCALE PL05-4 072315\nNOT TO SCALE PL10-8c'
            pages[1].extract_text.return_value = '110309\nNOT TO SCALE PL05-4 023115\nNOT TO SCALE  PL10-8c  110309'
            pages[2].extract_text.return_value = 'NOT TO SCALE PL05-4 072315\nNOT TO SCALE PL05-7 072315 REF'
            reader.return_value.pages = pages
            _, titles = pdf_evidence(Path(__file__), [])
        self.assertEqual(titles.rows, [
            {'field': 'number', 'value': 'PL10-8c', 'page': 2},
            {'field': 'number', 'value': 'PL05-4', 'page': 3},
        ])

    def test_pdf_without_dimension_targets(self):
        doc = ezdxf.new()
        with patch('cad_pdf_evidence.PdfReader') as reader, \
                patch('cad_pdf_evidence.Path.open', return_value=BytesIO(b'pdf')):
            page = MagicMock()
            page.extract_text.return_value = 'DWG No.: AB-01 Rev. B\n图纸编号：002；版本号：01\n图号\nRX-001'
            reader.return_value.pages = [page]
            result = self.inspect(doc, Path('REV-Z.pdf'))
        self.assertEqual(result['pdfCandidates'], [])
        self.assertEqual(result['titleEvidence'], {'dwg': [], 'pdfPageText': [True], 'pdf': [
            {'field': 'number', 'value': 'AB-01', 'page': 1},
            {'field': 'revision', 'value': 'B', 'page': 1},
            {'field': 'number', 'value': '002', 'page': 1},
            {'field': 'revision', 'value': '01', 'page': 1},
        ]})

    def test_track_image_only_and_empty_pages_without_dimension_targets(self):
        blank, image, labelled = MagicMock(), MagicMock(), MagicMock()
        blank.get_contents.return_value = None
        image.extract_text.return_value = '  '
        labelled.extract_text.return_value = 'REV: B'
        with patch('cad_pdf_evidence.PdfReader') as reader:
            reader.return_value.pages = [blank, image, labelled]
            _, titles = pdf_evidence(Path(__file__), [])
        self.assertEqual(titles.page_text, [False, False, True])
        self.assertEqual(titles.rows, [{'field': 'revision', 'value': 'B', 'page': 3}])

    def test_report_preserves_page_order_without_conflicts(self):
        blank, image, labelled = MagicMock(), MagicMock(), MagicMock()
        blank.get_contents.return_value = None
        image.extract_text.return_value = '  '
        labelled.extract_text.return_value = '文字层'
        with patch('cad_pdf_evidence.Path.open', return_value=BytesIO(b'pdf')), \
                patch('cad_pdf_evidence.PdfReader') as reader:
            reader.return_value.pages = [blank, labelled, image]
            result = self.inspect(ezdxf.new(), Path('mixed.pdf'))
        self.assertEqual(result['conflictCount'], 0)
        self.assertEqual(result['titleEvidence']['pdfPageText'], [False, True, False])
        labelled.extract_text.assert_called_once()

    def test_numeric_cap_does_not_hide_later_titles(self):
        first, second = MagicMock(), MagicMock()
        first.extract_text.return_value = 'Rev: B\n' + '6.5\n' * 101
        second.extract_text.return_value = 'Rev: C'
        with patch('cad_pdf_evidence.PdfReader') as reader:
            reader.return_value.pages = [first, second]
            candidates, titles = pdf_evidence(Path(__file__), [6.5])
        self.assertEqual(len(candidates), 100)
        self.assertEqual(titles.page_text, [True, True])
        self.assertFalse(titles.incomplete)
        self.assertEqual(titles.rows, [
            {'field': 'revision', 'value': 'B', 'page': 1},
            {'field': 'revision', 'value': 'C', 'page': 2},
        ])

    def test_both_title_caps_mark_incomplete_even_at_exact_limit(self):
        for count in (MAX_TITLES, MAX_TITLES + 1):
            text = 'REV: A\n' * MAX_TITLES + ('REV: B' if count > MAX_TITLES else '')
            doc = ezdxf.new()
            doc.modelspace().add_mtext(text)
            dwg = self.inspect(doc)['titleEvidence']
            self.assertEqual(len(dwg['dwg']), MAX_TITLES)
            self.assertTrue(dwg['incomplete'])
            with patch('cad_pdf_evidence.Path.open', return_value=BytesIO(b'pdf')), \
                    patch('cad_pdf_evidence.PdfReader') as reader:
                page = MagicMock()
                page.extract_text.return_value = text
                reader.return_value.pages = [page]
                pdf = self.inspect(ezdxf.new(), Path('page.pdf'))['titleEvidence']
            self.assertEqual(len(pdf['pdf']), MAX_TITLES)
            self.assertEqual(pdf['pdfPageText'], [True])
            self.assertTrue(pdf['incomplete'])

    def test_oversized_titles_are_not_silently_truncated(self):
        for length in (129, 1025):
            doc = ezdxf.new()
            doc.modelspace().add_text('REV: A')
            doc.modelspace().add_text('REV: ' + 'B' * length)
            evidence = self.inspect(doc)['titleEvidence']
            self.assertTrue(evidence['incomplete'])
            self.assertEqual([row['value'] for row in evidence['dwg']], ['A'])

    def test_traversal_limits_flag_omitted_conflicts(self):
        doc = ezdxf.new()
        doc.modelspace().add_text('REV: A')
        doc.blocks.new('inner').add_text('REV: B')
        doc.modelspace().add_blockref('inner', (0, 0))
        for limit, value in [('MAX_ENTITIES', 1), ('MAX_DEPTH', 0)]:
            with self.subTest(limit=limit), patch('cad_precision_title.' + limit, value):
                evidence = self.inspect(doc)['titleEvidence']
                self.assertTrue(evidence['incomplete'])
                self.assertEqual([row['value'] for row in evidence['dwg']], ['A'])

    def test_pdf_failure_keeps_dwg_evidence(self):
        doc = ezdxf.new()
        label = doc.modelspace().add_text('REV: A')
        with patch('cad_pdf_evidence.Path.open', return_value=BytesIO(b'bad')), \
                patch('cad_pdf_evidence.PdfReader', side_effect=ValueError) as reader:
            result = self.inspect(doc, Path('bad.pdf'))
        reader.assert_called_once()
        self.assertIn('pdfError', result)
        self.assertEqual(result['titleEvidence'], {
            'dwg': [{'field': 'revision', 'value': 'A', 'handle': label.dxf.handle}],
            'pdf': [], 'incomplete': True,
        })
