"""Check source-space leader paths before PDF or block coordinate transforms."""

from copy import deepcopy
import unittest

from cad_pdf_part_geometry import part_leaders, trace_part_leaders


LABELS = {3: {'text': '7', 'x': 172, 'y': 181}}
SHELF = [[180, 180], [170, 180]]
SHAFT = [[170, 180], [145, 178], [120, 179], [80, 180]]
ARROW = [[80, 179], [76, 180], [80, 181], [80, 179]]
BRANCH = [[180, 192], [170, 192], [170, 180]]


class PartPathTests(unittest.TestCase):
    def test_separate_and_integrated_shafts_retain_every_vertex_in_either_direction(self):
        for shaft in ([SHAFT[0], SHAFT[-1]], [SHAFT[0], SHAFT[1], SHAFT[-1]], SHAFT):
            stroke = [SHELF[0], *shaft]
            for paths in ([stroke], [stroke[::-1]], [SHELF, shaft], [shaft[::-1], SHELF[::-1]]):
                with self.subTest(paths=paths):
                    source = [*paths, ARROW]
                    direct, shared, marked = trace_part_leaders(LABELS, source, 'x')
                    self.assertEqual((shared, marked), ([], {3}))
                    self.assertEqual(part_leaders(LABELS, source, 'x'), (direct, marked))
                    leader, = direct
                    self.assertEqual(leader['pathPoints'], [*stroke, ARROW[1]])
                    for point in leader['pathPoints']:
                        self.assertIsInstance(point, list)
                        self.assertTrue(all(type(value) is float for value in point))

    def test_sideways_branch_ends_at_the_verified_bend_and_has_its_own_lists(self):
        labels = {3: {'text': '7', 'x': 181, 'y': 172}, 8: {'text': '2', 'x': 193, 'y': 172}}
        for branch in ([BRANCH[::-1]], [BRANCH[1:], BRANCH[:2]]):
            strokes = [[SHELF[0], *SHAFT], ARROW, *branch]
            paths = [[[y, x] for x, y in stroke] for stroke in strokes]
            original = deepcopy((labels, paths))
            direct, shared, marked = trace_part_leaders(labels, paths, 'y')
            self.assertEqual(marked, {3, 8})
            owner, = direct
            child, = shared
            self.assertEqual(owner['pathPoints'], [*paths[0], paths[1][1]])
            self.assertEqual(child['pathPoints'], [[192, 180], [192, 170], [180, 170]])
            self.assertEqual(child['pathPoints'][-1], owner['pathPoints'][1])
            self.assertNotIn('arrowEnd', child)
            self.assertEqual(child['sharedWithSerial'], owner['serial'])
            for item in (owner, child):
                for point in item.pop('pathPoints'):
                    point[0] = -1
            self.assertEqual((labels, paths), original)
            self.assertEqual(owner, dict(serial='7', token=labels[3], textEnd=[180, 180],
                                         bend=[180, 170], arrowEnd=[180, 76]))
            self.assertEqual(child, dict(serial='2', token=labels[8], textEnd=[192, 180],
                                         bend=[192, 170], joinPoint=[180, 170], sharedWithSerial='7'))

    def test_repeated_strokes_agree_but_different_routes_to_one_tip_omit_only_the_path(self):
        stroke = [SHELF[0], *SHAFT]
        paths = [stroke, SHELF, SHAFT[::-1], ARROW]
        leaders, _ = part_leaders(LABELS, paths, 'x')
        expected, = leaders
        self.assertEqual(expected.pop('pathPoints'), [*stroke, ARROW[1]])
        for other in ([SHAFT[0], SHAFT[-1]], [SHELF[0], SHAFT[0], [145, 181], SHAFT[-1]]):
            for source in ([*paths, other], [other[::-1], *paths]):
                with self.subTest(source=source):
                    self.assertEqual(part_leaders(LABELS, source, 'x'), ([expected], {3}))

    def test_128_points_include_the_tip_and_an_overlong_owner_has_no_partial_paths(self):
        labels = {**LABELS, 8: {'text': '2', 'x': 172, 'y': 193}}
        for count in (128, 129):
            steps = count - 3
            shaft = [[170 - 90 * i / steps, 180] for i in range(steps + 1)]
            direct, shared, marked = trace_part_leaders(labels, [SHELF, shaft, ARROW, BRANCH], 'x')
            self.assertEqual(marked, {3, 8})
            owner, = direct
            child, = shared
            self.assertEqual(owner['arrowEnd'], ARROW[1])
            self.assertEqual(child['joinPoint'], owner['bend'])
            if count == 128:
                self.assertEqual(owner['pathPoints'], [SHELF[0], *shaft, ARROW[1]])
                self.assertEqual(child['pathPoints'], BRANCH)
            else:
                self.assertNotIn('pathPoints', owner)
                self.assertNotIn('pathPoints', child)

    def test_nonfinite_intermediate_vertex_never_reaches_path_points(self):
        broken = [SHAFT[0], [145, float('nan')], SHAFT[-1]]
        direct, marked = part_leaders(LABELS, [SHELF, broken, ARROW], 'x')
        self.assertEqual(marked, {3})
        leader, = direct
        self.assertEqual(leader['arrowEnd'], ARROW[1])
        self.assertNotIn('pathPoints', leader)

    def test_a_gap_or_competing_arrow_cannot_complete_a_path(self):
        competing = [[80, 179], [76, 181], [80, 181], [80, 179]]
        for paths in ([SHAFT[:2], SHAFT[2:], ARROW], [SHAFT], [SHAFT, ARROW, competing]):
            with self.subTest(paths=paths):
                direct, shared, _ = trace_part_leaders(LABELS, [SHELF, *paths], 'x')
                self.assertEqual((direct, shared), ([], []))


if __name__ == '__main__':
    unittest.main()
