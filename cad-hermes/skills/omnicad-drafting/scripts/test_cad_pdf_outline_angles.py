"""Geometry checks for outlined angular dimensions without a PDF text layer."""

from cmath import rect
from hashlib import sha256
from math import radians, tan
from pathlib import Path
import unittest

from pypdf import PdfWriter
from pypdf.generic import ArrayObject, DecodedStreamObject, NameObject

from cad_pdf_dimension_candidates import _read
from cad_pdf_outline_angles import angle_labels
from cad_source_balloons import read_page


_QUARTER = '140 100 m 140 122.09139 122.09139 140 100 140 c'
_FIRST = '139 104 m 140 100 l 141 104 l h f'
_LAST = '104 139 m 100 140 l 104 141 l h f'


def _page(*commands: str):
    page = PdfWriter().add_blank_page(width=600, height=600)
    # pypdf skips operand visitors entirely for an empty resource dictionary.
    page['/Resources'][NameObject('/ProcSet')] = ArrayObject([NameObject('/PDF')])
    stream = DecodedStreamObject()
    stream.set_data('\n'.join(commands).encode('ascii'))
    page[NameObject('/Contents')] = stream
    return page


def _label(text='90°', x=132, y=132, angle=315):
    return dict(text=text, box=(x - 5, y - 5, x + 5, y + 5), angle=angle)


def _point(p):
    return f'{p.real:.7f} {p.imag:.7f}'


def _arc(start, stop):
    origin = 100 + 100j
    first, last = (rect(40, radians(angle)) for angle in (start, stop))
    factor = 4j / 3 * tan(radians(stop - start) / 4)
    a, b = origin + first, origin + last
    return f'{_point(a)} m {_point(a + first * factor)} {_point(b - last * factor)} {_point(b)} c S'


def _arrow(angle, side):
    radius = rect(1, radians(angle))
    tip = 100 + 100j + 40 * radius
    base = tip + 4j * side * radius
    return f'{_point(base - radius)} m {_point(tip)} l {_point(base + radius)} l h f'


def _outside(sweep, side):
    tip = sweep if side > 0 else 0
    angle = tip + 12 * side
    radius = rect(1, radians(angle))
    join = 100 + 100j + 40 * radius
    end = join + 12j * side * radius
    center = (join + end) / 2 + 5 * radius
    label = _label(f'{sweep}°', center.real, center.imag, angle + 90)
    return [_arc(0, sweep), _arrow(0, -1), _arrow(sweep, 1), _arc(angle, tip),
            f'{_point(join)} m {_point(end)} l S'], label


class OutlineAngleTests(unittest.TestCase):
    def test_standalone_value_only(self):
        page = _page(_QUARTER, 'S', _FIRST, _LAST)
        actual = _label()
        labels = [_label('首孔 90°'), _label('3×Ø10×90°'), _label('90'), _label('89°'),
                  actual, _label(angle=0), _label(y=160), _label(x=145, y=119)]
        result = angle_labels(page, labels, _read(page)[2])
        self.assertEqual(result, [actual])
        self.assertIs(result[0], actual)

    def test_requires_painted_circular_stroke_and_both_tangents(self):
        for commands in [
            (_FIRST, _LAST),
            (_QUARTER, 'n', _FIRST, _LAST),
            (_QUARTER, 'f', _FIRST, _LAST),
            (_QUARTER, 'S', _FIRST),
            (_QUARTER, 'S', _FIRST, '99 136 m 100 140 l 101 136 l h f'),
            ('140 100 m 100 140 l S', _FIRST, _LAST),
            ('140 100 m 140 132.09139 122.09139 130 100 140 c S', _FIRST, _LAST),
        ]:
            with self.subTest(commands=commands):
                page = _page(*commands)
                self.assertEqual(angle_labels(page, [_label()], _read(page)[2]), [])

    def test_two_segments_and_flipped_inside_label(self):
        page = _page(_QUARTER, '77.90861 140 60 122.09139 60 100 c S',
                     _FIRST, '59 104 m 60 100 l 61 104 l h f')
        inside = _label('180°', 100, 134, 180)
        self.assertEqual(angle_labels(page, [inside], _read(page)[2]), [inside])

    def test_arrowheads_cover_both_ends_of_decimal_angle(self):
        # Each head covers 6 degrees of a radius-40 arc. The stroke spans only 55.5 degrees.
        page = _page(
            '81.37542 104.60049 m 93.03422 98.4665 106.96578 98.4665 118.62458 104.60049 c S',
            '80.87542 103.75049 m 77.77719 106.74122 l 81.87542 105.45049 l h f',
            '119.12458 103.75049 m 122.22281 106.74122 l 118.12458 105.45049 l h f',
        )
        actual = _label('67.5°', 100, 106, 0)
        labels = [_label('55.5°', 100, 106, 0), actual]
        self.assertEqual(angle_labels(page, labels, _read(page)[2]), [actual])

    def test_transformed_equal_dimensions_retain_input_order(self):
        page = _page('q 0 2 -2 0 500 0 cm', _QUARTER, 'S', _FIRST, _LAST, 'Q',
                     _QUARTER, 'S', _FIRST, _LAST)
        labels = [_label(), _label(x=236, y=264, angle=45)]
        self.assertEqual(angle_labels(page, labels, _read(page)[2]), labels)

    def test_ambiguous_nearby_values_are_not_assigned_twice(self):
        page = _page(_QUARTER, 'S', _FIRST, _LAST)
        labels = [_label(), _label(x=124, y=124)]
        self.assertEqual(angle_labels(page, labels, _read(page)[2]), [])

    def test_outside_heads_with_tangent_text_on_either_side(self):
        for sweep, side in ((.5, 1), (3.75, -1), (9, 1)):
            with self.subTest(sweep=sweep, side=side):
                commands, label = _outside(sweep, side)
                page = _page(*commands)
                labels = [dict(label, text='首孔 ' + label['text']), dict(label, text='6°'), label]
                self.assertEqual(angle_labels(page, labels, _read(page)[2]), [label])

    def test_outside_heads_with_centered_label_and_shorter_chord_than_head(self):
        page = _page(_arc(0, 3), _arrow(0, -1), _arrow(3, 1))
        label = _label('3°', 145, 101, 271.5)
        self.assertEqual(angle_labels(page, [label], _read(page)[2]), [label])

    def test_displaced_text_requires_arc_heads_and_continuous_tangent(self):
        commands, label = _outside(3, -1)
        for index, replacement in (
            (0, ''), (0, _arc(0, 3).replace('c S', 'c n')), (0, _arc(0, 4)),
            (1, ''), (2, _arrow(3, -1)), (3, ''), (3, _arc(-12, -2)),
            (4, ''), (4, 'q 1 0 0 1 1 0 cm ' + commands[4] + ' Q'),
            (4, 'q 0 0 20 20 re W n ' + commands[4] + ' Q'),
        ):
            with self.subTest(index=index, replacement=replacement):
                page = _page(*commands[:index], replacement, *commands[index + 1:])
                self.assertEqual(angle_labels(page, [label], _read(page)[2]), [])
        page = _page(*commands)
        self.assertEqual(angle_labels(page, [label, dict(label)], _read(page)[2]), [])
        self.assertEqual(angle_labels(page, [dict(label, angle=0)], _read(page)[2]), [])

    def test_native_flange_attachment_recovers_one_small_first_hole_angle(self):
        folder = Path(__file__).resolve().parents[3] / '.codex' / 'HALV-CAD-muZVhT'
        path = next(folder.glob('*.pdf'), None)
        if path is None:
            self.skipTest('Local native flange attachment missing')
        report = read_page(path, sha256(path.read_bytes()).hexdigest(), 1)
        self.assertFalse(report['incomplete'])
        self.assertCountEqual([row['text'] for row in report['items']],
                              ['20', 'Ø200', 'PCD Ø160', 'Ø60', 'Ø18', '6', '6×Ø10', '4×Ø12', 'PCD Ø110', '2°'])
