import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from cad_valve_connection_pdf_contours import reconstruct_hatch_contours


def _segment(start, end):
    from math import atan2, degrees, hypot

    return {'start': list(start), 'end': list(end),
            'length': hypot(end[0] - start[0], end[1] - start[1]),
            'directionDegrees': degrees(atan2(end[1] - start[1],
                                              end[0] - start[0])) % 180}


class PdfContourTests(unittest.TestCase):
    def test_regular_hatch_lines_create_reviewable_closed_contour(self):
        segments = []
        for offset in range(5):
            segments.append(_segment((12, 20 + offset * 5),
                                     (20 + offset * 5, 12)))
        segments.append(_segment((40, 40), (45, 45)))

        contours = reconstruct_hatch_contours(segments, range(len(segments)),
                                              [10, 10, 50, 50])

        self.assertGreaterEqual(len(contours), 1)
        contour = max(contours, key=lambda item: item['area'])
        self.assertTrue(contour['closed'])
        self.assertGreater(contour['area'], 20)
        self.assertGreaterEqual(len(contour['points']), 4)


if __name__ == '__main__':
    unittest.main()
