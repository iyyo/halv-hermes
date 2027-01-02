"""DWG readback extents must not turn unwrapped table labels into paragraphs."""

from io import BytesIO
from pathlib import Path
import unittest
from unittest.mock import patch

import ezdxf
from ezdxf.addons.drawing.pipeline import RenderPipeline2d
from ezdxf.entities import MText
from matplotlib import get_data_path

from cad_pdf import render_pdf


FONT_DIR = Path(get_data_path()) / 'fonts' / 'ttf'
FONTS = (FONT_DIR / 'cmr10.ttf', FONT_DIR / 'DejaVuSerif.ttf')


def readback_label(text, span, *, width=0, column_type=0, column_width=0):
    # R2018 stores group 42/43 measurements even with column type NONE.
    return MText.from_text(
        '0\nMTEXT\n100\nAcDbEntity\n100\nAcDbMText\n'
        '10\n20\n20\n15\n40\n2\n71\n4\n7\nTable\n'
        f'41\n{width}\n1\n{text}\n101\nEmbedded Object\n'
        f'42\n{span}\n43\n2.4\n71\n{column_type}\n72\n1\n44\n{column_width}\n'
    )


class ReadbackMTextTests(unittest.TestCase):
    def setUp(self):
        self.doc = ezdxf.new('R2018')
        # Reproduce different metrics for the extended font family and file
        # using portable Matplotlib fonts instead of system-specific SimSun.
        self.style = self.doc.styles.add('Table', font=FONTS[1].name)
        self.style.set_extended_font_data('cmr10')

    def render(self, label):
        self.doc.modelspace().add_entity(label)
        before = label.text, label.dxfattribs(), vars(label.columns)
        with patch.object(RenderPipeline2d, 'draw_text', autospec=True,
                          side_effect=RenderPipeline2d.draw_text) as calls:
            render_pdf(self.doc, BytesIO(), FONTS, (0, 0, 55, 30))
        self.assertEqual((label.text, label.dxfattribs(), vars(label.columns)), before)
        self.doc.modelspace().unlink_entity(label)
        return [call.args for call in calls.call_args_list]

    def test_pressure_and_grade_fit_between_original_row_rules(self):
        for text, span in [('4.0 MPa', 10), ('A193 B7/A194 2H', 22)]:
            with self.subTest(text=text):
                label = readback_label(text, span)
                (pipeline, rendered, transform, props, height), = self.render(label)
                self.assertEqual((rendered, height), (text, 2))
                self.assertEqual((transform[3, 0], transform[3, 1]), (20, 14))
                advance = pipeline.text_engine.get_text_line_width(text, props.font, height)
                self.assertAlmostEqual(transform[0, 0] * advance, span)
                paths = pipeline.text_engine.get_text_glyph_paths(text, props.font, height)
                self.assertTrue(paths)
                for path in paths:
                    path.transform_inplace(transform)
                    low, high = path.extents()
                    self.assertGreater(low.y, 13)
                    self.assertLess(high.y, 17)

    def test_rotated_center_uses_local_advance_and_original_height(self):
        label = readback_label('4.0 MPa', 10)
        label.dxf.attachment_point = 5
        label.dxf.rotation = 90
        (_, _, transform, _, height), = self.render(label)
        self.assertAlmostEqual(transform[3, 0], 20 + height / 2)
        self.assertAlmostEqual(transform[3, 1], 15 - 10 / 2)
        self.assertAlmostEqual(transform[1, 0], -1)

    def test_explicit_wrapping_and_formatting_keep_their_layout(self):
        for label in [
            readback_label('4.0 MPa', 10, width=7),
            readback_label('4.0 MPa', 10, column_type=1, column_width=7),
            readback_label(r'4.0\P6.0 MPa', 10),
            readback_label(r'4.0 {\C1;MPa}', 10),
        ]:
            with self.subTest(label=label.text, width=label.dxf.width):
                calls = self.render(label)
                self.assertGreater(len({call[2][3, 1] for call in calls}), 1)
                self.assertEqual(calls[-1][1], 'MPa')

    def test_already_fitting_text_keeps_its_original_advance(self):
        self.style.discard_extended_font_data()
        calls = self.render(readback_label('4.0 MPa', 10))
        self.assertEqual([call[1] for call in calls], ['4.0', 'MPa'])
        self.assertEqual({call[2][3, 1] for call in calls}, {14})
        self.assertEqual({call[2][0, 0] for call in calls}, {1})


if __name__ == '__main__':
    unittest.main()
