"""阶梯剖面按原始多段线段号定位切中圆，排除同投影的未切孔。"""

from io import BytesIO
import unittest

from PIL import Image

from cad_dwg_precision import precision_review
from cad_view_preview import comparison
from test_cad_external_section import SectionCase


POINTS = ((-55, 0), (29, 0), (29, 12), (55, 12))


def stepped(axis='x', classic=False, reverse=False, points=POINTS, closed=False):
    case = SectionCase(axis)
    case.face.delete_entity(case.cut)
    case.hole.dxf.center = case.point(35, 12)
    case.face.add_circle(case.point(35, 0), 4)
    for marker, (x, y), offset in zip(case.markers, (points[0], points[-1]), (-3, 3)):
        marker.set_placement(case.point(x + offset, y))
    vertices = [case.point(x, y) for x, y in points]
    if reverse:
        vertices.reverse()
    add = case.face.add_polyline2d if classic else case.face.add_lwpolyline
    case.cut = add(vertices, close=closed, dxfattribs={'linetype': 'CONTINUOUS'})
    return case


def turn(x):
    return (POINTS[0], (x, 0), (x, 12), POINTS[-1])


class SteppedSectionTests(unittest.TestCase):
    def matches(self, case):
        report = precision_review(case.doc)
        self.assertFalse(report['incomplete'])
        self.assertFalse(report.get('viewMatchesIncomplete'))
        return report['viewMatches']

    def check_segments(self, case, expected):
        rows = self.matches(case)
        self.assertCountEqual([row['circleHandle'] for row in rows], expected)
        for row in rows:
            handle = row['circleHandle']
            self.assertEqual(row['insertPath'], [case.front.dxf.handle])
            self.assertEqual(row['diameter'], case.doc.entitydb[handle].dxf.radius * 2)
            projection, = row['projections']
            self.assertEqual(projection['axis'], case.axis)
            self.assertEqual(projection['insertPath'], [case.ref.dxf.handle])
            self.assertEqual(projection['viewName'], 'Profile')
            self.assertCountEqual(projection['edgeHandles'], [e.dxf.handle for e in case.pairs[handle]])
            evidence = projection['section']
            self.assertEqual(evidence['cutHandle'], case.cut.dxf.handle)
            self.assertCountEqual(evidence['markerHandles'], [m.dxf.handle for m in case.markers])
            self.assertEqual(evidence['titleHandle'], case.title.dxf.handle)
            self.assertEqual(evidence['label'], 'A-A')
            self.assertEqual(evidence['scale'], 2)
            if expected[handle] is None:
                self.assertNotIn('cutSegment', evidence)
            else:
                self.assertIs(type(evidence['cutSegment']), int)
                self.assertEqual(evidence['cutSegment'], expected[handle])
        return {row['circleHandle']: row for row in rows}

    def test_line_keeps_original_evidence_without_cut_segment(self):
        case = SectionCase()
        self.check_segments(case, dict.fromkeys(case.pairs))

    def test_both_axes_and_polyline_types_use_original_vertex_order(self):
        for axis in ('x', 'y'):
            for classic in (False, True):
                for reverse in (False, True):
                    with self.subTest(axis=axis, classic=classic, reverse=reverse):
                        case = stepped(axis, classic, reverse)
                        center, hole = (3, 1) if reverse else (1, 3)
                        self.check_segments(case, {
                            case.outer.dxf.handle: center, case.step.dxf.handle: center,
                            case.hole.dxf.handle: hole,
                        })

    def test_center_on_middle_run_and_two_offset_holes(self):
        points = ((-55, -12), (-29, -12), (-29, 0), (29, 0), (29, 12), (55, 12))
        for reverse in (False, True):
            with self.subTest(reverse=reverse):
                case = stepped(reverse=reverse, points=points)
                left = case.face.add_circle((-35, -12), 3)
                case.pairs[left.dxf.handle] = [case.section.add_line((x, 0), (x, 12)) for x in (-38, -32)]
                self.check_segments(case, {
                    case.outer.dxf.handle: 3, case.step.dxf.handle: 3,
                    left.dxf.handle: 5 if reverse else 1, case.hole.dxf.handle: 1 if reverse else 5,
                })

    def test_turn_must_leave_full_hole_diameter_on_one_run(self):
        for x in (30.999, 31, 31.001, 34, 35, 38.999, 39):
            with self.subTest(turn=x):
                case = stepped(points=turn(x))
                expected = {case.outer.dxf.handle: 1, case.step.dxf.handle: 1}
                if x < 31:
                    expected[case.hole.dxf.handle] = 3
                self.check_segments(case, expected)

    def test_shoulder_must_be_complete_and_center_on_a_cutting_run(self):
        for points in (turn(27.999), turn(28), turn(0), ((-55, -6), (0, -6), (0, 12), (55, 12)),
                       ((-55, 2), (29, 2), (29, 12), (55, 12))):
            with self.subTest(points=points):
                self.assertEqual(self.matches(stepped(points=points)), [])
        case = stepped(points=turn(28.001))
        self.check_segments(case, {case.outer.dxf.handle: 1, case.step.dxf.handle: 1, case.hole.dxf.handle: 3})

    def test_invalid_runs_cannot_supply_a_section(self):
        for points in (
            ((-55, 0), (29, 0), (30, 12), (55, 12)),
            ((-55, 0), (29, 0), (29, 12), (55, 13)),
            ((-55, 0), (29, 0), (29, 0), (55, 0)),
            ((-55, 0), (29, 0), (29, 6), (28, 6), (28, 12), (55, 12)),
            ((-55, 0), (29, 0), (29, 12)),
            ((-40, 0), (29, 0), (29, 12), (55, 12)),
        ):
            with self.subTest(points=points):
                self.assertEqual(self.matches(stepped(points=points)), [])

    def test_closed_curved_wide_hidden_and_dashed_cuts(self):
        for classic in (False, True):
            for fault in ('closed', 'arc', 'width', 'hidden', 'dashed'):
                with self.subTest(classic=classic, fault=fault):
                    case = stepped(classic=classic, closed=fault == 'closed')
                    cut = case.cut
                    if fault == 'arc':
                        if classic:
                            cut.vertices[1].dxf.bulge = 0.1
                        else:
                            cut[1] = (29, 0, 0, 0, 0.1)
                    elif fault == 'width':
                        if classic:
                            cut.vertices[0].dxf.start_width = 0.5
                        else:
                            cut.dxf.const_width = 0.5
                    elif fault == 'hidden':
                        cut.dxf.invisible = 1
                    elif fault == 'dashed':
                        cut.dxf.linetype = 'DASHED'
                    self.assertEqual(self.matches(case), [])

    def test_ambiguous_cut_or_unmatched_endpoint_marker(self):
        case = stepped()
        case.markers[1].set_placement((58, 0))
        self.assertEqual(self.matches(case), [])
        case.markers[1].set_placement((58, 12))
        case.face.add_polyline2d(POINTS)
        self.assertEqual(self.matches(case), [])

    def test_comparison_highlights_offset_hole_and_both_profile_edges(self):
        case = stepped(reverse=True)
        rows = self.check_segments(case, {
            case.outer.dxf.handle: 3, case.step.dxf.handle: 3, case.hole.dxf.handle: 1,
        })
        with Image.open(BytesIO(comparison(case.doc, rows[case.hole.dxf.handle]))) as image:
            self.assertEqual(image.format, 'PNG')
            self.assertEqual(image.size, (1024, 228))
            rgb = image.convert('RGB')
            marks = [set(), set()]
            for x in range(image.width):
                for y in range(40, image.height):
                    red, green, blue = rgb.getpixel((x, y))
                    if red > max(green, blue) + 100:
                        marks[x // 512].add((x % 512, y))
            face, side = marks
            self.assertTrue(face)
            # 偏移孔完全位于中心线上方，同投影干扰孔位于中心线上。
            self.assertLess(max(y for _, y in face), image.height / 2)
            columns = {x for x, _ in side}
            self.assertIn(410, columns)
            self.assertIn(450, columns)
            self.assertNotIn(430, columns)


if __name__ == '__main__':
    unittest.main()
