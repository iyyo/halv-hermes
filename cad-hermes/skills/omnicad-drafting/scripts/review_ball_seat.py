"""Add a model-space seat contact overlay for the reviewed Q944F assembly."""

from math import dist, isclose, sqrt
from pathlib import Path
import sys

import ezdxf


LAYER = "SEAT_CONTACT_REVIEW"


def add_contact_overlay(source, output):
    doc = ezdxf.readfile(source)
    model = doc.modelspace()
    bore, = model.query('CIRCLE[layer=="MAIN_SECTION"]')
    cx, cy, _ = bore.dxf.center
    if doc.units != 4 or not isclose(bore.dxf.radius, 40, abs_tol=1e-6):
        raise ValueError("Expected the Q944F calibrated ball review in millimeters.")
    ball_radius = 63.0
    inner, mouth, outer, thickness = 42.0, 45.0, 50.0, 9.0
    tangent = ball_radius / sqrt(2)
    face = 2 * tangent - mouth
    if not inner < tangent < mouth:
        raise ValueError("Calculated contact lies outside the specified chamfer.")
    doc.layers.new(LAYER, dxfattribs={"color": 4})
    profiles = (
        (face, mouth), (face, outer), (face + thickness, outer),
        (face + thickness, inner), (face + mouth - inner, inner),
    )
    attributes = {"layer": LAYER}
    for axial in (-1, 1):
        for radial in (-1, 1):
            def point(distance, radius):
                return cx + axial * distance, cy + radial * radius

            model.add_lwpolyline([point(*coordinates) for coordinates in profiles],
                                 close=True, dxfattribs=attributes)
            contact = point(tangent, tangent)
            if not isclose(dist((cx, cy), contact), ball_radius, abs_tol=1e-7):
                raise ValueError("Seat chamfer is not tangent to the ball.")
            model.add_point(contact, dxfattribs=attributes)
    model.add_text("SEAT CONTACT REVIEW - nominal, concentric, tangent; assembly fit unverified",
                   dxfattribs={"layer": LAYER, "insert": (cx - 115, cy - 125), "height": 4})
    doc.saveas(output)
    print(f"Four seat profiles: radial contact {tangent:.6f} mm, axial face {face:.6f} mm.")


if __name__ == "__main__":
    add_contact_overlay(Path(sys.argv[1]), Path(sys.argv[2]))
