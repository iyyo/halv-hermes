"""Check leader paths in the displayed PDF crop, including shared shelf references."""

from hashlib import sha256
from io import BytesIO
import unittest
from unittest.mock import patch

from pypdf import PdfReader

from cad_pdf_part_evidence import page_part_evidence
from cad_pdf_part_geometry import trace_part_leaders
from cad_valve_connection_pdf_views import _fingerprint
from cad_valve_table import page_text_tokens
from test_cad_pdf_part_shared import ARROW, ASSEMBLY, BRANCH, SHAFT, SHELF, scan


PRIMARY = [*SHELF, [145, 178], [120, 179], ARROW[1]]


def projected(primary=PRIMARY, branch=BRANCH, rotation=0, join=BRANCH[-1]):
    """Vary the optional geometry supplied for the same verified pair of callouts."""
    def traced(*args):
        leaders, branches, marked = trace_part_leaders(*args)
        branches[0]['joinPoint'] = join
        for item, path in [(leaders[0], primary), (branches[0], branch)]:
            item.pop('pathPoints', None)
            if path is not None:
                item['pathPoints'] = path
        return leaders, branches, marked

    with patch('cad_pdf_part_evidence.trace_part_leaders', side_effect=traced):
        evidence, _ = scan([SHELF, SHAFT, ARROW, BRANCH], rotation=rotation)
    return evidence


class PartPathRatioTests(unittest.TestCase):
    def assert_linked(self, evidence):
        owners = {item['serial']: item for item in evidence['leaderCandidates']}
        branches = evidence['sharedLeaderCandidates']
        for item in [evidence, *owners.values(), *branches]:
            self.assertNotIn('pathPoints', item)
            self.assertEqual(item['evidenceFingerprint'], _fingerprint(item))
        for branch in branches:
            owner = owners[branch['sharedWithSerial']]
            self.assertEqual(branch['leaderFingerprint'], owner['evidenceFingerprint'])
            if 'pathOriginRatios' in branch:
                self.assertEqual(branch['pathOriginRatios'][-1], owner['pathOriginRatios'][1])

    def test_every_vertex_follows_page_crop_and_rotation(self):
        for rotation in (0, 90, 180, 270):
            with self.subTest(rotation=rotation):
                evidence = projected(rotation=rotation)
                self.assert_linked(evidence)
                leader, = evidence['leaderCandidates']
                branch, = evidence['sharedLeaderCandidates']
                self.assertEqual(leader['pathOriginRatios'][-1], leader['arrowOriginRatio'])
                for item, points in [(leader, PRIMARY), (branch, BRANCH)]:
                    for actual, (x, y) in zip(item['pathOriginRatios'], points, strict=True):
                        u, v = (x - 10) / 290, (y - 20) / 200
                        expected = {0: (u, 1 - v), 90: (v, u), 180: (1 - u, v), 270: (1 - v, 1 - u)}
                        for value, target in zip(actual, expected[rotation], strict=True):
                            self.assertAlmostEqual(value, target)

    def test_incomplete_primary_omits_both_paths_without_changing_old_evidence(self):
        legacy = projected(None, None)
        self.assert_linked(legacy)
        for path in [None, [], SHELF, [*SHELF, *([[120, 179]] * 126), ARROW[1]],
                     [*SHELF, [9, 180], ARROW[1]], [*SHELF, [120], ARROW[1]],
                     [*SHELF, [120, float('nan')], ARROW[1]], [*SHELF, ['120', 180], ARROW[1]],
                     [SHELF[1], SHELF[0], ARROW[1]], [*SHELF, SHAFT[1]]]:
            with self.subTest(path=path):
                self.assertEqual(projected(primary=path), legacy)

    def test_missing_or_invalid_branch_keeps_the_complete_owner(self):
        legacy = projected(branch=None)
        self.assert_linked(legacy)
        self.assertIn('pathOriginRatios', legacy['leaderCandidates'][0])
        self.assertNotIn('pathOriginRatios', legacy['sharedLeaderCandidates'][0])
        self.assertEqual(projected(branch=[*BRANCH[:2], [301, 180], BRANCH[-1]]), legacy)
        self.assertEqual(projected(branch=[*BRANCH[:2], ARROW[1]]), legacy)
        other = [171, 180]
        mismatch = projected(branch=[*BRANCH[:2], other], join=other)
        self.assert_linked(mismatch)
        self.assertNotIn('pathOriginRatios', mismatch['sharedLeaderCandidates'][0])

    def test_path_length_limits_and_shared_fingerprint_follow_the_primary(self):
        shortest = projected([*SHELF, ARROW[1]])
        longest = projected([*SHELF, *[[169 - i / 2, 180] for i in range(125)], ARROW[1]])
        for evidence, length in [(shortest, 3), (longest, 128)]:
            self.assert_linked(evidence)
            self.assertEqual(len(evidence['leaderCandidates'][0]['pathOriginRatios']), length)
            self.assertEqual(len(evidence['sharedLeaderCandidates'][0]['pathOriginRatios']), 3)
        for field in ('leaderFingerprint', 'evidenceFingerprint'):
            self.assertNotEqual(shortest['sharedLeaderCandidates'][0][field],
                                longest['sharedLeaderCandidates'][0][field])

    @unittest.skipUnless(ASSEMBLY.is_file(), 'Local Q944F assembly drawing unavailable')
    def test_original_q944f_and_rotated_copy_match_printed_coordinates(self):
        data = ASSEMBLY.read_bytes()
        for rotation in (0, 90):
            with self.subTest(rotation=rotation):
                reader = PdfReader(BytesIO(data))
                page = reader.pages[0]
                if rotation:
                    page.rotate(rotation)
                _, tokens = page_text_tokens(page, 1)
                evidence, _ = page_part_evidence(page, reader, 1, tokens)
                self.assert_linked(evidence)
                leaders = {item['serial']: item for item in evidence['leaderCandidates']}
                branches = {item['serial']: item for item in evidence['sharedLeaderCandidates']}
                self.assertEqual(len(leaders), 19)
                self.assertEqual(set(branches), {'4', '20'})
                for leader in leaders.values():
                    self.assertEqual(leader['pathOriginRatios'][-1], leader['arrowOriginRatio'])
                self.assertEqual({key: item['sharedWithSerial'] for key, item in branches.items()},
                                 {'4': '3', '20': '19'})
                for item, points in [
                    (leaders['3'], [[107.76, 672.57], [107.76, 665.25], [96.84, 584.49], [96.6, 583.17]]),
                    (branches['4'], [[120.12, 672.57], [120.12, 665.25], [107.76, 665.25]]),
                    (leaders['19'], [[279.84, 459.45], [279.84, 466.77], [267.96, 498.21], [267.48, 499.41]]),
                    (branches['20'], [[291.12, 459.45], [291.12, 466.77], [279.84, 466.77]]),
                ]:
                    for actual, (x, y) in zip(item['pathOriginRatios'], points, strict=True):
                        u, v = x / 595.276, y / 841.89
                        expected = (v, u) if rotation else (u, 1 - v)
                        self.assertAlmostEqual(actual[0], expected[0])
                        self.assertAlmostEqual(actual[1], expected[1])
        self.assertEqual(sha256(ASSEMBLY.read_bytes()).digest(), sha256(data).digest())


if __name__ == '__main__':
    unittest.main()
