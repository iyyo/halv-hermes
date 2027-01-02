"""Connection-end view evidence exposed by the precision report."""

import math
import unittest

import ezdxf
from ezdxf.math import Matrix44

from cad_dwg_precision import precision_review
from cad_valve_connection import GEOMETRY_LAYER, NOTES_LAYER, connection_geometry


def _connection_document():
    doc = ezdxf.new(units=4)
    model = doc.modelspace()
    geometry = 'CONNECTION_GEOMETRY_MM'
    notes = 'CONNECTION_NOTES'
    doc.layers.add(geometry)
    doc.layers.add(notes)
    center = (130, 145)
    model.add_circle(center, 100, dxfattribs={'layer': geometry})
    model.add_circle(center, 66, dxfattribs={'layer': geometry})
    model.add_circle(center, 80, dxfattribs={'layer': notes})
    for index in range(8):
        angle = math.tau * index / 8
        model.add_circle((130 + 80 * math.cos(angle), 145 + 80 * math.sin(angle)), 9,
                         dxfattribs={'layer': geometry})
    model.add_line((330, 45), (330, 245), dxfattribs={'layer': geometry})
    model.add_line((610, 45), (610, 245), dxfattribs={'layer': geometry})
    return doc


class ConnectionViewMatchTests(unittest.TestCase):
    def test_mirror_uses_world_coordinates_for_the_end_pitch_and_each_hole(self):
        doc = _connection_document()
        before = connection_geometry(doc)['connectionEnd']
        for entity in doc.modelspace():
            entity.transform(Matrix44.scale(-1, 1, 1))
        end = connection_geometry(doc)['connectionEnd']
        self.assertEqual(end['center'], [-130, 145])
        self.assertEqual(end['bounds'], [-230, 45, -30, 245])
        self.assertEqual(end['pitch'], before['pitch'])
        expected = {hole['handle']: [-hole['center'][0], hole['center'][1]] for hole in before['holes']}
        self.assertEqual({hole['handle']: hole['center'] for hole in end['holes']}, expected)
        self.assertEqual([hole['angleDegrees'] for hole in end['holes']], list(range(0, 360, 45)))
        self.assertEqual(end['holes'][0]['handle'], before['holes'][4]['handle'])

    def test_missing_hole_cannot_be_replaced_by_annotation_or_table(self):
        for reason in ('deleted', 'hidden', 'wrong layer', 'dashed', 'frozen'):
            with self.subTest(reason=reason):
                doc = _connection_document()
                model = doc.modelspace()
                hole = model.query('CIRCLE')[3]
                model.add_circle(hole.dxf.center, hole.dxf.radius, dxfattribs={'layer': NOTES_LAYER})
                model.add_text('8-Ø18', dxfattribs={'layer': NOTES_LAYER})
                if reason == 'deleted':
                    model.delete_entity(hole)
                elif reason == 'hidden':
                    hole.dxf.invisible = 1
                elif reason == 'wrong layer':
                    hole.dxf.layer = '0'
                elif reason == 'dashed':
                    hole.dxf.linetype = 'DASHED'
                else:
                    doc.layers.get(GEOMETRY_LAYER).freeze()
                self.assertIsNone(connection_geometry(doc, {'holePattern': {'count': 8, 'diameter': 18}}))
                self.assertEqual(precision_review(doc)['connectionViewMatches'], [])

    def test_ambiguous_geometry_never_picks_the_largest_ring_or_an_inner_pair(self):
        for reason in ('duplicate hole', 'third concentric', 'second ring', 'second end'):
            with self.subTest(reason=reason):
                doc = _connection_document()
                model = doc.modelspace()
                outer, bore, pitch, first = list(model.query('CIRCLE'))[:4]
                if reason == 'duplicate hole':
                    model.add_entity(first.copy())
                elif reason == 'third concentric':
                    pitch.dxf.layer = GEOMETRY_LAYER
                elif reason == 'second ring':
                    for index in range(4):
                        angle = math.tau * (index + 0.25) / 4
                        model.add_circle((130 + 75 * math.cos(angle), 145 + 75 * math.sin(angle)), 3,
                                         dxfattribs={'layer': GEOMETRY_LAYER})
                else:
                    for circle in list(model.query('CIRCLE')):
                        model.add_entity(circle.copy().translate(500, 0, 0))
                self.assertIsNone(connection_geometry(doc))

    def test_holes_must_fit_in_one_flat_annulus_without_overlap(self):
        for reason in ('outside', 'cross bore', 'overlap', 'other elevation', 'tilt'):
            with self.subTest(reason=reason):
                doc = _connection_document()
                outer, bore, pitch, *holes = doc.modelspace().query('CIRCLE')
                if reason == 'outside':
                    outer.dxf.radius = 85
                elif reason == 'cross bore':
                    bore.dxf.radius = 75
                elif reason == 'overlap':
                    outer.dxf.radius, bore.dxf.radius = 150, 30
                    for hole in holes:
                        hole.dxf.radius = 33
                elif reason == 'other elevation':
                    for hole in holes:
                        hole.translate(0, 0, 10)
                else:
                    for circle in (outer, bore, pitch, *holes):
                        circle.dxf.extrusion = (0, 1, 0)
                self.assertIsNone(connection_geometry(doc))

    def test_unavailable_or_ambiguous_pitch_uses_only_visible_hole_centres(self):
        for reason in ('duplicate', 'hidden', 'wrong layer'):
            with self.subTest(reason=reason):
                doc = _connection_document()
                model = doc.modelspace()
                pitch = model.query('CIRCLE')[2]
                if reason == 'duplicate':
                    model.add_entity(pitch.copy())
                elif reason == 'hidden':
                    pitch.dxf.invisible = 1
                else:
                    pitch.dxf.layer = '0'
                result = connection_geometry(doc)
                end = result['connectionEnd']
                self.assertEqual(end['pitch'], {'diameter': 160, 'handle': None, 'source': 'hole-centres'})
                self.assertNotIn(pitch.dxf.handle, end['entityHandles'])
                d1, = [field for field in result['dimensions'] if field['name'] == 'D1']
                self.assertEqual(d1['handles'], [hole['handle'] for hole in end['holes']])

    def test_precision_report_exposes_connection_candidate_without_front_view(self):
        report = precision_review(_connection_document())

        self.assertEqual(report['viewMatches'], [])
        candidate, = report['connectionViewMatches']
        self.assertEqual(candidate['sourceView'], 'connection-end-A')
        self.assertEqual(candidate['targetView'], 'section-view')
        self.assertEqual(candidate['kind'], 'connection-projection')
        self.assertEqual(candidate['status'], 'candidate')
        self.assertTrue(candidate['needsConfirmation'])
        self.assertTrue(candidate['sourceHandles'])
        self.assertTrue(candidate['targetHandles'])
        self.assertNotIn('front-view', candidate)
        self.assertNotIn('front-view', candidate['sourceView'])
        self.assertNotIn('front-view', candidate['targetView'])


if __name__ == '__main__':
    unittest.main()
