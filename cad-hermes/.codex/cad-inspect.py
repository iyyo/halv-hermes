"""Collect model-space geometry evidence and render an editable-DWG readback."""

import json
import sys
from collections import Counter
from pathlib import Path

import ezdxf
from ezdxf.addons.drawing import Frontend, RenderContext
from ezdxf.addons.drawing.config import BackgroundPolicy, ColorPolicy, Configuration
from ezdxf.addons.drawing.matplotlib import MatplotlibBackend
from matplotlib.figure import Figure

doc = ezdxf.readfile(sys.argv[1])
model = doc.modelspace()
report = {
    "units": doc.units,
    "tilemode": doc.header.get("$TILEMODE"),
    "model": dict(Counter(e.dxftype() for e in model)),
    "layers": dict(Counter(e.dxf.layer for e in model)),
    "layouts": {layout.name: len(layout) for layout in doc.layouts},
    "audit_errors": len(doc.audit().errors),
    "text": [e.dxf.text for e in model.query("TEXT")],
}
print(json.dumps(report, ensure_ascii=False))
figure = Figure(figsize=(12, 12))
axes = figure.add_axes((0, 0, 1, 1))
config = Configuration(background_policy=BackgroundPolicy.WHITE, color_policy=ColorPolicy.BLACK)
Frontend(RenderContext(doc), MatplotlibBackend(axes), config).draw_layout(model)
figure.savefig(Path(sys.argv[2]), dpi=140)
