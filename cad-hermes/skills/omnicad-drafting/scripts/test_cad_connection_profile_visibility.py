"""Check the stroke provenance of connection profiles independently of matching."""

from itertools import pairwise
from pathlib import Path
import unittest
from unittest.mock import patch

from pypdf import PageObject, PdfReader, PdfWriter
from pypdf.generic import (ArrayObject, DecodedStreamObject, DictionaryObject, FloatObject,
                           NameObject, NumberObject, RectangleObject, TextStringObject)

import cad_connection_profile_visibility as visibility
from cad_connection_profile_visibility import visible_profile_paths


ORIGINAL = Path.home() / 'Desktop/1202halv/Q944F-40C_DN80_CAD/Q944F-40C_DN80.pdf'


def _sheet(commands):
    page = PageObject.create_blank_page(width=250, height=200)
    stream = DecodedStreamObject()
    stream.set_data(commands.encode('ascii'))
    page[NameObject('/Contents')] = stream
    return page


def _ring(*points):
    return frozenset(tuple(sorted(edge)) for edge in pairwise((*points, points[0])))


def _with_image(page):
    image = DecodedStreamObject()
    image.set_data(b'\xff')
    image.update({
        NameObject('/Type'): NameObject('/XObject'), NameObject('/Subtype'): NameObject('/Image'),
        NameObject('/ColorSpace'): NameObject('/DeviceGray'), NameObject('/BitsPerComponent'): NumberObject(8),
        NameObject('/Width'): NumberObject(1), NameObject('/Height'): NumberObject(1),
    })
    resources = DictionaryObject(page['/Resources'])
    resources[NameObject('/XObject')] = DictionaryObject({NameObject('/White'): image})
    page[NameObject('/Resources')] = resources
    return page


class ProfileVisibilityTests(unittest.TestCase):
    def test_original_second_page_contains_seventeen_lines_and_two_stepped_profiles(self):
        if not ORIGINAL.is_file():
            self.skipTest('Local Q944F drawing unavailable')
        with ORIGINAL.open('rb') as source:
            reader = PdfReader(source)
            segments, loops = visible_profile_paths(reader.pages[1], reader)
        expected = set()
        for outer, shoulder, inner in [(405.84, 408.36, 438.24), (754.56, 752.04, 722.16)]:
            expected.add(_ring(
                (outer, 349.92), (shoulder, 349.92), (shoulder, 392.28), (inner, 392.28),
                (inner, 143.16), (shoulder, 143.16), (shoulder, 185.52), (outer, 185.52)))
        top = ((498.0, 442.08), (662.4, 442.08))
        edges = {top}.union(*expected)
        self.assertEqual(len(edges), 17)
        self.assertTrue(expected <= loops)
        self.assertTrue(edges <= segments)
        self.assertFalse(any(top in loop for loop in loops))
        # The page's rectangular clipping path is present in the raw paths.
        self.assertNotIn(_ring((0, 74.76), (841.8, 74.76), (841.8, 520.56), (0, 520.56)), loops)

    @unittest.skipUnless(ORIGINAL.is_file(), 'Local Q944F drawing unavailable')
    def test_original_in_memory_overlays_remove_the_target_edge_and_dependent_rings(self):
        top = ((498, 442.08), (662.4, 442.08))
        step = ((405.84, 349.92), (408.36, 349.92))
        with ORIGINAL.open('rb') as source:
            reader = PdfReader(source)
            original = reader.pages[1]
            data = b'q\n' + original.get_contents().get_data() + b'\nQ\n'
            edges, loops = visible_profile_paths(original, reader)
            for target, overlay in (
                (top, b'1 g 490 440 180 5 re f'),
                (top, b'1 1 1 rg 520 440 1 8 re f*'),
                (top, b'1 G 8 w 495 444 m 665 444 l S'),
                (top, b'180 0 0 8 490 439 cm /White Do'),
                (top, b'662.4 442.08 m 498 442.08 l S'),
                (step, b'0 0 0 0 k 406 349 1 2 re f'),
                (step, b'408.36 349.92 m 405.84 349.92 l S'),
            ):
                with self.subTest(overlay=overlay):
                    page = PageObject(pdf=reader)
                    page.update(original)
                    stream = DecodedStreamObject()
                    stream.set_data(data + overlay)
                    page[NameObject('/Contents')] = stream
                    if overlay.endswith(b'Do'):
                        _with_image(page)
                    remaining, rings = visible_profile_paths(page, reader)
                    self.assertIn(target, edges)
                    self.assertNotIn(target, remaining)
                    self.assertIn(step if target == top else top, remaining)
                    self.assertEqual(rings, {ring for ring in loops if target not in ring})

    def test_white_and_unknown_strokes_are_not_evidence_and_color_is_scoped(self):
        for color in ('1 G', '1 1 1 RG', '0 0 0 0 K', '/DeviceGray CS 1 SC',
                      '/DeviceRGB CS 1 1 1 SCN', '/DeviceCMYK CS 0 0 0 0 SC', '/Unknown CS'):
            with self.subTest(color=color):
                page = _sheet(f'q {color} 10 10 30 30 re S Q 1 g 10 50 m 40 50 l S')
                self.assertEqual(visible_profile_paths(page, None), ({((10, 50), (40, 50))}, set()))
        for color in ('0 G', '1 1 0 RG', '0 0 1 0 K', '/DeviceRGB CS 1 1 0 SCN',
                      '/DeviceGray CS', '/DeviceCMYK CS 0 0 0 1 SC'):
            with self.subTest(color=color):
                page = _sheet(f'1 G {color} 10 10 30 30 re S')
                ring = _ring((10, 10), (40, 10), (40, 40), (10, 40))
                self.assertEqual(visible_profile_paths(page, None), (set(ring), {ring}))

    def test_near_white_strokes_follow_eight_bit_rounding(self):
        line = '10 20 m 40 20 l S '
        visible = ({((10, 20), (40, 20))}, set())
        for color in ('0.9999 G', '0.9999 0.9999 0.9999 RG', '0.99804 G',
                      '/DeviceRGB CS 1 0.99804 1 SCN', '0 0 0 0.00196 K'):
            with self.subTest(color=color):
                self.assertEqual(visible_profile_paths(_sheet(f'{color} {line}'), None), (set(), set()))
                overlay = _sheet(f'{line}{color} 6 w 5 22 m 45 22 l S')
                self.assertEqual(visible_profile_paths(overlay, None), (set(), set()))
        for color in ('0.99803 G', '1 0.99803 1 RG', '0 0.00197 0 0 K'):
            with self.subTest(color=color):
                self.assertEqual(visible_profile_paths(_sheet(f'{color} {line}'), None), visible)

    def test_white_stroke_width_clip_transform_and_draw_order(self):
        line = '10 20 m 40 20 l S '
        mask = 'q 1 1 1 RG 2 w 1 0 0 4 0 3 cm 5 5 m 50 5 l S Q '
        visible = ({((10, 20), (40, 20))}, set())
        self.assertEqual(visible_profile_paths(_sheet(mask + line), None), visible)
        self.assertEqual(visible_profile_paths(_sheet(line + mask), None), (set(), set()))
        for overlay in ('q 0 0 8 50 re W n ' + mask + 'Q', '1 G 2 w 5 23 m 50 23 l S',
                        '1 G 1 w 5 18 m 45 58 l S', '1 G 10 w 42 20 m 90 20 l S'):
            with self.subTest(overlay=overlay):
                self.assertEqual(visible_profile_paths(_sheet(line + overlay), None), visible)
        for overlay in ('1 G 1 w 5 15 m 45 55 l S', '1 G 10 w 2 J 42 20 m 90 20 l S',
                        '1 G 0 w 15 20 m 30 20 l S', '1 G 2 w 0 10 m 50 10 50 30 0 30 c S',
                        '1 G 2 w 25 10 m 25 30 l S', '1 G 2 w 30 30 m 15 30 l 15 10 l s'):
            with self.subTest(overlay=overlay):
                self.assertEqual(visible_profile_paths(_sheet(line + overlay), None), (set(), set()))

    def test_white_stroke_respects_graphics_state_width_and_opacity(self):
        page = _sheet('10 10 m 40 10 l S 10 20 m 40 20 l S 1 G '
                      'q /Off gs 10 10 m 40 10 l S Q /Wide gs 10 23 m 40 23 l S')
        page['/Resources'][NameObject('/ExtGState')] = DictionaryObject({
            NameObject('/Off'): DictionaryObject({NameObject('/CA'): FloatObject(0)}),
            NameObject('/Wide'): DictionaryObject({NameObject('/LW'): FloatObject(8)}),
        })
        self.assertEqual(visible_profile_paths(page, None), ({((10, 10), (40, 10))}, set()))

    def test_image_and_inline_image_use_only_the_clipped_transformed_footprint(self):
        line = '10 20 m 40 20 l S '
        visible = ({((10, 20), (40, 20))}, set())
        for image in ('/White Do', 'BI /W 1 /H 1 /CS /G /BPC 8 ID A EI'):
            with self.subTest(image=image):
                mask = f'q 5 0 0 8 20 15 cm {image} Q '
                self.assertEqual(visible_profile_paths(_with_image(_sheet(line + mask)), None), (set(), set()))
                self.assertEqual(visible_profile_paths(_with_image(_sheet(mask + line)), None), visible)
                clip = 'q 0 0 15 50 re W n ' + mask + 'Q'
                self.assertEqual(visible_profile_paths(_with_image(_sheet(line + clip)), None), visible)
                rotated = f'q 15 15 -5 5 0 15 cm {image} Q'
                self.assertEqual(visible_profile_paths(_with_image(_sheet(line + rotated)), None), visible)

    def test_transformed_compound_strokes_round_and_preserve_raw_page_axes(self):
        page = _sheet('q 2 0 0 3 10 15 cm 10 10 20 10 re 5 25 m 10 25 l 5 30 l s Q '
                      '90.1234568 10 m 20 10 l S')
        page.rotate(90)
        page.cropbox = RectangleObject((5, 5, 150, 150))
        rectangle = _ring((30, 45), (70, 45), (70, 75), (30, 75))
        triangle = _ring((20, 90), (30, 90), (20, 105))
        segments, loops = visible_profile_paths(page, None)
        self.assertEqual(loops, {rectangle, triangle})
        self.assertEqual(segments, set(rectangle | triangle) | {((20, 10), (90.123457, 10))})

    def test_independent_strokes_cannot_supply_a_unique_edge_or_ring(self):
        for commands in (
            '90.1234568 10 m 20 10 l S 20 10 m 90.123457 10 l S',
            '10 10 m 20 20 l 20 20 m 10 10 l S',
            '10 10 30 30 re S ' * 3,
        ):
            with self.subTest(commands=commands):
                self.assertEqual(visible_profile_paths(_sheet(commands), None), (set(), set()))

    def test_only_earlier_strokes_lose_edges_to_an_opaque_fill(self):
        line = '10 20 m 200 20 l S '
        mask = 'q 1 g 17.123 15 .001 10 re f Q '
        expected = {((10, 20), (200, 20))}
        self.assertEqual(visible_profile_paths(_sheet(mask + line), None), (expected, set()))
        self.assertEqual(visible_profile_paths(_sheet(line + mask), None), (set(), set()))
        for op in ('B', 'B*', 'b', 'b*'):
            with self.subTest(op=op):
                ring = _ring((5, 10), (210, 10), (210, 30), (5, 30))
                page = _sheet(line + '1 1 1 rg 5 10 205 20 re ' + op)
                self.assertEqual(visible_profile_paths(page, None), (set(ring), {ring}))

    def test_losing_one_edge_invalidates_only_the_affected_ring(self):
        first = _ring((10, 10), (40, 10), (40, 40), (10, 40))
        second = _ring((50, 10), (80, 10), (80, 40), (50, 40))
        expected = (first | second) - {((10, 10), (40, 10))}
        for extra in ('0 0 0 0 k 20 9 1 2 re F', '40 10 m 10 10 l S'):
            with self.subTest(extra=extra):
                page = _sheet('10 10 30 30 re 50 10 30 30 re S ' + extra)
                self.assertEqual(visible_profile_paths(page, None), (expected, {second}))

    def test_polygon_interior_implicit_close_and_fill_rule(self):
        line = '20 20 m 30 30 l S '
        expected = {((20, 20), (30, 30))}
        for mask in ('0 0 m 35 0 l 0 35 l f', '0 0 50 50 re 15 15 20 20 re f*',
                     '0 0 50 50 re 35 15 -20 20 re f'):
            with self.subTest(mask=mask):
                self.assertEqual(visible_profile_paths(_sheet(line + mask), None), (expected, set()))
        for mask in ('0 0 m 50 0 l 0 50 l f', '0 0 50 50 re 15 15 20 20 re f'):
            with self.subTest(mask=mask):
                self.assertEqual(visible_profile_paths(_sheet(line + mask), None), (set(), set()))

    def test_fill_obeys_transform_clip_and_graphics_state(self):
        page = _sheet('10 10 m 10 50 l S 20 10 m 20 50 l S 30 10 m 30 50 l S '
                      'q /Clear gs 0 0 50 60 re f Q q /Partial gs 0 0 50 60 re f Q '
                      'q 8 15 4 5 re W n 0 0 50 60 re f Q '
                      'q /StrokeOff gs 2 0 0 2 28 30 cm 0 0 2 1 re f* Q')
        page['/Resources'][NameObject('/ExtGState')] = DictionaryObject({
            NameObject('/Clear'): DictionaryObject({NameObject('/ca'): FloatObject(0)}),
            NameObject('/Partial'): DictionaryObject({NameObject('/ca'): FloatObject(.5)}),
            NameObject('/StrokeOff'): DictionaryObject({NameObject('/CA'): FloatObject(0)}),
        })
        self.assertEqual(visible_profile_paths(page, None), ({((20, 10), (20, 50))}, set()))

    def test_curve_fill_withholds_edges_inside_control_bounds(self):
        page = _sheet('10 20 m 30 20 l S 10 60 m 30 60 l S 10 10 m 10 40 30 40 30 10 c f')
        self.assertEqual(visible_profile_paths(page, None), ({((10, 60), (30, 60))}, set()))

    def test_fill_scan_and_intersection_budgets_fail_closed(self):
        page = _sheet('10 20 m 30 20 l S 10 10 30 20 re f')
        for limit in (0, 1):
            with self.subTest(limit=limit), patch('cad_connection_profile_ink._MAX_CHECKS', limit):
                self.assertIsNone(visible_profile_paths(page, None))

    def test_filled_only_unpainted_dashed_and_zero_opacity_paths_do_not_contribute(self):
        page = _sheet('1 1 5 5 re f 10 10 5 5 re f* 20 20 5 5 re n '
                      'q [2 1] 0 d 30 30 5 5 re S Q q /Off gs 40 40 5 5 re B Q '
                      'q /FillOff gs 50 50 5 5 re S Q')
        page['/Resources'][NameObject('/ExtGState')] = DictionaryObject({
            NameObject('/Off'): DictionaryObject({NameObject('/CA'): FloatObject(0)}),
            NameObject('/FillOff'): DictionaryObject({NameObject('/ca'): FloatObject(0)}),
        })
        visible = _ring((50, 50), (55, 50), (55, 55), (50, 55))
        self.assertEqual(visible_profile_paths(page, None), (set(visible), {visible}))

    def test_hidden_layer_does_not_leak_into_a_visible_copy_of_its_edges(self):
        writer = PdfWriter()
        page = writer.add_page(_sheet('/OC /L BDC /Span BMC 10 10 30 30 re S EMC EMC '
                                      '10 10 m 40 10 l S 40 10 m 40 40 l S '
                                      '40 40 m 10 40 l S 10 40 m 10 10 l S '
                                      '60 10 m 70 10 l S /OC /L BDC 1 g 55 5 20 10 re f EMC'))
        layer = writer._add_object(DictionaryObject({
            NameObject('/Type'): NameObject('/OCG'), NameObject('/Name'): TextStringObject('Profile')}))
        page['/Resources'][NameObject('/Properties')] = DictionaryObject({NameObject('/L'): layer})
        defaults = DictionaryObject({NameObject('/OFF'): ArrayObject([layer])})
        writer.root_object[NameObject('/OCProperties')] = DictionaryObject({
            NameObject('/OCGs'): ArrayObject([layer]), NameObject('/D'): defaults})
        ring = _ring((10, 10), (40, 10), (40, 40), (10, 40))
        self.assertEqual(visible_profile_paths(page, writer), (set(ring) | {((60, 10), (70, 10))}, set()))
        defaults[NameObject('/OFF')] = ArrayObject()
        self.assertEqual(visible_profile_paths(page, writer), (set(), set()))

    def test_clip_intersection_retains_only_complete_edges_and_restores_on_pop(self):
        page = _sheet('q 0 0 50 50 re W n 10 10 20 60 re S '
                      'q 0 0 5 5 re W* n 20 20 5 5 re S Q 20 20 m 30 30 l S Q '
                      '60 60 m 80 60 l S 80 70 m 95 70 l S')
        page.cropbox = RectangleObject((5, 5, 90, 90))
        expected = {((10, 10), (30, 10)), ((20, 20), (30, 30)), ((60, 60), (80, 60))}
        self.assertEqual(visible_profile_paths(page, None), (expected, set()))

    def test_nested_form_transforms_and_clip_do_not_leak_into_parent(self):
        def add_form(parent, commands, box):
            form = DecodedStreamObject()
            form[NameObject('/Type')] = NameObject('/XObject')
            form[NameObject('/Subtype')] = NameObject('/Form')
            form[NameObject('/BBox')] = RectangleObject(box)
            form[NameObject('/Resources')] = DictionaryObject()
            form.set_data(commands.encode('ascii'))
            parent['/Resources'][NameObject('/XObject')] = DictionaryObject({NameObject('/Part'): form})
            return form

        page = _sheet('q 2 0 0 2 20 10 cm /Part Do Q 5 2 m 15 2 l S')
        outer = add_form(page, '1 0 0 1 3 4 cm /Part Do', (0, 0, 25, 25))
        add_form(outer, '1 2 10 5 re S 1 15 m 35 15 l S', (0, 0, 20, 20))
        expected = _ring((28, 22), (48, 22), (48, 32), (28, 32))
        self.assertEqual(visible_profile_paths(page, None),
                         (set(expected) | {((5, 2), (15, 2))}, {expected}))

    def test_curves_never_create_control_edges_chords_or_polygon_rings(self):
        for curve in ('20 15 30 15 30 10 c', '30 15 30 10 v', '20 15 30 10 y'):
            with self.subTest(curve=curve):
                page = _sheet(f'10 10 m 20 10 l {curve} 30 20 l 10 20 l h S')
                expected = {((10, 10), (20, 10)), ((30, 10), (30, 20)),
                            ((10, 20), (30, 20)), ((10, 10), (10, 20))}
                self.assertEqual(visible_profile_paths(page, None), (expected, set()))

    def test_open_fill_stroke_does_not_synthesize_a_closing_edge(self):
        page = _sheet('10 10 m 30 10 l 30 30 l B*')
        expected = {((10, 10), (30, 10)), ((30, 10), (30, 30))}
        self.assertEqual(visible_profile_paths(page, None), (expected, set()))

    def test_blank_page_and_fail_closed_on_invalid_or_over_budget_streams(self):
        blank = PageObject.create_blank_page(width=100, height=100)
        self.assertEqual(visible_profile_paths(blank, None), (set(), set()))
        for bad in ('Q', 'q', '/Missing gs', '1 2 l S', '0 0 m 5 5 l W'):
            with self.subTest(command=bad):
                self.assertIsNone(visible_profile_paths(_sheet(f'10 20 m 30 40 l S {bad}'), None))
        page = _sheet('10 20 m 30 40 l S 20 30 5 5 re S')
        for limit in ('_MAX_BYTES', '_MAX_OPERATIONS', '_MAX_PATHS'):
            with self.subTest(limit=limit), patch.object(visibility, limit, 1):
                self.assertIsNone(visible_profile_paths(page, None))


if __name__ == '__main__':
    unittest.main()
