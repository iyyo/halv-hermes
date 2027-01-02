"""Render an existing CAD model with the original sheet and font settings."""

from pathlib import Path

from ezdxf import bbox
from ezdxf.addons.drawing.frontend import Frontend
from ezdxf.addons.drawing.mtext_complex import ComplexMTextRenderer
from ezdxf.addons.drawing.properties import Properties
from ezdxf.addons.drawing.unified_text_renderer import UnifiedTextRenderer
from ezdxf.document import Drawing
from ezdxf.entities.mtext import ColumnType, MText
from ezdxf.fonts.fonts import FontFace, TrueTypeFont
from ezdxf.math import Matrix44
from ezdxf.npshapes import NumpyPath2d
from ezdxf.tools.text_layout import LayoutAlignment, insert_location


def _has_outline(font: TrueTypeFont, char: str) -> bool:
    glyphs = font.glyph_cache
    return (glyphs.get_generic_glyph(char) is not glyphs.undefined_generic_glyph
            and bool(glyphs.get_glyph_path(char)))


class _CadTextRenderer(UnifiedTextRenderer):
    def __init__(self, symbol_face: FontFace, chinese_face: FontFace):
        super().__init__()
        self.symbol_face = symbol_face
        self.chinese_face = chinese_face

    def _replacement(self, font: TrueTypeFont, char: str) -> tuple[TrueTypeFont, str] | None:
        if char.isascii() or not char.isprintable() or _has_outline(font, char):
            return None
        if char in '∅⌀Ø':
            char = 'Ø'
            substitute = font if _has_outline(font, char) else self.get_font(self.symbol_face)
        else:
            # An unavailable DWG text style can resolve to Arial even for Chinese MTEXT.
            substitute = self.get_font(self.chinese_face)
        if isinstance(substitute, TrueTypeFont) and _has_outline(substitute, char):
            return substitute, char
        return None

    def get_text_glyph_paths(self, text: str, font_face: FontFace,
                             cap_height: float = 1.0) -> list[NumpyPath2d]:
        font = self.get_font(font_face)
        if not isinstance(font, TrueTypeFont):
            return font.text_glyph_paths(text, cap_height)
        replacements = {char: replacement for char in set(text)
                        if (replacement := self._replacement(font, char))}
        if not replacements:
            return font.text_glyph_paths(text, cap_height)

        # Use the original advances, including spaces and empty .notdef glyphs.
        scale = font.glyph_cache.get_scaling_factor(cap_height)
        paths = []
        offset = 0.0
        for char in text:
            advance = font.glyph_cache.get_glyph_width(char) * scale
            outline_font, glyph = replacements.get(char, (font, char))
            width = outline_font.text_width_ex(glyph, cap_height) if char in replacements else advance
            factor = advance / width if advance > 0 and width > 0 else 1.0
            outlines = outline_font.text_glyph_paths(glyph, cap_height, factor)
            for path in outlines:
                path.transform_inplace(Matrix44.translate(offset, 0, 0))
                paths.append(path)
            offset += advance
        return paths


class _CadFrontend(Frontend):
    def draw_complex_mtext(self, mtext: MText, properties: Properties) -> None:
        # DWG readback can carry measured extents even when columns and wrapping
        # are off. ezdxf then wraps at an estimate made with a different font.
        columns = mtext.columns
        if (columns is None or columns.column_type != ColumnType.NONE or columns.count != 1
                or columns.width or mtext.dxf.width or mtext.dxf.bg_fill
                or columns.total_width <= 0 or columns.total_height <= 0):
            return super().draw_complex_mtext(mtext, properties)

        renderer = ComplexMTextRenderer(self.ctx, self.pipeline, properties)
        layout = renderer.layout_engine(mtext)
        align = LayoutAlignment(mtext.dxf.attachment_point)
        matrix = mtext.ucs().matrix
        if (layout.total_height <= max(mtext.dxf.char_height, columns.total_height)
                or not mtext.text.isprintable() or mtext.plain_text(fast=False) != mtext.text):
            layout.place(align=align)
            layout.render(matrix)
            return

        # Fit the single line to its measured span in local coordinates,
        # preserving the anchor, rotation and cap height.
        line = renderer.word(mtext.text, renderer.make_mtext_context(mtext))
        line.place(*insert_location(align, line.total_width, line.total_height))
        if line.total_width > columns.total_width:
            matrix = Matrix44.scale(columns.total_width / line.total_width, 1, 1) @ matrix
        line.render(matrix)


def render_pdf(drawing: Drawing, output: Path, fonts: tuple[Path, Path],
               sheet: tuple[float, float, float, float] | None) -> None:
    import matplotlib
    matplotlib.use('Agg')
    from ezdxf.addons.drawing.matplotlib import MatplotlibBackend
    from ezdxf.npshapes import to_matplotlib_path
    from matplotlib.patches import PathPatch
    from ezdxf.addons.drawing.properties import LayoutProperties, RenderContext
    from ezdxf.fonts import fonts as ezdxf_fonts
    from ezdxf.fonts.font_manager import get_ttf_font_face
    import matplotlib.pyplot as plt

    for font in fonts:
        ezdxf_fonts.font_manager._font_cache.add_entry(font, get_ttf_font_face(font))
    figure = plt.figure(figsize=(11.69, 8.27), dpi=300)
    axes = figure.add_axes((0, 0, 1, 1))
    class CadPdfBackend(MatplotlibBackend):
        def draw_filled_paths(self, paths, properties):
            entity = self.current_entity
            if entity is None or entity.dxftype() not in ('TEXT', 'MTEXT', 'ATTRIB', 'ATTDEF'):
                return super().draw_filled_paths(paths, properties)
            # Font outlines already encode winding. Reclassifying the intersecting
            # contours of Ø as polygons fills half of the diameter symbol.
            self.ax.add_patch(PathPatch(to_matplotlib_path(paths), color=properties.color,
                                        linewidth=0, fill=True, zorder=self._get_z()))

    backend = CadPdfBackend(axes, adjust_figure=False)
    context = RenderContext(drawing)
    frontend = _CadFrontend(context, backend)
    frontend.pipeline.text_engine = _CadTextRenderer(
        symbol_face=ezdxf_fonts.get_font_face(fonts[1].name),
        chinese_face=ezdxf_fonts.get_font_face(fonts[0].name),
    )
    layout_properties = LayoutProperties.from_layout(drawing.modelspace())
    layout_properties.set_colors('#FFFFFF', '#000000')
    frontend.draw_layout(drawing.modelspace(), finalize=True, layout_properties=layout_properties)
    if sheet:
        min_x, min_y, max_x, max_y = sheet
        figure.set_size_inches((max_x - min_x) / 25.4, (max_y - min_y) / 25.4)
        axes.set_xlim(min_x, max_x)
        axes.set_ylim(min_y, max_y)
    else:
        bounds = bbox.extents(drawing.modelspace())
        min_x, min_y = bounds.extmin.x, bounds.extmin.y
        max_x, max_y = bounds.extmax.x, bounds.extmax.y
        width = max_x - min_x
        height = max_y - min_y
        margin = max(width, height) * 0.035
        sheet_ratio = 297 / 210
        content_width = width + 2 * margin
        content_height = height + 2 * margin
        if content_width / content_height > sheet_ratio:
            content_height = content_width / sheet_ratio
        else:
            content_width = content_height * sheet_ratio
        center_x = (min_x + max_x) / 2
        center_y = (min_y + max_y) / 2
        axes.set_xlim(center_x - content_width / 2, center_x + content_width / 2)
        axes.set_ylim(center_y - content_height / 2, center_y + content_height / 2)
    axes.set_aspect('equal', adjustable='box')
    try:
        figure.savefig(output, dpi=300, facecolor='#FFFFFF')
    finally:
        plt.close(figure)
