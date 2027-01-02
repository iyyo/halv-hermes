"""Restore a vector sheet and apply measured view anchors only to the reviewed source."""

import argparse
from bisect import bisect_right
import json
import math
from collections import Counter, defaultdict
from hashlib import sha256
from pathlib import Path

import ezdxf
from pypdf.errors import PdfReadError
from vector_pdf_input import read_sheet
from cad_model_geometry import promote_model_primitives


POINTS_TO_MM = 25.4 / 72
CALIBRATED_SOURCE = "a48f2410a89a2a0bad7343b69db65f74ae4b842e46fecdc18e50432c4aeaa8b0"
BALL_CENTER = (157.2, 528.57)
# Place the title block clear of the calibrated section's rightmost witness line.
FRAME_SCALE = 1.64


def frame_point(point: tuple[float, float]) -> tuple[float, float]:
    x, y = point
    return 190 + (372.57 - y) * FRAME_SCALE, 450 + (x - 297.5) * FRAME_SCALE


def bounding_box(paths):
    xs, ys = zip(*(point for path in paths for point in path))
    return min(xs), min(ys), max(xs), max(ys)


def zone(bounds):
    left, bottom, right, top = bounds
    if not (34 < left <= right < 541 and 373 < bottom <= top < 777):
        return None
    if left > 341 and bottom > 587:
        return "BRANCH_VIEW"
    if top < 675:
        return "MAIN_SECTION"
    return None


def add_vectors(space, vectors, transform, layer, ball_vertices=None):
    lineweights = (0, 5, 9, 13, 15, 18, 20, 25, 30, 35, 40, 50, 53, 60, 70, 80, 90, 100, 106, 120)
    for paths, fill, width in vectors:
        attrs = {"layer": layer}
        if fill:
            hatch = space.add_hatch(color=7, dxfattribs=attrs)
            for path in paths:
                if len(set(path)) >= 3:
                    hatch.paths.add_polyline_path([transform(p) for p in path], is_closed=True, flags=0)
            if not len(hatch.paths):
                space.delete_entity(hatch)
        else:
            attrs["lineweight"] = min(lineweights, key=lambda v: abs(v - width * POINTS_TO_MM * 100))
            for path in paths:
                if len(path) > 1:
                    points = [transform(p) for p in path]
                    if ball_vertices is not None:
                        center = main_point(BALL_CENTER)
                        points = [calibrate_ball(source, mapped, center) if source in ball_vertices else mapped
                                  for source, mapped in zip(path, points)]
                    space.add_lwpolyline(points, dxfattribs=attrs)


def add_text(space, items, transform, scale, layer, rotation=90):
    for item in items:
        # Use the native CAD diameter escape and a TrueType font that includes the symbol.
        value = item.value.replace("∅", "%%c")
        space.add_text(value, dxfattribs={
            "insert": transform(item.point), "height": item.height * scale * 0.72,
            "rotation": (item.angle + rotation) % 360, "style": item.style, "layer": layer,
            "width": 0.66 if item.value == "∅" else 1.0,
        })


def interpolate(value, anchors):
    """Continuous piecewise calibration through measured extension-line anchors."""
    index = min(max(1, bisect_right([x for x, _ in anchors], value)), len(anchors) - 1)
    x0, y0 = anchors[index - 1]
    x1, y1 = anchors[index]
    return y0 + (value - x0) * (y1 - y0) / (x1 - x0)


def main_width(x):
    return interpolate(x, (
        (86.88, 0), (94.56, 11), (100.92, 20), (107.28, 29),
        (110.76, 34), (129.12, 60), (185.4, 140), (203.64, 166),
        (207.12, 171), (213.48, 180), (219.84, 189), (227.64, 200),
    ))


def main_point(point):
    x, y = point
    width = interpolate(y, ((429.69, 0), (431.13, 2), (446.61, 24),
                            (608.49, 256), (624.09, 278), (625.41, 280)))
    return 100 - width, 130 + main_width(x)


def calibrate_ball(source, mapped, center):
    """Match the ball drawing's bore and envelope while blending into the adjacent section."""
    source_radius = math.dist(source, BALL_CENTER)
    if source_radius <= 20 or source_radius >= 58:
        return mapped
    dx, dy = mapped[0] - center[0], mapped[1] - center[1]
    radius = math.hypot(dx, dy)
    # The intervals include PDF tessellation and hatching endpoints seen in the source.
    correction = interpolate(source_radius, (
        (20, 0), (26.55, 40 - radius), (26.90, 40 - radius),
        (47.25, 63 - radius), (47.60, 63 - radius), (58, 0),
    ))
    return center[0] + dx * (1 + correction / radius), center[1] + dy * (1 + correction / radius)


def replace_ball_bore(model, center):
    """Replace the tracked PDF bore contour with an editable analytic circle."""
    outlines = []
    for entity in model.query('LWPOLYLINE[layer=="MAIN_SECTION"]'):
        points = list(entity.get_points("xy"))
        if len(points) == 61 and all(math.isclose(math.dist(point, center), 40, abs_tol=1e-7) for point in points):
            outlines.append(entity)
    if len(outlines) != 1:
        raise ValueError("Expected one identifiable 61-vertex ball bore contour.")
    original, = outlines
    model.add_circle(center, 40, dxfattribs={
        "layer": "MAIN_SECTION", "lineweight": original.dxf.lineweight,
    })
    model.delete_entity(original)


def branch_width(x, y, linear):
    # The branch flange and its extension lines use the three stated diameters.
    # Fade the correction through the adjacent neck, leaving the end view intact.
    anchors = ((618.57, 0), (629.49, 20), (640.77, 34),
               (712.53, 166), (723.81, 180), (734.73, 200))
    corrected = interpolate(y, anchors)
    weight = max(0.0, min(1.0, (x - 473.0) / (488.28 - 473.0)))
    return linear + weight * (corrected - linear)


def _sideways_title_block(vectors, width: float, height: float) -> bool:
    """Recognize a clockwise plot only when binding margin and title grid agree."""
    if width >= height:
        return False
    horizontal = set()
    vertical = set()
    for paths, fill, _ in vectors:
        if fill:
            continue
        for path in paths:
            for (x1, y1), (x2, y2) in zip(path, path[1:]):
                if y1 == y2:
                    horizontal.add((min(x1, x2), max(x1, x2), y1))
                elif x1 == x2:
                    vertical.add((min(y1, y2), max(y1, y2), x1))

    # In PDF coordinates the wide binding margin is at the top, and the
    # title block runs up the left edge from the inner frame's bottom corner.
    rails = [(low, high, x) for low, high, x in vertical
             if high - low > 0.8 * height and x < 0.1 * width]
    if not rails:
        return False
    bottom, top, left = max(rails, key=lambda rail: rail[2])
    right = max(x for low, high, x in vertical if (low, high) == (bottom, top))
    if right - left < 0.8 * width or height - top < 1.6 * max(bottom, left, width - right):
        return False
    if (left, right, top) not in horizontal or (left, right, bottom) not in horizontal:
        return False

    # Require a long, narrow ruled box with multiple full-width divisions.
    divisions = defaultdict(list)
    for start, end, y in sorted(horizontal):
        if start == left and y > bottom:
            divisions[end].append(y)
    for low, high, x in vertical:
        if low != bottom or not 0.07 * width <= x - left <= 0.3 * width:
            continue
        if not 0.2 * height <= high - low <= 0.7 * height or high - low < 2 * (x - left):
            continue
        if (left, x, high) in horizontal and bisect_right(divisions[x], high) >= 3:
            return True
    return False


def restore(source: Path, target: Path, review_ball: bool = False) -> None:
    calibrated = sha256(source.read_bytes()).hexdigest() == CALIBRATED_SOURCE
    if review_ball and not calibrated:
        raise ValueError("Ball review requires the calibrated source.")
    try:
        vectors, texts, page_width, page_height = read_sheet(source)
        width_mm = page_width * POINTS_TO_MM
        height_mm = page_height * POINTS_TO_MM
        if not (1 <= width_mm <= 2000 and 1 <= height_mm <= 2000):
            raise ValueError("Unsupported paper size.")
    except (PdfReadError, ValueError, KeyError, IndexError, StopIteration, AttributeError, TypeError):
        print(json.dumps({"mode": "unsupported"}))
        return
    rotate = calibrated or sum(item.angle == -90 for item in texts) > len(texts) / 2
    if not texts and not calibrated:
        rotate = _sideways_title_block(vectors, page_width, page_height)
    if rotate:
        width_mm, height_mm = height_mm, width_mm
    doc = ezdxf.new("R2018", units=4)
    doc.styles.new("SONG", dxfattribs={"font": "simhei.ttf"}).set_extended_font_data("SimHei")
    doc.styles.new("SYMBOL", dxfattribs={"font": "arial.ttf"})
    model = doc.modelspace()
    sheet = doc.layouts.new("SOURCE_A4" if calibrated else "SOURCE_SHEET")
    sheet.page_setup(size=(width_mm, height_mm), margins=(0, 0, 0, 0), units="mm")
    for viewport in sheet.query('VIEWPORT'):
        if viewport.dxf.id == 1:
            viewport.dxf.layer = '0'

    def paper(point):
        x, y = point
        if not rotate:
            return x * POINTS_TO_MM, y * POINTS_TO_MM
        return (page_height - y) * POINTS_TO_MM, x * POINTS_TO_MM

    doc.layers.new("SOURCE_VECTORS")
    add_vectors(sheet, vectors, paper, "SOURCE_VECTORS")
    add_text(sheet, texts, paper, POINTS_TO_MM, "SOURCE_VECTORS", 90 if rotate else 0)
    doc.layouts.set_active_layout(sheet.name)
    doc.header["$TILEMODE"] = 1
    if not calibrated:
        for entity in sheet.query("LWPOLYLINE HATCH TEXT"):
            model.add_entity(entity.copy())
        doc.set_modelspace_vport(height_mm * 1.1, center=(width_mm / 2, height_mm / 2))
        counts = promote_model_primitives(model)
        doc.saveas(target)
        print(json.dumps({"mode": "sheet", "source_paths": len(vectors), "source_text": len(texts),
                          "model_entities": counts}))
        return
    # The reviewed views use different scales. Keep the surrounding sheet on
    # its own uniform transform so text and table cells keep their proportions.
    doc.layers.new("SHEET_DETAILS")
    add_vectors(model, [row for row in vectors if zone(bounding_box(row[0])) is None],
                frame_point, "SHEET_DETAILS")
    add_text(model, [item for item in texts if zone((*item.point, *item.point)) is None],
             frame_point, FRAME_SCALE, "SHEET_DETAILS")
    views = {
        "MAIN_SECTION": {
            "origin": (100, 130),
            "x": (429.69, 625.41, 280),
            "y": (86.88, 227.64, 200),
            "checks": [(1, (100.92, 393.21), (213.48, 393.21), 160),
                       (1, (110.76, 407.25), (203.64, 407.25), 132),
                       (1, (129.12, 416.73), (185.4, 416.73), 80),
                       (0, (70.2, 429.69), (70.2, 446.61), 24),
                       (0, (79.32, 429.69), (79.32, 431.13), 2),
                       (1, (94.56, 446.61), (107.28, 446.61), 18),
                       (1, (207.12, 608.49), (219.84, 608.49), 18)],
        },
        "BRANCH_VIEW": {
            "origin": (-200, 615),
            "x": (618.57, 734.73, 200),
            "y": (405.48, 489.0, 140),
            "checks": [(0, (519.24, 629.49), (519.24, 723.81), 160),
                       (0, (510.48, 640.77), (510.48, 712.53), 132)],
        },
    }
    ball_center = main_point(BALL_CENTER)
    ball_vertices = {
        point for paths, fill, _ in vectors if not fill
        for path in paths if len(path) > 1 and all(math.dist(point, BALL_CENTER) <= 47.65 for point in path)
        for point in path
    }
    report = {"mode": "calibrated", "source_paths": len(vectors), "source_text": len(texts), "model_views": {}}
    for view, plan in views.items():
        doc.layers.new(view)
        y_start, y_end, target_width = plan["x"]
        x_start, x_end, target_height = plan["y"]
        origin = plan["origin"]
        x_scale = target_width / (y_end - y_start)
        y_scale = target_height / (x_end - x_start)

        def model_point(point):
            x, y = point
            if view == "MAIN_SECTION":
                return main_point(point)
            width = (y - y_start) * x_scale
            height = (x - x_start) * y_scale
            width = branch_width(x, y, width)
            return origin[0] - width, origin[1] + height

        view_vectors = [row for row in vectors if zone(bounding_box(row[0])) == view]
        view_texts = [item for item in texts if zone((*item.point, *item.point)) == view]
        add_vectors(model, view_vectors, model_point, view,
                    ball_vertices=ball_vertices if review_ball and view == "MAIN_SECTION" else None)
        add_text(model, view_texts, model_point, min(x_scale, y_scale), view)
        if review_ball and view == "MAIN_SECTION":
            replace_ball_bore(model, ball_center)
        report["model_views"][view] = {
            "calibrated_axes_mm": [(y_end - y_start) * x_scale, (x_end - x_start) * y_scale],
            "checks_mm": [{"nominal": nominal, "geometry": round(abs(model_point(end)[axis] - model_point(start)[axis]), 4)}
                          for axis, start, end, nominal in plan["checks"]],
            "entities": dict(Counter(e.dxftype() for e in model.query(f'*[layer=="{view}"]'))),
        }
    doc.set_modelspace_vport(page_width * FRAME_SCALE * 1.08, center=frame_point((page_width / 2, page_height / 2)))
    report["model_entities"] = promote_model_primitives(model)
    doc.saveas(target)
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("source", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--review-ball", action="store_true", help="Generate a review drawing with candidate ball dimensions.")
    args = parser.parse_args()
    restore(args.source, args.output, args.review_ball)
