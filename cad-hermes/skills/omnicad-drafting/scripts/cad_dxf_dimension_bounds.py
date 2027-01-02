"""Measure a single printed DXF label with the preview's text layout and fonts."""

from math import isfinite

from ezdxf.addons.drawing.frontend import Frontend
from ezdxf.addons.drawing.properties import RenderContext
from ezdxf.addons.drawing.recorder import FilledPathsRecord, PathRecord, Recorder
from ezdxf.document import Drawing
from ezdxf.entities import Dimension, MText, Text
from ezdxf.fonts import fonts
from ezdxf.fonts.font_manager import FontNotFoundError, UnsupportedFont
from ezdxf.math import BoundingBox2d, Matrix44
from ezdxf.math.transformtools import TransformError
from ezdxf.path import bbox as path_bounds

from cad_pdf import _CadTextRenderer
from deliver_drawing import cad_symbol_font_path, chinese_font_path


def dimension_text(dimension: Dimension) -> Text | MText | None:
    return next((item for item in dimension.virtual_entities() if item.dxftype() in ('TEXT', 'MTEXT')), None)


def _outlines(recorder: Recorder):
    # Ignore MTEXT background masks. Stroke fonts emit individual paths.
    for record in recorder.records:
        if isinstance(record, FilledPathsRecord):
            for path in record.paths:
                if len(path):
                    yield path.to_path()
        elif isinstance(record, PathRecord) and len(record.path):
            yield record.path.to_path()


class DimensionInk:
    def __init__(self, doc: Drawing):
        self.recorder = Recorder()
        self.frontend = Frontend(RenderContext(doc), self.recorder)
        try:
            symbol = cad_symbol_font_path()
            chinese = chinese_font_path()
        except FileNotFoundError:
            # Standalone DXF inspection can still use ezdxf's default text engine.
            return
        self.frontend.pipeline.text_engine = _CadTextRenderer(
            symbol_face=fonts.get_font_face(symbol.name),
            chinese_face=fonts.get_font_face(chinese.name),
        )

    def measure(self, entity: Text | MText | Dimension, transform: Matrix44 | None) -> BoundingBox2d | None:
        """Return model-space glyph extrema, excluding nearby dimension lines and arrows."""
        self.recorder.records.clear()
        try:
            if transform is not None:
                # INSERT transforms the whole dimension before resolving its text's extrusion.
                entity = entity.copy().transform(transform)
            label = dimension_text(entity) if isinstance(entity, Dimension) else entity
            if label is None:
                return None
            self.frontend.draw_entities([label])
            box = path_bounds(_outlines(self.recorder))
        except (ArithmeticError, ValueError, OSError, FontNotFoundError, UnsupportedFont, TransformError):
            return None
        if box.has_data and box.size.x > 0 and box.size.y > 0 and all(map(isfinite, (*box.extmin, *box.extmax))):
            return BoundingBox2d((box.extmin, box.extmax))
        return None
