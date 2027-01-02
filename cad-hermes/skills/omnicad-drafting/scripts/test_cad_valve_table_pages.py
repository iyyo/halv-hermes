"""Require a unique complete valve dimension table across PDF pages."""

from pathlib import Path
import unittest
from unittest.mock import Mock, patch

import cad_pdf_evidence as evidence
import cad_valve_table as valve


def table_page(d1, *, complete=True, titles=('主要外形尺寸、连接尺寸（mm）',)):
    rows = [('DN', '80'), ('L', '280'), ('L2', '140'), ('D', '200'),
            ('D1', str(d1)), ('D2', '132'), ('b', '24'), ('f', '2'), ('Z-d', '8-Ø18')]
    runs = [(title, 105 + index * 120, 240) for index, title in enumerate(titles)]
    for index, (label, value) in enumerate(rows):
        y = 220 - 20 * index
        runs.append((label, 89, y))
        if complete or label != 'Z-d':
            runs.append((value, 70, y))

    def extract_text(*, visitor_text, **kwargs):
        for text, x, y in runs:
            visitor_text(text + '\n', [1, 0, 0, 1, 0, 0], [1, 0, 0, 1, x, y], None, 10)
        return ''.join(text + '\n' for text, _, _ in runs)

    page = Mock(rotation=0)
    page.cropbox = valve.PageObject.create_blank_page(width=300, height=300).cropbox
    page.get_contents.return_value.get_data.return_value = b'q Q'
    page.extract_text.side_effect = extract_text
    return page


class ValveTablePagesTest(unittest.TestCase):
    def check_pages(self, pages, expected_page=None):
        path = Path(__file__)
        with (self.subTest(entry='pdf_evidence'),
              patch.object(evidence, 'PdfReader') as reader,
              patch.object(evidence, 'page_part_evidence', return_value=(None, set()))):
            reader.return_value.pages = pages
            report = {}
            evidence.pdf_evidence(path, [], report=report)
            if expected_page is None:
                self.assertNotIn('tableEvidence', report)
                self.assertIs(report.get('tableAmbiguous'), True)
            else:
                self.assertNotIn('tableAmbiguous', report)
                self.check_table(report['tableEvidence'], expected_page)

        with self.subTest(entry='valve_dimension_table'), patch.object(valve, 'PdfReader') as reader:
            reader.return_value.pages = pages
            table = valve.valve_dimension_table(path)
            if expected_page is None:
                self.assertIsNone(table)
            else:
                self.check_table(table, expected_page)

    def check_table(self, table, expected_page):
        self.assertIsNotNone(table)
        self.assertEqual(table['page'], expected_page)
        fields = {field['name']: field['value'] for field in table['fields']}
        self.assertEqual(fields['D1'], 160)
        self.assertEqual(table['holePattern']['count'], 8)
        self.assertEqual(table['holePattern']['diameter'], 18)

    def test_different_complete_tables_are_ambiguous_across_an_incomplete_page(self):
        self.check_pages([table_page(160), table_page(150, complete=False), table_page(170)])

    def test_identical_copies_on_two_pages_are_still_ambiguous(self):
        self.check_pages([table_page(160), table_page(160)])

    def test_multiple_titles_on_one_page_are_ambiguous(self):
        for titles in [('主要外形尺寸', '主要外形尺寸'), ('主要外形尺寸  主要外形尺寸',)]:
            with self.subTest(titles=titles):
                self.check_pages([table_page(160, titles=titles)])

    def test_multiple_titles_prevent_selection_of_another_complete_page(self):
        for number in (1, 2):
            with self.subTest(multiple_titles_page=number):
                pages = [table_page(160)]
                pages.insert(number - 1, table_page(170, titles=('主要外形尺寸', '主要外形尺寸')))
                self.check_pages(pages)

    def test_only_complete_table_keeps_its_original_page_number(self):
        for number in (1, 2, 3):
            with self.subTest(page=number):
                pages = [table_page(150, complete=False), table_page(170, complete=False)]
                pages.insert(number - 1, table_page(160))
                self.check_pages(pages, number)


if __name__ == '__main__':
    unittest.main()
