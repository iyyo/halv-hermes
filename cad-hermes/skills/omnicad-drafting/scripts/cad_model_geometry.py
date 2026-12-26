"""Convert straight imported paths to native lines without refitting curves."""

from collections import Counter


def promote_model_primitives(model) -> dict[str, int]:
    """Preserve geometry and styling while promoting unweighted straight segments."""
    for entity in list(model.query("LWPOLYLINE")):
        if len(entity) != 2 or entity.closed or entity.has_arc or entity.has_width:
            continue
        attrs = entity.graphic_properties()
        attrs["thickness"] = entity.dxf.thickness
        attrs["extrusion"] = entity.dxf.extrusion
        start, end = entity.vertices_in_wcs()
        model.add_line(start, end, dxfattribs=attrs)
        model.delete_entity(entity)
    return dict(Counter(entity.dxftype() for entity in model))
