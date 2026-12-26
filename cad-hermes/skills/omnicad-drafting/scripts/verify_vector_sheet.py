"""Verify the converted drawing and render the read-back paper layout."""

from collections import Counter
import json
from math import dist, isclose
from pathlib import Path
import sys

import ezdxf
from ezdxf.addons.drawing import Frontend, RenderContext
from ezdxf.addons.drawing.config import BackgroundPolicy, ColorPolicy, Configuration
from ezdxf.addons.drawing.matplotlib import MatplotlibBackend
from matplotlib.figure import Figure


CHECKS = {
    "MAIN_SECTION": [(0, -180, 100), (0, 76, 100), (0, 98, 100), (1, 130, 330),
                     (1, 150, 310), (1, 164, 296), (1, 190, 270), (1, 141, 159), (1, 301, 319)],
    "BRANCH_VIEW": [(0, -400, -200), (0, -380, -220), (0, -366, -234), (1, 615, 755)],
}
EXPECTED_LAYOUT = Counter({"LWPOLYLINE": 2315, "TEXT": 744, "HATCH": 269, "VIEWPORT": 1})


def rounded(values):
    return tuple(round(float(value), 6) for value in values)


def geometry(space):
    """Compare all geometries and text placements, independent of DXF handles and order."""
    values = Counter()
    for entity in space:
        kind = entity.dxftype()
        layer = entity.dxf.layer
        if kind == "LWPOLYLINE":
            detail = entity.closed, tuple(rounded(point) for point in entity.get_points("xyseb"))
        elif kind == "HATCH":
            detail = tuple((path.is_closed, tuple(rounded(point) for point in path.vertices))
                           for path in entity.paths)
        elif kind == "TEXT":
            detail = (entity.dxf.text, rounded(entity.dxf.insert),
                      rounded((entity.dxf.height, entity.dxf.rotation, entity.dxf.width)), entity.dxf.style.upper())
        elif kind == "CIRCLE":
            detail = rounded(entity.dxf.center), round(entity.dxf.radius, 6)
        elif kind == "LINE":
            detail = rounded(entity.dxf.start), rounded(entity.dxf.end)
        elif kind == "ARC":
            detail = rounded(entity.dxf.center), rounded((entity.dxf.radius, entity.dxf.start_angle, entity.dxf.end_angle))
        elif kind == "ELLIPSE":
            detail = (rounded(entity.dxf.center), rounded(entity.dxf.major_axis),
                      rounded((entity.dxf.ratio, entity.dxf.start_param, entity.dxf.end_param)))
        else:
            continue
        values[(kind, layer.upper(), detail)] += 1
    return values


def verify_and_render(source: Path, target: Path, preconversion: Path) -> dict:
    doc = ezdxf.readfile(source)
    if doc.units != 4 or doc.audit().errors:
        raise ValueError("DWG readback failed the model audit.")
    original = ezdxf.readfile(preconversion)
    original_sheet = original.layouts.active_layout()
    sheet = doc.layouts.get(original_sheet.name)
    calibrated = sheet.name == "SOURCE_A4"
    if doc.header.get("$TILEMODE") != 1:
        raise ValueError("DWG must open on editable model-space geometry.")
    if any(entity.dxftype() in {"IMAGE", "PDFUNDERLAY", "DWFUNDERLAY", "DGNUNDERLAY"}
           for block in doc.blocks for entity in block):
        raise ValueError("Drawing contains an image or underlay.")
    if doc.styles.get("SONG").dxf.font.lower() != "simhei.ttf":
        raise ValueError("DWG conversion changed the Chinese text font.")
    expected = EXPECTED_LAYOUT if calibrated else Counter(entity.dxftype() for entity in original_sheet)
    if Counter(entity.dxftype() for entity in sheet) != expected or not geometry(sheet):
        raise ValueError("DWG readback is missing paper-space entities.")
    if geometry(sheet) != geometry(original_sheet):
        raise ValueError("DWG conversion changed the original-sheet vectors or text placement.")
    if not geometry(doc.modelspace()):
        raise ValueError("Drawing has no editable model-space geometry.")
    if geometry(doc.modelspace()) != geometry(original.modelspace()):
        raise ValueError("DWG conversion changed calibrated model-space entities.")
    if original.modelspace().query('CIRCLE[layer=="MAIN_SECTION"]'):
        verify_ball(doc.modelspace())
    model = doc.modelspace()
    dimensions = []
    if calibrated:
        if not model.query('*[layer=="SHEET_DETAILS"]') or len(model) != len(sheet) - 1:
            raise ValueError("The calibrated model must include the full sheet and both views.")
        if Counter(e.dxf.text for e in model.query("TEXT")) != Counter(e.dxf.text for e in sheet.query("TEXT")):
            raise ValueError("Model-space sheet text is incomplete.")
        dimensions = verify_anchors(model)
    width = original_sheet.dxf.paper_width
    height = original_sheet.dxf.paper_height
    fig = Figure()
    ax = fig.add_axes((0, 0, 1, 1))
    config = Configuration(background_policy=BackgroundPolicy.WHITE, color_policy=ColorPolicy.BLACK)
    Frontend(RenderContext(doc), MatplotlibBackend(ax), config).draw_layout(sheet)
    fig.set_size_inches(width / 25.4, height / 25.4)
    ax.set_position((0, 0, 1, 1))
    ax.set(xlim=(0, width), ylim=(0, height), aspect="equal")
    fig.savefig(target)
    return {"modelEntities": len(model), "dimensionsMm": dimensions}


def verify_anchors(model) -> list[float]:
    """Require overlapping witness edges, not two unrelated vertices anywhere in the view."""
    measured = []
    for layer, checks in CHECKS.items():
        segments = []
        for entity in model.query(f'*[layer=="{layer}"]'):
            if entity.dxftype() == "LWPOLYLINE":
                points = list(entity.get_points("xy"))
                segments.extend(zip(points, points[1:]))
            elif entity.dxftype() == "LINE":
                segments.append((entity.dxf.start, entity.dxf.end))
        for axis, start, end in checks:
            first = witness_edges(segments, axis, start)
            second = witness_edges(segments, axis, end)
            distances = [abs(b - a) for a, low, high in first for b, bottom, top in second
                         if min(high, top) - max(low, bottom) > 1e-6]
            if not distances:
                raise ValueError(f"{layer} is missing paired edges for {start} to {end}.")
            measured.append(round(distances[0], 4))
    return measured


def witness_edges(segments, axis: int, value: float) -> list[tuple[float, float, float]]:
    edges = []
    for a, b in segments:
        if abs(a[axis] - value) <= 1e-6 and abs(b[axis] - value) <= 1e-6:
            low, high = sorted((a[1 - axis], b[1 - axis]))
            edges.append((float(a[axis]), low, high))
    return edges


def verify_ball(model):
    bores = model.query('CIRCLE[layer=="MAIN_SECTION"]')
    if len(bores) != 1 or not isclose(bores[0].dxf.radius, 40, rel_tol=0, abs_tol=1e-6):
        raise ValueError("Ball bore diameter differs from 80 mm.")
    center = tuple(bores[0].dxf.center)[:2]
    envelope_sizes = []
    for entity in model.query('LWPOLYLINE[layer=="MAIN_SECTION"]'):
        points = list(entity.get_points("xy"))
        if len(points) in (11, 50) and all(isclose(dist(point, center), 63, rel_tol=0, abs_tol=1e-6) for point in points):
            envelope_sizes.append(len(points))
    if sorted(envelope_sizes) != [11, 50]:
        raise ValueError("Ball envelope differs from 126 mm.")


if __name__ == "__main__":
    print(json.dumps(verify_and_render(Path(sys.argv[1]), Path(sys.argv[2]), Path(sys.argv[3]))))
