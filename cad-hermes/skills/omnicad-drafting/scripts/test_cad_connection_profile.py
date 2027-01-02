"""Connection profiles must identify the exact PDF edges and rings in DWG order."""

from itertools import pairwise
from math import dist
import os
import unittest
from unittest.mock import patch

from cad_connection_profile import aligned_profile
from cad_dwg_precision import inspect_files
from test_cad_connection_page_selection import ORIGINAL
from test_cad_section import tool


def _project(point, anchor):
    return [target + (value - origin) * anchor['pointsPerUnit']
            for value, origin, target in zip(point, anchor['modelCenter'], anchor['pdfCenter'])]


def _same_path(expected, actual, *, closed=False):
    if len(expected) != len(actual):
        return False
    if closed:
        if expected[0] != expected[-1] or actual[0] != actual[-1]:
            return False
        expected, actual = expected[:-1], actual[:-1]
    for points in (actual, actual[::-1]):
        for offset in range(len(points) if closed else 1):
            ordered = points[offset:] + points[:offset]
            if all(dist(a, b) <= 0.2 for a, b in zip(expected, ordered)):
                return True
    return False


class OriginalProfileTests(unittest.TestCase):
    def _unique_candidates(self, sources, bindings, source_key, binding_key, rows, indices):
        by_id = {source[source_key]: source for source in sources}
        self.assertEqual(len(by_id), len(sources))
        self.assertCountEqual([binding[binding_key] for binding in bindings], list(by_id))
        self.assertEqual(len(set(indices)), len(sources))
        selected = []
        for binding in bindings:
            key = binding[binding_key]
            self.assertEqual(binding['status'], 'matched', key)
            self.assertIs(binding['needsConfirmation'], True, key)
            self.assertEqual(len(binding['candidateIndices']), 1, binding)
            index = binding['candidateIndices'][0]
            self.assertIn(index, range(len(rows)), key)
            selected.append(index)
            yield by_id[key], binding, rows[index]
        self.assertCountEqual(selected, indices)

    def test_q944f_page_two_profile_and_separate_page_one_hint(self):
        pdf = ORIGINAL.with_suffix('.pdf')
        reader = tool('dwgread')
        if not (reader and ORIGINAL.is_file() and pdf.is_file()):
            self.skipTest('Requires the original Q944F DWG/PDF pair and LibreDWG')
        with patch.dict(os.environ, HALV_CAD_DWGREAD=reader):
            report = inspect_files(ORIGINAL, pdf)
        self.assertIsNone(report.get('pdfError'))
        geometry = report['connectionGeometry']
        anchor = geometry['pageAnchor']
        evidence = geometry['pdfSectionEvidence']
        section = geometry['sectionView']
        self.assertEqual(anchor['page'], 2)
        self.assertEqual(evidence['page'], 2)
        hint = geometry['sectionHint']
        self.assertEqual(hint['page'], 1)
        self.assertEqual(hint['strokeCount'], 206)
        left, top, right, bottom = hint['boundsRatio']
        self.assertTrue(0 <= left < right <= 1 and 0 <= top < bottom <= 1)

        view = next(row for row in evidence['viewPartitions'] if row['id'] == 'section-view')
        self.assertEqual(view['status'], 'located')
        self.assertIs(view['needsConfirmation'], True)
        self.assertEqual(len(section['segments']), 17)
        self.assertEqual(len(section['regions']), 2)
        for line, binding, candidate in self._unique_candidates(
                section['segments'], evidence['bindings'], 'handle', 'handle',
                evidence['segments'], view['segmentIndices']):
            expected = [_project(line[key], anchor) for key in ('start', 'end')]
            actual = [candidate['start'], candidate['end']]
            self.assertTrue(_same_path(expected, actual), (binding['handle'], expected, actual))

        for region, binding, candidate in self._unique_candidates(
                section['regions'], evidence['regionBindings'], 'id', 'regionId',
                evidence['closedContours'], view['contourIndices']):
            details = binding['candidates']
            self.assertEqual([item['index'] for item in details], binding['candidateIndices'])
            self.assertEqual(details[0]['bounds'], candidate['bounds'])
            self.assertEqual(details[0]['area'], candidate['area'])
            self.assertIs(candidate['closed'], True)
            expected = [_project(point, anchor) for point in region['points']]
            self.assertTrue(_same_path(expected, candidate['points'], closed=True), region['id'])


def _contour(vertices):
    points = vertices + vertices[:1]
    xs, ys = zip(*vertices)
    area = abs(sum(x * v - y * u for (x, y), (u, v) in pairwise(points))) / 2
    return {'points': points, 'bounds': [min(xs), min(ys), max(xs), max(ys)],
            'area': area, 'closed': True}


def _fixture(width=24, height=40, scale=1.5):
    anchor = {'method': 'vector-hole-pattern', 'modelCenter': [10, 12],
              'pdfCenter': [80, 160], 'pointsPerUnit': scale}
    x = 40 + width
    outlines = [
        [[40, 0], [x, 0], [x, height], [46, height], [46, 10], [40, 10]],
        [[x + 20, 0], [x + 32, 0], [x + 32, height], [x + 20, height]],
    ]
    lines, regions, contours = [], [], []
    for number, vertices in enumerate(outlines):
        region = dict(_contour(vertices), id=f'region-{number}', handles=[])
        regions.append(region)
        for start, end in pairwise(region['points']):
            handle = f'line-{len(lines)}'
            region['handles'].append(handle)
            lines.append({'handle': handle, 'start': start, 'end': end})
        contours.append(_contour([_project(point, anchor) for point in vertices]))
    lines.append({'handle': 'top', 'start': [40, height + 8], 'end': [x + 32, height + 8]})
    segments = [{'start': _project(line['start'], anchor), 'end': _project(line['end'], anchor)}
                for line in lines]
    geometry = {'connectionEnd': {'center': anchor['modelCenter']},
                'sectionView': {'segments': lines, 'regions': regions}}
    return segments, contours, anchor, geometry


class AlignedProfileTests(unittest.TestCase):
    def test_shuffled_pdf_returns_indices_in_dwg_order_at_different_sizes(self):
        for width, height, scale in ((24, 40, 1.5), (56, 95, 0.75), (18, 33, 2)):
            with self.subTest(width=width, height=height, scale=scale):
                segments, contours, anchor, geometry = _fixture(width, height, scale)
                unrelated = {'start': [0, 0], 'end': [10, 10]}
                pdf_lines = segments[1::2] + [unrelated] + segments[::2]
                noise = _contour([[0, 0], [10, 0], [10, 10]])
                pdf_rings = [contours[1], noise, contours[0]]
                indices = [pdf_lines.index(line) for line in segments]
                self.assertEqual(aligned_profile(pdf_lines, pdf_rings, anchor, geometry), (indices, [2, 0]))
                section = geometry['sectionView']
                section['segments'].reverse()
                section['regions'].reverse()
                self.assertEqual(aligned_profile(pdf_lines, pdf_rings, anchor, geometry),
                                 (indices[::-1], [0, 2]))

    def test_reversed_edges_and_shifted_or_reversed_contour_traversal(self):
        segments, contours, anchor, geometry = _fixture()
        for line in segments:
            line['start'], line['end'] = line['end'], line['start']
        for step in (1, -1):
            with self.subTest(step=step):
                vertices = contours[0]['points'][:-1][::step]
                shifted = _contour(vertices[2:] + vertices[:2])
                result = aligned_profile(segments, [shifted, contours[1]], anchor, geometry)
                self.assertEqual(result, (list(range(len(segments))), [0, 1]))

    def test_displaced_or_rescaled_profile_cannot_override_the_hole_anchor(self):
        segments, contours, anchor, geometry = _fixture()
        for change in ({'pdfCenter': [82, 160]}, {'pointsPerUnit': 1.6}):
            with self.subTest(change=change):
                self.assertIsNone(aligned_profile(segments, contours, anchor | change, geometry))

    def test_complete_profile_of_another_width_is_rejected(self):
        segments, contours, anchor, _ = _fixture(width=30)
        _, _, _, geometry = _fixture(width=24)
        self.assertIsNone(aligned_profile(segments, contours, anchor, geometry))

    def test_wrong_endpoint_on_independent_line_rejects_complete_rings(self):
        segments, contours, anchor, geometry = _fixture()
        segments[-1]['end'][0] += 2
        self.assertIsNone(aligned_profile(segments, contours, anchor, geometry))

    def test_nearby_line_must_be_the_actual_contour_edge(self):
        segments, contours, anchor, geometry = _fixture()
        segments[0]['start'][0] += 0.1
        self.assertIsNone(aligned_profile(segments, contours, anchor, geometry))

    def test_same_area_and_bounds_do_not_make_a_mirrored_notch_match(self):
        segments, contours, anchor, geometry = _fixture()
        original = contours[0]
        left, _, right, _ = original['bounds']
        mirrored = _contour([[left + right - x, y] for x, y in original['points'][:-1]])
        self.assertEqual(mirrored['bounds'], original['bounds'])
        self.assertEqual(mirrored['area'], original['area'])
        self.assertIsNone(aligned_profile(segments, [mirrored, contours[1]], anchor, geometry))

    def test_missing_or_open_contour_despite_all_edges(self):
        segments, contours, anchor, geometry = _fixture()
        self.assertIsNone(aligned_profile(segments, contours[:1], anchor, geometry))
        contours[1]['points'].pop()
        self.assertIsNone(aligned_profile(segments, contours, anchor, geometry))

    def test_duplicate_line_or_ring_is_ambiguous_even_in_reverse(self):
        segments, contours, anchor, geometry = _fixture()
        duplicate = {'start': segments[0]['end'], 'end': segments[0]['start']}
        self.assertIsNone(aligned_profile(segments + [duplicate], contours, anchor, geometry))
        duplicate_ring = _contour(contours[1]['points'][:-1][::-1])
        self.assertIsNone(aligned_profile(segments, contours + [duplicate_ring], anchor, geometry))


if __name__ == '__main__':
    unittest.main()
