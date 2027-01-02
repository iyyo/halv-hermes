"""Position evidence requires the group note, visible leader and indicated hole track."""

from pathlib import Path
import unittest

from pypdf import PdfReader, PdfWriter
from pypdf.generic import DecodedStreamObject, NameObject, RectangleObject

from cad_pdf_outline_frames import frame_labels, outline_geometry
from cad_pdf_outline_position import position_groups
from cad_pdf_outline_text import outline_text


_SAMPLES = Path(__file__).resolve().parents[3] / '.codex'
_FRAME = {'text': '位置度 Ø0.12 C A', 'box': (145, 35, 210, 45), 'origin': (158, 37, 178, 43)}
_NOTE = {'text': 'G12  2 孔', 'box': (145, 47, 178, 53), 'angle': 0}
_SHELF = '135 40 m 145 40 l S'
_SHAFT = '105 70 m 135 40 l S'
_HEAD = '105 70 m 109 68 l 107 66 l h f'


def _circle(x, radius):
    return (f'q {radius} 0 0 {radius} {x} 70 cm 1 0 m '
            '1 .552285 .552285 1 0 1 c -.552285 1 -1 .552285 -1 0 c '
            '-1 -.552285 -.552285 -1 0 -1 c .552285 -1 1 -.552285 1 0 c S Q')


def _sheet(shelf=_SHELF, shaft=_SHAFT, head=_HEAD, rotation=0):
    writer = PdfWriter()
    page = writer.add_blank_page(width=240, height=140)
    page.cropbox = RectangleObject((10, 10, 230, 130))
    page.rotate(rotation)
    stream = DecodedStreamObject()
    data = ' '.join([_circle(70, 45), _circle(70, 10), _circle(100, 5), _circle(40, 5),
                     shelf, shaft, head])
    stream.set_data(data.encode('ascii'))
    page[NameObject('/Contents')] = writer._add_object(stream)
    return page


def _groups(page, notes=(_NOTE,), frame=_FRAME):
    geometry = outline_geometry(page, page.get_contents().operations, {})
    return position_groups(page, list(notes), [frame], geometry)


class PositionEvidenceTests(unittest.TestCase):
    def test_rotated_crop_maps_value_center_and_holes(self):
        group, = _groups(_sheet(rotation=90))
        self.assertEqual(set(group), {'x', 'y', 'text', 'group', 'holes'})
        self.assertEqual((group['group'], group['text']), ('G12', _FRAME['text']))
        self.assertAlmostEqual(group['x'], .25)
        self.assertAlmostEqual(group['y'], 158 / 220)
        holes = sorted(group['holes'], key=lambda p: p['y'])
        for point, y in zip(holes, (30 / 220, 90 / 220), strict=True):
            self.assertAlmostEqual(point['x'], .5)
            self.assertAlmostEqual(point['y'], y)

    def test_polyline_and_triangle_base_also_form_a_continuous_leader(self):
        group, = _groups(_sheet(shelf='', shaft='145 40 m 135 40 l 108 67 l S'))
        self.assertEqual([point['x'] for point in group['holes']], [90 / 220, 30 / 220])

    def test_requires_one_explicit_note_above_the_position_frame(self):
        page = _sheet()
        for notes in ([], [_NOTE, dict(_NOTE, text='G3 2 孔')], [dict(_NOTE, angle=90)],
                      [dict(_NOTE, box=(145, 25, 178, 31))], [dict(_NOTE, box=(105, 47, 138, 53))],
                      [dict(_NOTE, text='G12 2 孔，首孔 30°')], [dict(_NOTE, text='G12 2×通孔 Ø10')],
                      [dict(_NOTE, text='G1000 2 孔')], [dict(_NOTE, text='G12 4 孔')]):
            with self.subTest(notes=notes):
                self.assertEqual(_groups(page, notes), [])
        self.assertEqual(_groups(page, frame=dict(_FRAME, text='平面度 0.12')), [])

    def test_missing_ambiguous_or_unpainted_leader_is_rejected(self):
        for page in (
            _sheet(shelf=''), _sheet(shaft=''), _sheet(head=''),
            _sheet(shelf='135 40 m 144 40 l S'),
            _sheet(shaft='105 70 m 134 40 l S'),
            _sheet(shaft='105 70 m 135 40 l n'),
            _sheet(shaft='q 120 10 100 100 re W n ' + _SHAFT + ' Q'),
            _sheet(shaft=_SHAFT + ' 135 40 m 120 25 l S'),
            _sheet(head='105 70 m 101 72 l 103 74 l h f'),
            _sheet(shaft='104 71 m 135 40 l S', head='104 71 m 108 69 l 106 67 l h f'),
        ):
            with self.subTest(data=page.get_contents().get_data()[-100:]):
                self.assertEqual(_groups(page), [])


class PositionAttachmentTests(unittest.TestCase):
    def test_controlled_holes_from_pdf_only(self):
        cases = (
            ('qe2Aje', 'G1', '位置度 Ø0.1 A B', (.687498, .412137),
             {(.595112, .361356), (.473382, .533427), (.351652, .361356), (.473382, .189286)}),
            ('iSSDIL', 'G3', '位置度 Ø0.05 A B C', (.572680, .491970),
             {(.528996, .439483), (.428270, .297102)}),
        )
        for name, group, text, origin, holes in cases:
            with self.subTest(name=name):
                path = next((_SAMPLES / ('HALV-CAD-' + name)).glob('*.pdf'), None)
                if not path:
                    self.skipTest('Local CAD attachment missing: ' + name)
                page = PdfReader(path).pages[0]
                labels = outline_text(page)
                geometry = outline_geometry(page, page.get_contents().operations, {})
                frames, _ = frame_labels(geometry, labels, {})
                item, = position_groups(page, labels, frames, geometry)
                self.assertEqual((item['group'], item['text']), (group, text))
                self.assertEqual((round(item['x'], 6), round(item['y'], 6)), origin)
                self.assertEqual(len(item['holes']), len(holes))
                self.assertEqual({(round(p['x'], 6), round(p['y'], 6)) for p in item['holes']}, holes)


if __name__ == '__main__':
    unittest.main()
