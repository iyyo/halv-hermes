"""Check source PDF geometry independently of printed hole dimensions."""

from math import cos, sin, tau
from pathlib import Path
import unittest
from unittest.mock import patch

from pypdf import PageObject, PdfReader, PdfWriter
from pypdf.generic import (ArrayObject, DecodedStreamObject, DictionaryObject, FloatObject,
                           NameObject, RectangleObject, TextStringObject)

from cad_source_pdf_holes import pdf_hole_rings


DRAWINGS = Path.home() / 'Desktop' / '1202halv'
ASSEMBLY = DRAWINGS / 'Q944F-40C DN80总装图.pdf'
STROKES = DRAWINGS / 'J41W-16P DN80.pdf'
SHX = DRAWINGS / 'Q944F-40C_DN80_CAD' / 'Q944F-40C_DN80.pdf'
CENTERS = [(150.06, 100), (100, 50), (50, 100), (100, 150)]


def sheet(commands: str) -> PageObject:
    page = PageObject.create_blank_page(width=250, height=200)
    stream = DecodedStreamObject()
    stream.set_data(commands.encode('ascii'))
    page[NameObject('/Contents')] = stream
    return page


def outline(x, y, steps=24, close='h'):
    points = []
    for i in range(steps):
        angle = tau * i / 24
        command = 'm' if i == 0 else 'l'
        points.append(f'{x + 4 * cos(angle):.5f} {y + 4 * sin(angle):.5f} {command}')
    return ' '.join([*points, close])


def curved(x, y):
    return (f'q 1 0 0 1 {x} {y} cm 4 0 m 4 2.20914 2.20914 4 0 4 c '
            '-2.20914 4 -4 2.20914 -4 0 c -4 -2.20914 -2.20914 -4 0 -4 c '
            '2.20914 -4 4 -2.20914 4 0 c S Q')


def contours(centers=CENTERS):
    return ' '.join(outline(x, y) for x, y in centers)


class PdfHoleTests(unittest.TestCase):
    def test_preserves_observed_offset_and_clockwise_order_in_compound_path(self):
        page = sheet(contours() + ' S')
        ring, = pdf_hole_rings(page)
        self.assertEqual(len(ring), 4)
        for point, (x, y) in zip(ring, CENTERS, strict=True):
            self.assertEqual(set(point), {'x', 'y'})
            self.assertAlmostEqual(point['x'], x / 250)
            self.assertAlmostEqual(point['y'], 1 - y / 200)

    def test_transformed_cubics_use_rotated_crop_width_for_radius(self):
        curves = ' '.join(curved(x, y) for x, y in CENTERS)
        page = sheet(f'q 2 0 0 2 10 15 cm {curves} Q')
        page.mediabox = RectangleObject((0, 0, 520, 430))
        page.cropbox = RectangleObject((10, 15, 510, 415))
        page.rotate(90)
        with patch('cad_source_hole_rings.hole_rings', return_value=[]) as validate:
            pdf_hole_rings(page)
        circles, aspect = validate.call_args.args
        self.assertEqual(aspect, 400 / 500)
        for (x, y, radius), (px, py) in zip(circles, CENTERS, strict=True):
            self.assertAlmostEqual(x, 2 * py / 400)
            self.assertAlmostEqual(y, 2 * px / 500)
            self.assertAlmostEqual(radius, 8 / 400)
        self.assertEqual([len(group) for group in pdf_hole_rings(page)], [4])

    def test_missing_circle_or_open_contour_invalidates_the_ring(self):
        partial = [(100 + 50 * cos(i * tau / 8), 100 + 50 * sin(i * tau / 8)) for i in range(7)]
        self.assertEqual(pdf_hole_rings(sheet(contours(partial) + ' S')), [])
        for steps, close in [(24, ''), (23, 'h'), (19, 'h')]:
            with self.subTest(steps=steps, close=close):
                first = outline(*CENTERS[0], steps, close)
                page = sheet(first + ' ' + contours(CENTERS[1:]) + ' S')
                self.assertEqual(pdf_hole_rings(page), [])

    def test_partial_cubic_closed_with_chord_and_ellipses_are_excluded(self):
        curves = ' '.join(curved(x, y) for x, y in CENTERS)
        partial = curves.replace('2.20914 -4 4 -2.20914 4 0 c', 'h')
        self.assertEqual(pdf_hole_rings(sheet(partial)), [])
        ellipses = curves.replace('cm 4 0 m', 'cm 1 0 0 .8 0 0 cm 4 0 m')
        self.assertEqual(pdf_hole_rings(sheet(ellipses)), [])

    def test_ignores_unpainted_filled_dashed_and_transparent_paths(self):
        for prefix, operator in [('', 'n'), ('', 'f*'), ('[2 2] 0 d', 'S'), ('/Hidden gs', 'S')]:
            with self.subTest(prefix=prefix, operator=operator):
                page = sheet(f'q {prefix} {contours()} {operator} Q')
                page[NameObject('/Resources')][NameObject('/ExtGState')] = DictionaryObject({
                    NameObject('/Hidden'): DictionaryObject({NameObject('/CA'): FloatObject(0)})})
                self.assertEqual(pdf_hole_rings(page), [])

    def test_rectangular_clips_and_crop_box_must_contain_the_entire_contour(self):
        circles = contours() + ' S'
        cropped = sheet(circles)
        cropped.cropbox = RectangleObject((0, 0, 153, 200))
        self.assertEqual(pdf_hole_rings(cropped), [])
        clipped = f'q 0 0 153 200 re W n {circles} Q'
        self.assertEqual(pdf_hole_rings(sheet(clipped)), [])
        self.assertEqual(len(pdf_hole_rings(sheet(f'{clipped} {circles}'))), 1)

    def test_hidden_cad_layer_cannot_contribute_the_missing_circle(self):
        writer = PdfWriter()
        commands = f'{contours(CENTERS[:3])} S /OC /Layer1 BDC /Span BMC {contours(CENTERS[3:])} S EMC EMC'
        page = writer.add_page(sheet(commands))
        layer = writer._add_object(DictionaryObject({
            NameObject('/Type'): NameObject('/OCG'), NameObject('/Name'): TextStringObject('Hidden')
        }))
        page['/Resources'][NameObject('/Properties')] = DictionaryObject({NameObject('/Layer1'): layer})
        defaults = DictionaryObject({NameObject('/OFF'): ArrayObject([layer])})
        writer.root_object[NameObject('/OCProperties')] = DictionaryObject({
            NameObject('/OCGs'): ArrayObject([layer]), NameObject('/D'): defaults,
        })
        self.assertEqual(pdf_hole_rings(page), [])
        defaults[NameObject('/OFF')] = ArrayObject()
        self.assertEqual(len(pdf_hole_rings(page)), 1)

    def test_text_and_shx_serial_balloons_are_excluded(self):
        text = ' '.join(f'BT 1 0 0 1 {x - 1} {y - 2} Tm ({i}) Tj ET'
                        for i, (x, y) in enumerate(CENTERS, 1))
        self.assertEqual(pdf_hole_rings(sheet(f'{contours()} S {text}')), [])
        page = sheet(contours() + ' S')
        page[NameObject('/Annots')] = ArrayObject([
            DictionaryObject({
                NameObject('/T'): TextStringObject('AutoCAD SHX Text'),
                NameObject('/Subtype'): NameObject('/Square'),
                NameObject('/Contents'): TextStringObject(str(i)),
                NameObject('/Rect'): RectangleObject((x + 2, y - 3, x - 2, y + 3)),
            }) for i, (x, y) in enumerate(CENTERS, 1)
        ])
        self.assertEqual(pdf_hole_rings(page), [])

    def test_empty_and_over_budget_pages_do_not_return_partial_evidence(self):
        self.assertEqual(pdf_hole_rings(PageObject.create_blank_page(width=100, height=100)), [])
        with patch('cad_source_pdf_holes._MAX_OPERATIONS', 120):
            page = sheet(contours() + ' S ' + 'q Q ' * 20)
            self.assertEqual(pdf_hole_rings(page), [])


class LocalSheetTests(unittest.TestCase):
    def assert_centers(self, page, expected):
        ring, = pdf_hole_rings(page)
        for point, (x, y) in zip(ring, expected, strict=True):
            self.assertAlmostEqual(point['x'], x / float(page.cropbox.width))
            self.assertAlmostEqual(point['y'], 1 - y / float(page.cropbox.height))

    @unittest.skipUnless(ASSEMBLY.is_file(), 'Local assembly PDF unavailable')
    def test_assembly_has_six_visible_centers_despite_eight_hole_dimension(self):
        self.assert_centers(PdfReader(ASSEMBLY).pages[0], [
            (444.48, 643.17), (405.36, 620.61), (366.12, 643.17),
            (366.12, 688.41), (405.36, 711.09), (444.48, 688.41),
        ])

    @unittest.skipUnless(STROKES.is_file(), 'Local J41W PDF unavailable')
    def test_section_and_table_alone_supply_no_ring(self):
        self.assertEqual(pdf_hole_rings(PdfReader(STROKES).pages[0]), [])

    @unittest.skipUnless(SHX.is_file(), 'Local two-page SHX PDF unavailable')
    def test_pdf_rotation_and_second_sheet_cubic_ring(self):
        first, second = PdfReader(SHX).pages
        ring, = pdf_hole_rings(first)
        self.assertEqual(len(ring), 6)
        self.assertAlmostEqual(ring[0]['x'], 1 - 608.37 / 841.89)
        self.assertAlmostEqual(ring[0]['y'], 1 - 333.84 / 595.276)
        self.assert_centers(second, [
            (248.94, 229.62), (195.06, 175.74), (118.74, 175.74), (64.86, 229.62),
            (64.86, 305.94), (118.74, 359.82), (195.06, 359.82), (248.94, 305.94),
        ])


if __name__ == '__main__':
    unittest.main()
