"""原图标注与气泡、引线的绝对 SVG 坐标碰撞回归。"""

from math import dist
import unittest

from cad_external_layout import WIDTH, layout


TOP = 176
HEIGHT = 636
CENTER = (780, 494)
OUTLINES = {'rim': (CENTER, 100)}
ROWS = [('rim', ['1'])]


def route(segments=(), boxes=(), locked=False, lines=()):
    positions = {'rim': (.2, .5)} if locked else {}
    return layout(ROWS, OUTLINES, lines, TOP, HEIGHT, positions,
                  annotations=(list(segments), list(boxes)))[0]


class AnnotationTests(unittest.TestCase):
    def test_locked_bubble_and_leader_detect_dimensions_text_and_arrows(self):
        cases = [
            ([((294, 460), (294, 530))], []),  # 只压气泡外沿
            ([((520, 400), (520, 600))], []),
            ([((430, 494), (530, 494))], []),
            ([((540, 495), (540, 495))], []),
            ([], [(288, 490, 294, 498)]),
            ([], [(410, 490, 530, 517)]),
            ([], [(410, 492, 416, 496)]),
        ]
        for segments, boxes in cases:
            with self.subTest(segments=segments, boxes=boxes):
                bubble = route(segments, boxes, locked=True)
                self.assertEqual(bubble.issue, 'annotation')
                self.assertEqual(bubble.point, (.2 * WIDTH, 494))
                self.assertEqual(bubble.start, (680, 494))

    def test_shared_dimension_tip_allows_departure_but_not_overdraw(self):
        for a, b in [((680, 494), (680, 560)), ((682, 493), (780, 494)),
                     ((680, 390), (679, 495))]:
            with self.subTest(a=a, b=b):
                self.assertIsNone(route([(a, b)], locked=True).issue)
        self.assertIsNone(route(boxes=[(680, 491, 690, 497)], locked=True).issue)
        self.assertEqual(route([((680, 494), (636, 494))], locked=True).issue, 'annotation')
        self.assertEqual(route(boxes=[(670, 491, 680, 497)], locked=True).issue, 'annotation')

    def test_avoid_false_positive_for_diagonal_and_near_miss(self):
        bubble = layout(ROWS, OUTLINES, [], TOP, HEIGHT, {'rim': (.2, .25)},
                        annotations=([((580, 360), (630, 360))], [(400, 430, 490, 470)]))[0]
        self.assertIsNone(bubble.issue)
        self.assertIsNone(route([((520, 498), (620, 498))], [(290, 516, 300, 525)], locked=True).issue)

    def test_auto_avoids_each_obstacle_and_can_lock_the_result(self):
        original = route()
        self.assertEqual(original.point, (377, 494))
        for segments, boxes in [
            ([((500, 449), (500, 539))], []),
            ([((358, 490), (358, 505))], []),
            ([], [(520, 490, 536, 498)]),
            ([], [(360, 490, 366, 498)]),
        ]:
            with self.subTest(segments=segments, boxes=boxes):
                auto = route(segments, boxes)
                self.assertNotEqual(auto.point, original.point)
                self.assertIsNone(auto.issue)
                x, y = auto.point
                positions = {'rim': (x / WIDTH, (y - TOP) / HEIGHT)}
                saved = layout(ROWS, OUTLINES, [], TOP, HEIGHT, positions, (segments, boxes))[0]
                self.assertAlmostEqual(dist(auto.point, saved.point), 0)
                self.assertIsNone(saved.issue)

    def test_two_vertical_dimensions_leave_space_above_or_below(self):
        segments = [((x, TOP + 16), (x, TOP + HEIGHT - 16)) for x in (640, 920)]
        bubble = route(segments, lines=[((640, TOP + 24), (920, TOP + 24))])
        self.assertIsNone(bubble.issue)
        self.assertGreater(bubble.point[0] - bubble.radius, 640)
        self.assertLess(bubble.point[0] + bubble.radius, 920)
        self.assertGreater(bubble.point[1], CENTER[1] + 100 + bubble.radius)

    def test_enclosing_dimensions_or_boxes_block_all_automatic_routes(self):
        corners = [(625, 339), (935, 339), (935, 649), (625, 649)]
        segments = list(zip(corners, corners[1:] + corners[:1]))
        boxes = [(min(x, u) - 2, min(y, v) - 2, max(x, u) + 2, max(y, v) + 2)
                 for (x, y), (u, v) in segments]
        full = ((0, TOP, WIDTH, TOP + HEIGHT), ())
        framed, = layout(ROWS, OUTLINES, [], TOP, HEIGHT, {}, annotations=(segments, []), frame=full)
        for blocked in [route(segments), route(boxes=boxes), framed]:
            self.assertEqual(blocked.issue, 'annotation')
            self.assertGreaterEqual(blocked.point[1] - blocked.radius, TOP)
            self.assertLessEqual(blocked.point[1] + blocked.radius, TOP + HEIGHT)

    def test_dense_hole_group_and_concentric_rings_only_move_for_actual_hits(self):
        outlines = {'outer': (CENTER, 229), 'step': (CENTER, 142), 'port': ((958, 494), 20)}
        for i in range(16):
            outlines[str(i)] = ((663 + 15 * i, 494), 2.5)
        rows = [(handle, [str(900000 + i)]) for i, handle in enumerate(outlines)]
        args = rows, outlines, [], 249, 490, {}
        default = layout(*args)
        self.assertFalse(any(b.issue for b in default))
        self.assertEqual(default, layout(*args, annotations=([], [])))
        clear = ([((760, 320), (800, 320))], [(750, 303, 780, 318)])
        self.assertEqual(default, layout(*args, annotations=clear))
        blocked = ([((770, 490), (775, 495))], [(775, 486, 785, 490)])
        rerouted = layout(*args, annotations=blocked)
        self.assertNotEqual(default, rerouted)
        self.assertFalse(any(b.issue for b in rerouted))

    def test_automatic_item_moves_without_displacing_locked_neighbor(self):
        outlines = {**OUTLINES, 'step': (CENTER, 60)}
        rows = ROWS + [('step', ['2'])]
        args = rows, outlines, [], TOP, HEIGHT, {'rim': (.2, .5)}
        fixed, other = layout(*args)
        x, y = other.point
        placed = layout(*args, annotations=([((x, y - 30), (x, y + 30))], []))
        self.assertEqual(placed[0], fixed)
        self.assertNotEqual(placed[1].point, other.point)
        self.assertIsNone(placed[1].issue)

    def test_locked_bounds_and_geometry_keep_priority(self):
        for point, expected in [((0, 0), 'bounds'), ((.5, .5), 'overlap')]:
            result = layout(ROWS, OUTLINES, [], TOP, HEIGHT, {'rim': point},
                            annotations=([], [(0, TOP, WIDTH, TOP + HEIGHT)]))
            self.assertEqual(result[0].issue, expected)


if __name__ == '__main__':
    unittest.main()
