"""Missing CAD glyphs must fit the original character advances."""

from pathlib import Path
import unittest

from ezdxf.addons.drawing.unified_text_renderer import UnifiedTextRenderer
from ezdxf.fonts import fonts
from ezdxf.fonts.font_manager import get_ttf_font_face
from matplotlib import get_data_path
from numpy.testing import assert_allclose

from cad_pdf import _CadTextRenderer


def font_face(name):
    path = Path(get_data_path()) / 'fonts' / 'ttf' / name
    face = get_ttf_font_face(path)
    fonts.font_manager._font_cache.add_entry(path, face)
    return face


class DiameterRenderingTests(unittest.TestCase):
    def setUp(self):
        self.serif = font_face('DejaVuSerif.ttf')
        self.sans = font_face('DejaVuSans.ttf')
        self.original = UnifiedTextRenderer()
        self.renderer = _CadTextRenderer(symbol_face=self.serif, chinese_face=self.sans)

    def test_mixed_note_uses_each_fallback_without_moving_following_text(self):
        face = font_face('cmr10.ttf')
        source = self.original.get_font(face)
        text = '≤8  ℃∅'
        paths = self.renderer.get_text_glyph_paths(text, face, 3)
        for path, char, substitute, glyph in zip(
            paths, '≤8℃∅', [self.sans, face, self.sans, self.serif], '≤8℃Ø', strict=True,
        ):
            font = self.original.get_font(substitute)
            offset = source.text_width_ex(text[:text.index(char)], 3)
            slot = source.text_width_ex(char, 3)
            expected, = font.text_glyph_paths(glyph, 3, slot / font.text_width_ex(glyph, 3))
            assert_allclose(path.np_vertices(), expected.np_vertices() + (offset, 0))
        self.assertEqual(self.renderer.get_text_line_width(text, face, 3), source.text_width_ex(text, 3))

    def test_missing_symbols_keep_slots_spaces_and_unrelated_missing_glyphs(self):
        text = 'Z-∅d  8-⌀18 阀'
        font = self.original.get_font(self.serif)
        before = font.text_glyph_paths(text, 3)
        after = self.renderer.get_text_glyph_paths(text, self.serif, 3)
        self.assertEqual(len(after), len(before))
        for index, char in enumerate(text.replace(' ', '')):
            if char in '∅⌀':
                slot = font.text_width_ex(char, 3)
                offset = font.text_width_ex(text[:text.index(char)], 3)
                symbol, = font.text_glyph_paths('Ø', 3, slot / font.text_width_ex('Ø', 3))
                assert_allclose(after[index].np_vertices(), symbol.np_vertices() + (offset, 0))
            else:
                assert_allclose(after[index].np_vertices(), before[index].np_vertices())
        self.assertEqual(self.renderer.get_text_line_width(text, self.serif, 3), font.text_width_ex(text, 3))

    def test_supported_diameter_outlines_are_used_verbatim(self):
        text = '8-∅18 ⌀20 Ø32'
        expected = self.original.get_text_glyph_paths(text, self.sans, 2)
        actual = self.renderer.get_text_glyph_paths(text, self.sans, 2)
        for original, rendered in zip(expected, actual, strict=True):
            assert_allclose(rendered.np_vertices(), original.np_vertices())

    def test_symbol_font_supplies_only_the_missing_outline(self):
        face = font_face('cmr10.ttf')
        source = self.original.get_font(face)
        symbol = self.original.get_font(self.serif)
        slot = source.text_width_ex('Ø', 2)
        expected, = symbol.text_glyph_paths('Ø', 2, slot / symbol.text_width_ex('Ø', 2))
        diameter, digit = self.renderer.get_text_glyph_paths('Ø8', face, 2)
        assert_allclose(diameter.np_vertices(), expected.np_vertices())
        original_digit, = source.text_glyph_paths('8', 2)
        assert_allclose(digit.np_vertices(), original_digit.np_vertices() + (slot, 0))


if __name__ == '__main__':
    unittest.main()
