"""Exercise one independently editable LINE through DWG save and readback."""

from collections import Counter
import json
from pathlib import Path
import subprocess
import sys

import ezdxf

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "skills/omnicad-drafting/scripts"))
from verify_vector_sheet import geometry

source, converter, folder = map(Path, sys.argv[1:])
folder.mkdir(parents=True, exist_ok=True)
doc = ezdxf.readfile(source)
model = doc.modelspace()
line = model.query("LINE")[0]
original = geometry(model)
start, end = line.dxf.start, line.dxf.end
others = geometry(entity for entity in model if entity is not line)
line.translate(5, 0, 0)
assert line.dxf.start.isclose(start + (5, 0, 0))
assert line.dxf.end.isclose(end + (5, 0, 0))
assert geometry(entity for entity in model if entity is not line) == others
moved = geometry(model)
assert moved != original
doc.saveas(folder / "moved.dxf")
subprocess.run([str(converter), "-y", "-o", str(folder / "moved.dwg"),
                str(folder / "moved.dxf")], check=True, capture_output=True)
subprocess.run([str(converter.with_name("dwg2dxf.exe")), "-y", "-o",
                str(folder / "moved-readback.dxf"), str(folder / "moved.dwg")],
               check=True, capture_output=True)
readback = ezdxf.readfile(folder / "moved-readback.dxf")
assert geometry(readback.modelspace()) == moved
assert not readback.audit().errors
line.translate(-5, 0, 0)
assert geometry(model) == original
doc.saveas(folder / "restored.dxf")
subprocess.run([str(converter), "-y", "-o", str(folder / "restored.dwg"),
                str(folder / "restored.dxf")], check=True, capture_output=True)
subprocess.run([str(converter.with_name("dwg2dxf.exe")), "-y", "-o",
                str(folder / "restored-readback.dxf"), str(folder / "restored.dwg")],
               check=True, capture_output=True)
restored = ezdxf.readfile(folder / "restored-readback.dxf")
assert geometry(restored.modelspace()) == original
assert not restored.audit().errors
print(json.dumps({"object_type": "LINE", "handle": line.dxf.handle,
                  "before_start": tuple(start), "before_end": tuple(end),
                  "translation_mm": [5, 0, 0], "other_objects_unchanged": True,
                  "moved_dwg_readback": "PASS", "restored_dwg_readback": "PASS",
                  "entities": dict(Counter(e.dxftype() for e in model)),
                  "autocad_ui_edit": "BLOCKED_BY_LICENSE_DIALOG"}, indent=2))
