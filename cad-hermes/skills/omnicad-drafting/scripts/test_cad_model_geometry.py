"""Regression checks for imported model-space line promotion."""

import tempfile
import unittest
from pathlib import Path

import ezdxf

from cad_model_geometry import promote_model_primitives


class ModelGeometryTests(unittest.TestCase):
    def test_preserves_world_coordinates_and_styling(self):
        doc = ezdxf.new("R2018", units=4)
        model = doc.modelspace()
        original = model.add_lwpolyline([(1, 2), (3, 4)], dxfattribs={
            "layer": "OUTLINE", "color": 3, "linetype": "DASHED",
            "lineweight": 25, "elevation": 12, "extrusion": (0, 1, 0), "thickness": 2,
        })
        expected = list(original.vertices_in_wcs())
        self.assertEqual(promote_model_primitives(model), {"LINE": 1})
        line = model.query("LINE")[0]
        self.assertEqual([line.dxf.start, line.dxf.end], expected)
        self.assertEqual(line.dxf.layer, "OUTLINE")
        self.assertEqual(line.dxf.color, 3)
        self.assertEqual(line.dxf.linetype, "DASHED")
        self.assertEqual(line.dxf.lineweight, 25)
        self.assertEqual(line.dxf.thickness, 2)
        self.assertEqual(tuple(line.dxf.extrusion), (0, 1, 0))

    def test_preserves_curved_closed_and_weighted_paths(self):
        model = ezdxf.new().modelspace()
        paths = [
            model.add_lwpolyline([(0, 0, 1), (1, 1, 0)], format="xyb"),
            model.add_lwpolyline([(0, 0), (1, 1)], close=True),
            model.add_lwpolyline([(0, 0), (1, 1)], dxfattribs={"const_width": 2}),
            model.add_lwpolyline([(0, 0, 1, 2), (1, 1, 0, 0)], format="xyse"),
            model.add_lwpolyline([(0, 0), (1, 1), (2, 0)]),
        ]
        self.assertEqual(promote_model_primitives(model), {"LWPOLYLINE": 5})
        self.assertEqual(list(model), paths)

    def test_is_idempotent_and_survives_dxf_roundtrip(self):
        doc = ezdxf.new("R2018", units=4)
        model = doc.modelspace()
        model.add_lwpolyline([(0, 0), (280, 0)])
        counts = promote_model_primitives(model)
        self.assertEqual(promote_model_primitives(model), counts)
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "drawing.dxf"
            doc.saveas(path)
            restored = ezdxf.readfile(path)
        self.assertFalse(restored.audit().errors)
        line = restored.modelspace().query("LINE")[0]
        self.assertAlmostEqual(line.dxf.start.distance(line.dxf.end), 280)


if __name__ == "__main__":
    unittest.main()
