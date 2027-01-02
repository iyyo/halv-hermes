"""Verify physical shelf joins independently of the printed serial order."""

from hashlib import sha256
from pathlib import Path
import unittest
from unittest.mock import patch

from pypdf import PdfReader, PdfWriter

from cad_pdf_part_evidence import page_part_evidence
from cad_valve_connection_pdf_views import _fingerprint
from cad_valve_table import page_text_tokens, point_origin_ratio


ASSEMBLY = Path.home() / 'Desktop' / '1202halv' / 'Q944F-40C DN80总装图.pdf'
SHELF = [[180, 180], [170, 180]]
SHAFT = [[170, 180], [80, 180]]
ARROW = [[80, 179], [76, 180], [80, 181], [80, 179]]
BRANCH = [[180, 192], [170, 192], [170, 180]]


def scan(paths, extra=(), rotation=0, crop_left=10):
    writer = PdfWriter()
    page = writer.add_blank_page(width=320, height=240)
    page.cropbox.lower_left = (crop_left, 20)
    page.cropbox.upper_right = (300, 220)
    page.rotate(rotation)
    rules = [[[x, 30], [x, 100]] for x in (90, 130, 200, 250, 290)]
    cells = [(95, 40, '序号'), (135, 40, '名称'), (210, 40, '材料'), (255, 40, '数量'),
             (95, 60, '7'), (135, 60, '螺栓'), (210, 60, 'B7'), (255, 60, '8'),
             (95, 80, '2'), (135, 80, '螺母'), (210, 80, '2H'), (255, 80, '8'),
             (172, 181, '7'), (172, 193, '2'), (120, 115, '2'), *extra]
    tokens = {i: {'text': value, 'x': x, 'y': y, 'page': 1, 'originRatio': point_origin_ratio(page, x, y)}
              for i, (x, y, value) in enumerate(cells)}
    with patch('cad_pdf_part_evidence._page_paths', return_value=rules + paths):
        return page_part_evidence(page, None, 1, tokens)


class SharedLeadersTests(unittest.TestCase):
    def test_exact_join_references_the_only_arrow_in_either_stroke_order(self):
        shaft = [SHELF[0], SHELF[1], [145, 178], [120, 179], SHAFT[1]]
        for paths in ([SHELF, SHAFT, ARROW, BRANCH], [BRANCH[1:], ARROW, SHAFT, BRANCH[:2], SHELF],
                      [BRANCH[::-1], ARROW, shaft[::-1]]):
            with self.subTest(paths=paths):
                evidence, excluded = scan(paths, rotation=90)
                self.assertEqual(excluded, set(range(14)))
                leader, = evidence['leaderCandidates']
                shared, = evidence['sharedLeaderCandidates']
                self.assertEqual((shared['serial'], shared['sharedWithSerial'], leader['serial']), ('2', '7', '7'))
                self.assertEqual(shared['token']['text'], '2')
                self.assertEqual(shared['token']['originRatio'], [173 / 200, 162 / 290])
                self.assertEqual([shared[key] for key in ('textEnd', 'bend', 'joinPoint')], BRANCH)
                self.assertEqual(shared['joinPoint'], leader['bend'])
                self.assertEqual(shared['leaderFingerprint'], leader['evidenceFingerprint'])
                self.assertNotIn('arrowEnd', shared)
                self.assertNotIn('arrowOriginRatio', shared)
                self.assertEqual(shared['status'], 'candidate')
                self.assertTrue(shared['needsConfirmation'])
                self.assertEqual(shared['page'], 1)
                self.assertEqual(shared['evidenceFingerprint'], _fingerprint(shared))
                self.assertEqual(evidence['evidenceFingerprint'], _fingerprint(evidence))

    def test_broken_reversed_or_competing_tips_leave_both_callouts_for_review(self):
        reverse = [[80, 179], [84, 180], [80, 181], [80, 179]]
        competing = [[80, 179], [76, 181], [80, 181], [80, 179]]
        for tips in ([], [reverse], [ARROW, competing]):
            with self.subTest(tips=tips):
                evidence, excluded = scan([SHELF, SHAFT, BRANCH, *tips])
                self.assertEqual(excluded, set(range(14)))
                self.assertEqual(evidence['leaderCandidates'], [])
                self.assertNotIn('sharedLeaderCandidates', evidence)
                self.assertTrue(all(row['needsConfirmation'] for row in evidence['partRows']))

    def test_touching_a_shaft_proximity_or_an_extra_branch_is_insufficient(self):
        for paths in ([BRANCH[:2]], [BRANCH[:2], [[170, 192], [170, 180.01]]],
                      [BRANCH[:2], [[170, 192], [150, 180]]],
                      [BRANCH, [[170, 192], [140, 192]]], [BRANCH, [[170, 180], [170, 168]]],
                      [BRANCH, [[170, 192], [168, 193], [160, 194], [120, 194]]]):
            with self.subTest(paths=paths):
                evidence, _ = scan([SHELF, SHAFT, ARROW, *paths])
                self.assertNotIn('sharedLeaderCandidates', evidence)
                self.assertEqual([item['serial'] for item in evidence['leaderCandidates']], ['7'])

    def test_repeated_labels_ambiguous_shelves_and_off_page_tip_have_no_reference(self):
        for extra in ([(173, 193, '2')], [(173, 193, '7')], [(173, 181, '7')]):
            with self.subTest(extra=extra):
                evidence, _ = scan([SHELF, SHAFT, ARROW, BRANCH], extra)
                self.assertNotIn('sharedLeaderCandidates', evidence)
        outside, _ = scan([SHELF, SHAFT, ARROW, BRANCH], crop_left=78)
        self.assertEqual(outside['leaderCandidates'], [])
        self.assertNotIn('sharedLeaderCandidates', outside)

    def test_two_independent_arrows_stay_independent_even_with_a_connector(self):
        second = [[[x, y + 12] for x, y in path] for path in (SHAFT, ARROW)]
        evidence, _ = scan([SHELF, SHAFT, ARROW, BRANCH, *second])
        self.assertEqual([leader['serial'] for leader in evidence['leaderCandidates']], ['2', '7'])
        self.assertNotIn('sharedLeaderCandidates', evidence)

    def test_multiple_primary_locations_or_two_physical_joins_require_review(self):
        second = [[[x, y + 24] for x, y in path] for path in (SHELF, SHAFT, ARROW)]
        for connectors in ([], [[[170, 192], [170, 204]]]):
            with self.subTest(connectors=connectors):
                paths = [SHELF, SHAFT, ARROW, BRANCH, *second, *connectors]
                evidence, excluded = scan(paths, [(172, 205, '7')])
                self.assertEqual([leader['serial'] for leader in evidence['leaderCandidates']], ['7', '7'])
                self.assertNotIn('sharedLeaderCandidates', evidence)
                self.assertEqual(excluded, {*range(14), 15})

    def test_reference_tracks_the_primary_fingerprint_and_disappears_with_the_join(self):
        changed = [[80, 179], [75, 180], [80, 181], [80, 179]]
        original, _ = scan([SHELF, SHAFT, ARROW, BRANCH])
        updated, _ = scan([SHELF, SHAFT, changed, BRANCH])
        detached, _ = scan([SHELF, SHAFT, ARROW, BRANCH[:2]])
        self.assertEqual(original['leaderCandidates'], detached['leaderCandidates'])
        self.assertNotIn('sharedLeaderCandidates', detached)
        self.assertNotEqual(original['evidenceFingerprint'], detached['evidenceFingerprint'])
        for field in ('leaderFingerprint', 'evidenceFingerprint'):
            self.assertNotEqual(original['sharedLeaderCandidates'][0][field],
                                updated['sharedLeaderCandidates'][0][field])

    @unittest.skipUnless(ASSEMBLY.is_file(), 'Local Q944F assembly drawing unavailable')
    def test_original_q944f_has_two_distinct_printed_shelf_joins(self):
        digest = sha256(ASSEMBLY.read_bytes()).digest()
        reader = PdfReader(ASSEMBLY)
        page = reader.pages[0]
        _, tokens = page_text_tokens(page, 1)
        evidence, excluded = page_part_evidence(page, reader, 1, tokens)
        self.assertEqual(sha256(ASSEMBLY.read_bytes()).digest(), digest)
        independent = {item['serial']: item for item in evidence['leaderCandidates']}
        self.assertEqual(set(independent), {str(n) for n in range(1, 22)} - {'4', '20'})
        expected = [
            ('4', '3', [121.2, 671.49], [120.12, 672.57], [120.12, 665.25], [107.76, 665.25], [96.6, 583.17]),
            ('20', '19', [291.96, 467.25], [291.12, 459.45], [291.12, 466.77], [279.84, 466.77], [267.48, 499.41]),
        ]
        for item, (serial, owner, origin, end, bend, join, tip) in zip(
                evidence['sharedLeaderCandidates'], expected, strict=True):
            self.assertEqual((item['serial'], item['sharedWithSerial']), (serial, owner))
            self.assertEqual(item['token']['text'], serial)
            self.assertEqual([item['token']['x'], item['token']['y']], origin)
            self.assertEqual(item['token']['originRatio'], point_origin_ratio(page, *origin))
            self.assertIn(item['token'], [tokens[i] for i in excluded])
            self.assertEqual((item['textEnd'], item['bend'], item['joinPoint']), (end, bend, join))
            self.assertEqual(independent[owner]['bend'], join)
            self.assertEqual(independent[owner]['arrowEnd'], tip)
            self.assertEqual(item['leaderFingerprint'], independent[owner]['evidenceFingerprint'])
            self.assertTrue(item['needsConfirmation'])
            self.assertNotIn('arrowEnd', item)


if __name__ == '__main__':
    unittest.main()
