"""Verify the converted drawing and render the read-back paper layout."""

from collections import Counter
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
    "BRANCH_VIEW": [(0, 420, 620), (0, 440, 600), (0, 454, 586), (1, 440, 580)],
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
        else:
            continue
        values[(kind, layer.upper(), detail)] += 1
    return values


def verify_and_render(source: Path, target: Path, preconversion: Path) -> None:
    doc = ezdxf.readfile(source)
    if doc.units != 4 or doc.audit().errors:
        raise ValueError("DWG readback failed the model audit.")
    original = ezdxf.readfile(preconversion)
    original_sheet = original.layouts.active_layout()
    sheet = doc.layouts.get(original_sheet.name)
    calibrated = sheet.name == "SOURCE_A4"
    if doc.header.get("$TILEMODE") != 0 or doc.layouts.active_layout().name != sheet.name:
        raise ValueError("DWG no longer opens on the complete sheet.")
    if doc.styles.get("SONG").dxf.font.lower() != "simhei.ttf":
        raise ValueError("DWG conversion changed the Chinese text font.")
    expected = EXPECTED_LAYOUT if calibrated else Counter(entity.dxftype() for entity in original_sheet)
    if Counter(entity.dxftype() for entity in sheet) != expected or not geometry(sheet):
        raise ValueError("DWG readback is missing paper-space entities.")
    if geometry(sheet) != geometry(original_sheet):
        raise ValueError("DWG conversion changed the original-sheet vectors or text placement.")
    if geometry(doc.modelspace()) != geometry(original.modelspace()):
        raise ValueError("DWG conversion changed calibrated model-space entities.")
    if original.modelspace().query('CIRCLE[layer=="MAIN_SECTION"]'):
        verify_ball(doc.modelspace())
    if calibrated:
        verify_anchors(doc.modelspace())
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


def verify_anchors(model):
    for layer, checks in CHECKS.items():
        vertices = [point for entity in model.query(f'LWPOLYLINE[layer=="{layer}"]')
                    for point in entity.get_points("xy")]
        for axis, start, end in checks:
            for expected in (start, end):
                if not any(isclose(point[axis], expected, rel_tol=0, abs_tol=1e-6) for point in vertices):
                    raise ValueError(f"{layer} does not contain a calibrated coordinate: {expected}")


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
    verify_and_render(Path(sys.argv[1]), Path(sys.argv[2]), Path(sys.argv[3]))
