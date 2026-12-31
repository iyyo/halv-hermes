"""Connection-end view evidence exposed by the precision report."""

import math
import unittest

import ezdxf

from cad_dwg_precision import precision_review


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
