"""Regression tests for positioned valve dimension-table extraction."""

import unittest

from cad_valve_table import parse_valve_dimension_table


class ValveDimensionTableTest(unittest.TestCase):
    def test_q944f_table_values_are_bound_to_printed_headers(self):
        tokens = [
            {'text': '主要外形尺寸、连接尺寸（mm）', 'x': 105, 'y': 741},
            {'text': 'DN', 'x': 89, 'y': 729}, {'text': '80', 'x': 70, 'y': 727},
            {'text': 'L', 'x': 89, 'y': 694}, {'text': '280', 'x': 70, 'y': 695},
            {'text': 'L2', 'x': 89, 'y': 662}, {'text': '140', 'x': 70, 'y': 661},
            {'text': 'D', 'x': 89, 'y': 626}, {'text': '200', 'x': 70, 'y': 628},
            {'text': 'D1', 'x': 89, 'y': 594}, {'text': '160', 'x': 70, 'y': 594},
            {'text': 'D2', 'x': 89, 'y': 559}, {'text': '132', 'x': 70, 'y': 560},
            {'text': 'b', 'x': 89, 'y': 524}, {'text': '24', 'x': 70, 'y': 524},
            {'text': 'f', 'x': 89, 'y': 490}, {'text': '2', 'x': 70, 'y': 488},
            {'text': 'Z-d', 'x': 89, 'y': 457}, {'text': '8-18', 'x': 70, 'y': 457},
        ]

        result = parse_valve_dimension_table(tokens, 1)

        self.assertIsNotNone(result)
        self.assertEqual({item['name']: item['value'] for item in result['fields']}, {
            'DN': 80, 'L': 280, 'L2': 140, 'D': 200, 'D1': 160, 'D2': 132, 'b': 24, 'f': 2,
        })
        self.assertEqual(result['holePattern']['count'], 8)
        self.assertEqual(result['holePattern']['diameter'], 18)

    def test_unrelated_numbers_do_not_form_a_table(self):
        self.assertIsNone(parse_valve_dimension_table([
            {'text': 'D', 'x': 89, 'y': 626}, {'text': '200', 'x': 70, 'y': 628},
        ], 1))


if __name__ == '__main__':
    unittest.main()
