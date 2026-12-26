"""Check that DWG readback verification rejects flattened or changed models."""

import tempfile
import unittest
from unittest.mock import patch
from pathlib import Path

import ezdxf

from verify_vector_sheet import verify_and_render, verify_anchors


class VectorVerificationTests(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)
        self.root = Path(self.folder.name)
        self.doc = ezdxf.new("R2018", units=4)
        self.doc.styles.new("SONG", dxfattribs={"font": "simhei.ttf"})
        sheet = self.doc.layouts.new("SOURCE_SHEET")
        sheet.page_setup(size=(100, 100), margins=(0, 0, 0, 0), units="mm")
        sheet.add_line((0, 0), (80, 0))
        self.doc.layouts.set_active_layout(sheet.name)
        self.doc.header["$TILEMODE"] = 1
        self.doc.modelspace().add_line((0, 0), (80, 0))
        self.doc.saveas(self.root / "source.dxf")

    def verify(self):
        self.doc.saveas(self.root / "readback.dxf")
        verify_and_render(self.root / "readback.dxf", self.root / "preview.pdf",
                          self.root / "source.dxf")

    def test_accepts_editable_model_with_original_paper_layout(self):
        self.verify()
        self.assertGreater((self.root / "preview.pdf").stat().st_size, 0)

    def test_rejects_paper_space_default(self):
        self.doc.header["$TILEMODE"] = 0
        with self.assertRaisesRegex(ValueError, "model-space"):
            self.verify()

    def test_dimensions_require_edges_with_a_common_projection(self):
        model = self.doc.modelspace()
        model.add_line((0, 0), (0, 15))
        model.add_line((80, 20), (80, 30))
        with patch('verify_vector_sheet.CHECKS', {'0': [(0, 0, 80)]}):
            with self.assertRaisesRegex(ValueError, 'paired edges'):
                verify_anchors(model)
            model.add_line((80, 10), (80, 20))
            self.assertEqual(verify_anchors(model), [80])

    def test_rejects_image_hidden_in_an_inserted_block(self):
        block = self.doc.blocks.new("SOURCE_IMAGE")
        definition = self.doc.add_image_def("missing-source.png", (100, 100))
        block.add_image(definition, (0, 0), (100, 100))
        self.doc.modelspace().add_blockref(block.name, (0, 0))
        with self.assertRaisesRegex(ValueError, "image or underlay"):
            self.verify()

    def test_rejects_changed_model_geometry(self):
        self.doc.modelspace().query("LINE")[0].dxf.end = (81, 0)
        with self.assertRaisesRegex(ValueError, "model-space entities"):
            self.verify()

    def test_rejects_empty_model(self):
        model = self.doc.modelspace()
        model.delete_entity(model.query("LINE")[0])
        with self.assertRaisesRegex(ValueError, "no editable"):
            self.verify()


if __name__ == "__main__":
    unittest.main()
