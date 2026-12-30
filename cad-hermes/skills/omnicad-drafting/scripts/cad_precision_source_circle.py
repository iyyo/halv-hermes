"""从模型或祖先块的径向尺寸定位唯一的下级图块圆。"""

from collections import defaultdict
from itertools import islice, product
from math import floor, isclose, isfinite

from ezdxf.lldxf.const import DIM_DIAMETER, DIM_RADIUS
from ezdxf.math import Matrix44

from cad_external_transform import orthogonal_ref, planar, planar_ref, projection_paths
from cad_external_views import _continuous, _unclipped, _visible


TOL = 1e-7
MAX_CIRCLE_INSTANCES = 20_000


def definition(dim):
    if dim.dimtype not in (DIM_DIAMETER, DIM_RADIUS) or not dim.dxf.hasattr('defpoint4'):
        return None
    start, end = dim.dxf.defpoint, dim.dxf.defpoint4
    diameter = dim.dimtype == DIM_DIAMETER
    center = start.lerp(end) if diameter else start
    return center, center.distance(end), 2 if diameter else 1


def same_radius(a, b):
    return isclose(a, b, rel_tol=1e-9, abs_tol=1e-8)


def _translation(doc, path):
    insert = doc.entitydb[path[-1]]
    dxf = insert.dxf
    return (dxf.rotation == 0 and dxf.xscale == dxf.yscale == dxf.zscale == 1
            and dxf.extrusion == (0, 0, 1) and _unclipped(doc, path[-1:]))


def _rigid(doc, path):
    """与 _translation 一样只检查路径末级，允许无缩放的正交旋转。"""
    dxf = doc.entitydb[path[-1]].dxf
    return (dxf.rotation % 90 == 0 and dxf.xscale == dxf.yscale == dxf.zscale == 1
            and dxf.extrusion == (0, 0, 1) and _unclipped(doc, path[-1:]))


def _source_transforms(doc, inserts, rotated_paths, scaled_paths=None, matches=()):
    projected, prefixes = projection_paths(matches)
    if matches:
        rotated_paths, scaled_paths = (), ()
    matrices = {(): Matrix44()}
    scales = {(): 1.0}
    rigid = {(): True}
    translated = {(): True}
    usable = {(): True}
    for insert in inserts:
        path = tuple(insert['path'])
        parent = path[:-1]
        matrices[path] = Matrix44(insert['localToModel'])
        rigid[path] = rigid[parent] and _rigid(doc, path)
        translated[path] = translated[parent] and doc.entitydb[path[-1]].dxf.rotation == 0
        # 旧路径参数只允许正交变换，任意角度须有本次投影证据。
        check = planar_ref if path in prefixes else orthogonal_ref
        if rigid[path]:
            scales[path] = 1.0
        elif (scaled_paths or path in prefixes) and parent in scales and check(doc, path):
            transform = planar(matrices[path])
            if transform and (path in prefixes or transform[1] % 90 == 0):
                scales[path] = transform[0]
        # 祖先可承载尺寸，只有明确配对的完整路径可作为缩放来源。
        paired = rotated_paths is not None and path in rotated_paths
        scaled = scaled_paths is not None and path in scaled_paths
        usable[path] = (rigid[path] and (translated[path] or paired)) or (
            (scaled or path in projected) and path in scales)
    return matrices, scales, usable


def _bucket(center):
    return tuple(floor(v / TOL) for v in center)


def _index(doc, matrices):
    # 直接圆、不可用图块和其他分支也参与排歧，不能先过滤再认定唯一。
    circles = defaultdict(list)
    count = 0
    for path, matrix in matrices.items():
        space = doc.entitydb[path[-1]].block() if path else doc.modelspace()
        for circle in space:
            if circle.dxftype() != 'CIRCLE':
                continue
            count += 1
            if count > MAX_CIRCLE_INSTANCES:
                raise ValueError('跨块圆实例总数超限')
            center = matrix.transform(circle.ocs().to_wcs(circle.dxf.center))
            circles[_bucket(center)].append((center, path, circle))
    return circles


def _matches(index, center, radius, matrices, usable, scales):
    # 跨格边界的微小浮点误差仍须纳入唯一性判断。
    neighbors = [range(v - 1, v + 2) for v in _bucket(center)]
    for key in product(*neighbors):
        for point, path, circle in index.get(key, ()):
            if center.distance(point) > TOL:
                continue
            size = circle.dxf.radius
            if not usable[path]:
                # 变换后的同位圆只排歧，不作为来源。
                matrix = matrices[path]
                sizes = [matrix.transform_direction(axis).magnitude * size
                         for axis in ((1, 0, 0), (0, 1, 0))]
                if min(sizes) - TOL <= radius <= max(sizes) + TOL:
                    yield None
            elif same_radius(radius, size * scales[path]):
                yield path, circle


def source_circles(doc, inserts, dimensions, rotated_paths=None, scaled_paths=None, *, matches=()):
    if not inserts or not any(row['type'] in (DIM_DIAMETER, DIM_RADIUS) for row in dimensions):
        return []
    matrices, scales, usable = _source_transforms(doc, inserts, rotated_paths, scaled_paths, matches)

    index = _index(doc, matrices)
    result = []
    for row in dimensions:
        parent = tuple(row['insertPath'])
        if row['type'] not in (DIM_DIAMETER, DIM_RADIUS) or row['circles'] or parent not in scales:
            continue
        dim = doc.entitydb[row['handle']]
        if (not _visible(doc, dim) or dim.dxf.extrusion != (0, 0, 1)
                or not dim.dxf.hasattr('defpoint') or not dim.dxf.hasattr('defpoint4')):
            continue
        local, radius, factor = definition(dim)
        radius *= scales[parent]
        center = matrices[parent].transform(local)
        tip = matrices[parent].transform(dim.dxf.defpoint4)
        if not isfinite(radius) or radius <= 0 or abs(center.z - tip.z) > TOL:
            continue
        matches = list(islice(_matches(index, center, radius, matrices, usable, scales), 2))
        if len(matches) != 1 or matches[0] is None:
            continue
        path, circle = matches[0]
        if (len(path) <= len(parent) or path[:len(parent)] != parent
                or not _continuous(doc, circle) or circle.dxf.extrusion != (0, 0, 1)):
            continue
        result.append((row, {'insertPath': list(path), 'handle': circle.dxf.handle,
                             'value': circle.dxf.radius * factor}))
    return result
