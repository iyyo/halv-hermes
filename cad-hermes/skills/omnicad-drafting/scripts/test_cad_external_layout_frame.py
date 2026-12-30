"""图框、标题栏、引线和锁定位置共同约束气泡布局。"""

from math import dist
import unittest

from cad_external_layout import WIDTH, layout


TOP = 176
HEIGHT = 636
CENTER = (780, 494)
FULL = (0, TOP, WIDTH, TOP + HEIGHT)
NARROW = (650, 364, 910, 624)


def route(bounds=FULL, reserved=(), locked=None, count=1, annotations=((), ()), lines=()):
    outlines = {str(i): (CENTER, 100 - 8 * i) for i in range(count)}
    rows = [(handle, [handle]) for handle in outlines]
    frame = None if bounds is None else (bounds, reserved)
    return layout(rows, outlines, lines, TOP, HEIGHT, locked or {}, annotations, frame=frame)


class FrameLayoutTests(unittest.TestCase):
    def assert_inside(self, bubble, bounds):
        l, t, r, b = bounds
        x, y = bubble.point
        self.assertGreaterEqual(min(x - l, r - x, y - t, b - y), bubble.radius)
        x, y = bubble.start
        self.assertGreaterEqual(min(x - l, r - x, y - t, b - y), 0)

    def test_canvas_outside_frame_coordinates_and_default_layout(self):
        default = route(None, count=4)
        self.assertEqual(route(count=4), default)
        self.assertEqual(route((-500, -100, 3000, 2000), count=4), default)
        shifted = route((630, -900, 930, 2000), count=4)
        for bubble in shifted:
            self.assertIsNone(bubble.issue)
            self.assert_inside(bubble, FULL)
            self.assert_inside(bubble, (630, -900, 930, 2000))

    def test_narrow_frame_fits_eight_without_shrinking_and_can_relock(self):
        placed = route(NARROW, count=8)
        self.assertEqual(placed, route(NARROW, count=8))
        locks = {}
        for i, bubble in enumerate(placed):
            self.assertIsNone(bubble.issue)
            self.assertEqual(bubble.radius, 20)
            self.assert_inside(bubble, NARROW)
            self.assertGreaterEqual(dist(bubble.point, CENTER), 122)
            x, y = bubble.point
            locks[str(i)] = x / WIDTH, (y - TOP) / HEIGHT
        for original, locked in zip(placed, route(NARROW, locked=locks, count=8)):
            self.assertAlmostEqual(dist(original.point, locked.point), 0)
            self.assertIsNone(locked.issue)

    def test_locked_circle_rim_and_leader_start_must_be_inside(self):
        lock = {'0': (.2, .5)}
        for frame in ((300, 200, 1200, 700), (100, 200, 660, 700)):
            result, = route(frame, locked=lock)
            self.assertEqual(result.point, (312, 494))
            self.assertEqual(result.start, (680, 494))
            self.assertEqual(result.issue, 'frame')
        outside, = route(NARROW, locked={'0': (0, 0)})
        self.assertEqual(outside.issue, 'bounds')

    def test_title_intercepts_rim_leader_or_tip_and_diagonal_near_miss(self):
        lock = {'0': (.2, .5)}
        for box in ((288, 490, 294, 498), (450, 460, 470, 510), (680, 491, 705, 495)):
            bubble, = route(reserved=[box], locked=lock)
            self.assertEqual(bubble.issue, 'frame')
            self.assertEqual(bubble.point, (312, 494))
        diagonal, = route(reserved=[(580, 360, 630, 390)], locked={'0': (.2, .25)})
        self.assertIsNone(diagonal.issue)

    def test_reroute_away_from_title_with_annotations_and_original_geometry(self):
        title = (490, 180, 630, 810)
        bounds = (300, 176, 1000, 812)
        labels = ([], [(630, 176, 999, 380)])
        lines = [((630, 640), (999, 640))]
        bubble, = route(bounds, [title], annotations=labels, lines=lines)
        self.assertIsNone(bubble.issue)
        self.assert_inside(bubble, bounds)
        self.assertGreater(bubble.point[0] - bubble.radius, title[2])
        self.assertGreater(bubble.point[1] - bubble.radius, 380)
        self.assertGreater(abs(bubble.point[1] - 640), bubble.radius)
        self.assertGreaterEqual(dist(bubble.point, CENTER), 122)

    def test_automatic_neighbor_respects_valid_lock(self):
        lock = {'0': (655 / WIDTH, .5)}
        fixed, other = route((625, 330, 935, 658), locked=lock, count=2)
        self.assertEqual(fixed.point, (655, 494))
        self.assertIsNone(fixed.issue)
        self.assertIsNone(other.issue)
        self.assertGreaterEqual(dist(fixed.point, other.point), 43)

    def test_dense_row_fans_out_within_reduced_columns(self):
        outlines = {'outer': (CENTER, 229), 'step': (CENTER, 142), 'port': ((958, 494), 20)}
        for i in range(16):
            outlines[str(i)] = ((663 + 15 * i, 494), 2.5)
        rows = [(handle, [str(900000 + i)]) for i, handle in enumerate(outlines)]
        bounds = (460, 245, 1100, 742)
        placed = layout(rows, outlines, [], 249, 490, {}, frame=(bounds, ()))
        self.assertEqual(len(placed), 19)
        for bubble in placed:
            self.assert_inside(bubble, bounds)
            self.assertIsNone(bubble.issue)

    def test_no_room_for_circle_or_leader_reports_frame(self):
        for bounds, reserved in [
            ((680, 394, 880, 594), ()),
            ((760, 190, 800, 790), ()),
            ((-300, -100, -20, 40), ()),
            (FULL, [FULL]),
            (FULL, [(675, 388, 885, 600)]),
        ]:
            with self.subTest(bounds=bounds, reserved=reserved):
                bubble, = route(bounds, reserved)
                self.assertEqual(bubble.issue, 'frame')
                self.assert_inside(bubble, FULL)
