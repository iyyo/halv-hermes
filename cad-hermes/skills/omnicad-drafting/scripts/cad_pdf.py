"""Render an existing CAD model with the original sheet and font settings."""

from pathlib import Path

from ezdxf import bbox
from ezdxf.document import Drawing


def render_pdf(drawing: Drawing, output: Path, fonts: tuple[Path, Path],
               sheet: tuple[float, float, float, float] | None) -> None:
    import matplotlib
    matplotlib.use('Agg')
    from ezdxf.addons.drawing.matplotlib import MatplotlibBackend
    from ezdxf.npshapes import to_matplotlib_path
    from matplotlib.patches import PathPatch
    from ezdxf.addons.drawing.frontend import Frontend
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
    frontend = Frontend(context, backend)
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
