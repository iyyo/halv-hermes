"""独立缩放剖面须同时具备剖切标记、唯一标题和原始几何依据。"""

from io import BytesIO
import unittest

import ezdxf
from PIL import Image

from cad_dwg_precision import precision_review
from cad_view_preview import comparison


class SectionCase:
    def __init__(self, axis='x', title='SECTION A-A', mtext=False):
        self.doc = ezdxf.new(units=4)
        self.model = self.doc.modelspace()
        self.face = self.doc.blocks.new('Face')
        self.section = self.doc.blocks.new('Profile')
        self.front = self.model.add_blockref(self.face.name, (0, 0))
        self.ref = self.model.add_blockref(self.section.name, (220, 100), dxfattribs={'xscale': 2, 'yscale': 2})
        self.axis = axis
        self.outer = self.face.add_circle((0, 0), 45)
        self.step = self.face.add_circle((0, 0), 28)
        self.hole = self.face.add_circle(self.point(35, 0), 4)
        self.cut = self.face.add_line(self.point(-55, 0), self.point(55, 0), dxfattribs={'linetype': 'CONTINUOUS'})
        self.markers = [self.face.add_text('A', height=2.5).set_placement(self.point(x, 0)) for x in (-58, 58)]
        self.pairs = self.profile(self.section)
        if mtext:
            self.title = self.section.add_mtext(title, dxfattribs={'char_height': 2.5, 'insert': (-8, -9)})
        else:
            self.title = self.section.add_text(title, height=2.5).set_placement((-8, -9))

    def point(self, x, y):
        return (x, y) if self.axis == 'x' else (y, x)

    def profile(self, block):
        pairs = {}
        for circle, positions, low, high in ((self.outer, (-45, 45), 0, 12),
                                             (self.step, (-28, 28), 12, 18),
                                             (self.hole, (31, 39), 0, 12)):
            pairs[circle.dxf.handle] = [block.add_line(self.point(x, low), self.point(x, high)) for x in positions]
        return pairs


class ExternalSectionTests(unittest.TestCase):
    def matches(self, case):
        report = precision_review(case.doc)
        self.assertFalse(report['incomplete'])
        self.assertFalse(report.get('viewMatchesIncomplete'))
        return report['viewMatches']

    def check_section(self, case, circles=None):
        rows = self.matches(case)
        expected = (case.outer, case.step, case.hole) if circles is None else circles
        self.assertCountEqual([row['circleHandle'] for row in rows], [c.dxf.handle for c in expected])
        for row in rows:
            self.assertEqual(row['insertPath'], [case.front.dxf.handle])
            self.assertEqual(row['viewName'], 'Face')
            self.assertEqual(row['diameter'], 2 * case.doc.entitydb[row['circleHandle']].dxf.radius)
            side, = row['projections']
            self.assertEqual(side['insertPath'], [case.ref.dxf.handle])
            self.assertEqual(side['viewName'], 'Profile')
            self.assertEqual(side['axis'], case.axis)
            edges = case.pairs[row['circleHandle']]
            self.assertCountEqual(side['edgeHandles'], [edge.dxf.handle for edge in edges])
            section = side['section']
            self.assertCountEqual(section['markerHandles'], [marker.dxf.handle for marker in case.markers])
            self.assertEqual(section['label'], 'A-A')
            self.assertEqual(section['cutHandle'], case.cut.dxf.handle)
            self.assertEqual(section['titleHandle'], case.title.dxf.handle)
            self.assertEqual(section['scale'], 2)
        return rows

    def test_titles_and_both_cut_axes(self):
        for axis in ('x', 'y'):
            for title in ('SECTION A-A', '剖面 A-A', 'A-A'):
                for mtext in (False, True):
                    with self.subTest(axis=axis, title=title, mtext=mtext):
                        self.check_section(SectionCase(axis, title, mtext))

    def test_off_cut_hole_is_excluded_even_when_its_projection_coincides(self):
        for axis in ('x', 'y'):
            with self.subTest(axis=axis):
                case = SectionCase(axis)
                other = case.face.add_circle(case.point(35, 12), 4)
                self.check_section(case)
                case.face.delete_entity(other)
                case.hole.dxf.center = case.point(35, 12)
                self.check_section(case, (case.outer, case.step))

    def test_both_markers_must_match_and_be_near_opposite_ends(self):
        case = SectionCase()
        case.markers[1].dxf.text = 'B'
        self.assertEqual(self.matches(case), [])
        case.markers[1].dxf.text = 'A'
        for point in ((60.1, 0), (-56, 0)):
            with self.subTest(point=point):
                case.markers[1].set_placement(point)
                self.assertEqual(self.matches(case), [])
        case.markers[1].set_placement((60, 0))
        self.check_section(case)

    def test_wrong_title_or_ambiguous_evidence(self):
        for title in ('SECTION B-B', 'A-B', 'NOTE SECTION A-A', 'A'):
            with self.subTest(title=title):
                self.assertEqual(self.matches(SectionCase(title=title)), [])
        for duplicate in ('marker', 'cut', 'title', 'section', 'face'):
            with self.subTest(duplicate=duplicate):
                case = SectionCase()
                if duplicate == 'marker':
                    case.face.add_text('A', height=2.5).set_placement((57, 1))
                elif duplicate == 'cut':
                    case.face.add_line((-55, 0), (55, 0))
                elif duplicate == 'title':
                    case.section.add_text('剖面 A-A', height=2.5).set_placement((10, -9))
                elif duplicate == 'section':
                    case.model.add_blockref('Profile', (450, 100), dxfattribs={'xscale': 2, 'yscale': 2})
                else:
                    case.model.add_blockref('Face', (0, 350))
                self.assertEqual(self.matches(case), [])

    def test_hidden_or_noncontinuous_evidence(self):
        case = SectionCase()
        for entity in (case.front, case.ref, case.cut, *case.markers, case.title):
            with self.subTest(handle=entity.dxf.handle):
                entity.dxf.invisible = 1
                self.assertEqual(self.matches(case), [])
                entity.dxf.invisible = 0
        case.cut.dxf.linetype = 'DASHED'
        self.assertEqual(self.matches(case), [])

    def test_two_reference_diameters_and_hole_width_use_unscaled_geometry(self):
        for name in ('outer', 'step'):
            with self.subTest(reference=name):
                case = SectionCase()
                case.pairs[getattr(case, name).dxf.handle][1].translate(1, 0, 0)
                self.assertEqual(self.matches(case), [])
        case = SectionCase()
        case.ref.dxf.yscale = 3
        self.assertEqual(self.matches(case), [])
        case.ref.dxf.yscale = 2
        # 模型上两边间距为 8，块内实际宽度仅 4。
        left, right = case.pairs[case.hole.dxf.handle]
        left.translate(2, 0, 0)
        right.translate(-2, 0, 0)
        self.check_section(case, (case.outer, case.step))

    def test_aligned_section_cannot_fall_back_to_regular_side(self):
        case = SectionCase()
        case.ref.dxf.insert = (0, -100)
        case.ref.dxf.xscale = case.ref.dxf.yscale = 1
        case.hole.dxf.center = (35, 12)
        rows = self.matches(case)
        self.assertCountEqual([row['diameter'] for row in rows], [90, 56])
        for row in rows:
            projection, = row['projections']
            self.assertEqual(projection['section']['scale'], 1)
        case.markers[1].dxf.text = 'B'
        self.assertEqual(self.matches(case), [])

    def test_section_requires_same_plane_and_orientation(self):
        case = SectionCase()
        case.ref.dxf.rotation = 90
        self.assertEqual(self.matches(case), [])
        case.front.dxf.rotation = 90
        rows = self.matches(case)
        self.assertEqual([r['projections'][0]['axis'] for r in rows], ['y'] * 3)
        case.ref.dxf.insert = (220, 100, 1)
        self.assertEqual(self.matches(case), [])

    def test_regular_side_and_section_coexist_in_comparison(self):
        case = SectionCase()
        block = case.doc.blocks.new('Side')
        regular = case.profile(block)
        ref = case.model.add_blockref('Side', (0, -100))
        rows = self.matches(case)
        self.assertCountEqual([row['circleHandle'] for row in rows], regular)
        for row in rows:
            self.assertEqual(len(row['projections']), 2)
            side, = [p for p in row['projections'] if 'section' not in p]
            section, = [p for p in row['projections'] if 'section' in p]
            self.assertEqual(side['insertPath'], [ref.dxf.handle])
            self.assertCountEqual(side['edgeHandles'], [e.dxf.handle for e in regular[row['circleHandle']]])
            self.assertEqual(section['insertPath'], [case.ref.dxf.handle])
            self.assertEqual(section['section']['titleHandle'], case.title.dxf.handle)
        hole, = [row for row in rows if row['circleHandle'] == case.hole.dxf.handle]
        with Image.open(BytesIO(comparison(case.doc, hole))) as image:
            self.assertEqual(image.format, 'PNG')
            self.assertEqual(image.size, (1536, 342))
            for left in (0, 512, 1024):
                panel = image.crop((left, 40, left + 512, image.height)).convert('RGB')
                colors = panel.getcolors(maxcolors=panel.width * panel.height)
                self.assertTrue(any(r > max(g, b) + 100 for _, (r, g, b) in colors))

    def test_reversed_dimension_uses_section_path_and_local_hole_size(self):
        case = SectionCase()
        for factor in (0.5, 1):
            case.model.add_linear_dim(base=(290, 85), p1=(298, 112), p2=(282, 112),
                                      override={'dimlfac': factor}).render()
        report = precision_review(case.doc)
        self.assertFalse(report.get('viewMatchesIncomplete'))
        correct, conflict = report['dimensions']
        edges = case.pairs[case.hole.dxf.handle]
        for row in (correct, conflict):
            self.assertEqual(row['insertPath'], [])
            self.assertEqual(row['definitionMeasurement'], 16)
            self.assertEqual(row['sourceEdges'], {
                'insertPath': [case.ref.dxf.handle], 'handles': [e.dxf.handle for e in reversed(edges)], 'value': 8,
            })
        self.assertEqual(correct['status'], '一致')
        self.assertEqual(conflict['status'], '显示值与块内原始尺寸不符')
        self.assertEqual(report['conflictCount'], 1)


if __name__ == '__main__':
    unittest.main()
