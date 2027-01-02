"""Local, file-independent checks for valve table units, hole counts and crop visibility."""

import unittest

from pypdf import PageObject

from cad_valve_table import has_multiple_table_titles, parse_valve_dimension_table, point_origin_ratio


TITLE = '主要外形尺寸、连接尺寸（mm）'


def table_tokens(title: str = TITLE, holes: str = '6-Ø14', *, left: int = 0) -> list[dict]:
    page = PageObject.create_blank_page(width=350, height=200)
    page.cropbox.lower_left = (left, 0)
    page.rotate(90)
    runs = [(title, 18, 130)]
    rows = [('DN', '65'), ('L', '230'), ('L2', '115'), ('D', '185'), ('D1', '145'),
            ('D2', '120'), ('b', '20'), ('f', '2.0'), ('Z-Ød', holes)]
    for index, (name, text) in enumerate(rows):
        x = 30 + index * 32
        runs.extend([(name, x, 110), (text, x + 1, 90)])
    tokens = []
    for text, x, y in runs:
        token = {'page': 1, 'text': text, 'x': x, 'y': y}
        origin = point_origin_ratio(page, x, y)
        if origin is not None:
            token['originRatio'] = origin
        tokens.append(token)
    return tokens


class ValveTableGuardTests(unittest.TestCase):
    def test_zero_hole_count_or_diameter_is_rejected(self):
        for holes in ('0-Ø14', '0-14', '00-∅14', '6-Ø0.0'):
            with self.subTest(holes=holes):
                self.assertIsNone(parse_valve_dimension_table(table_tokens(holes=holes), 1))

    def test_explicit_non_mm_or_mixed_units_are_rejected(self):
        for suffix in ('（cm）', '(in)', '（英寸）', '单位：m', '（μm）', '（mm/in）', '（mm）(cm)'):
            with self.subTest(suffix=suffix):
                tokens = table_tokens('主要外形尺寸、连接尺寸' + suffix)
                self.assertIsNone(parse_valve_dimension_table(tokens, 1))

    def test_separately_printed_unit_at_end_of_title_row(self):
        tokens = table_tokens('主要外形尺寸、连接尺寸')
        tokens.append({**tokens[0], 'x': 305, 'text': '单位：英寸', 'originRatio': [0.65, 305 / 350]})
        self.assertIsNone(parse_valve_dimension_table(tokens, 1))

    def test_mm_and_legacy_unitless_titles_retain_printed_values(self):
        for title in (TITLE, '主要外形尺寸 (mm)', '主要外形尺寸（单位：毫米）', '主要外形尺寸'):
            with self.subTest(title=title):
                tokens = table_tokens(title)
                table = parse_valve_dimension_table(tokens, 1)
                self.assertEqual((table['title'], table['units']), (title, 'mm'))
                self.assertEqual(table['fields'][-1]['text'], '2.0')
                self.assertEqual(table['holePattern'], {
                    'text': '6-Ø14', 'count': 6, 'diameter': 14, 'originRatio': tokens[-1]['originRatio'],
                })

    def test_rotated_crop_excludes_title_or_entire_table(self):
        for left in (25, 320):
            with self.subTest(left=left):
                self.assertIsNone(parse_valve_dimension_table(table_tokens(left=left), 1))

    def test_missing_or_empty_origin_invalidates_positioned_table(self):
        for index in (0, 1, 2, -2, -1):
            with self.subTest(index=index):
                tokens = table_tokens()
                tokens[index].pop('originRatio')
                self.assertIsNone(parse_valve_dimension_table(tokens, 1))
                tokens[index]['originRatio'] = None
                self.assertIsNone(parse_valve_dimension_table(tokens, 1))
                for token in tokens:
                    token.pop('page')
                tokens[index].pop('originRatio')
                self.assertIsNone(parse_valve_dimension_table(tokens, 1))

    def test_invalid_origin_cannot_prove_visibility(self):
        for origin in ([], [0.5], [-0.01, 0.5], [0.5, 1.01], [float('nan'), 0.5]):
            with self.subTest(origin=origin):
                tokens = table_tokens()
                tokens[-1]['originRatio'] = origin
                self.assertIsNone(parse_valve_dimension_table(tokens, 1))

    def test_multiple_titles_include_repeated_and_incompatible_units(self):
        tokens = table_tokens()
        self.assertFalse(has_multiple_table_titles(tokens))
        for other in (TITLE, '主要外形尺寸（in）'):
            self.assertTrue(has_multiple_table_titles(tokens + [{'text': other}]))
            self.assertTrue(has_multiple_table_titles([{'text': TITLE + other}]))


if __name__ == '__main__':
    unittest.main()
