"""A-A intersections and independent blind-hole detail views."""

import math
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from itertools import pairwise
from sys import float_info

from ezdxf.layouts import Modelspace
from ezdxf.math import Vec2

from cad_section import material_boundaries


EPS = 1e-9


def instances(group: dict, prefix: str, primary_angle: float = 0):
    count = group['holeCount']
    step = (-math.tau if group['direction'] == 'clockwise' else math.tau) / count
    relative = math.fmod(group['startAngleDegrees'], 360) - math.fmod(primary_angle, 360)
    start = math.fmod(relative, 360) * math.pi / 180
    for index in range(count):
        divisor = math.gcd(index, count)
        key = f'{prefix}hole-{index // divisor}-of-{count // divisor}'
        yield key, start + index * step


def _curve(start: float, width: float, depth: float, height_at: Callable[[float], float],
           limit: int) -> list[tuple[float, float]]:
    """Sample one flank from its inner edge to the mouth, forcing both endpoint depths."""
    half = [(start, depth)]

    def split(left: float, left_depth: float, right: float, right_depth: float) -> None:
        mid = (left + right) / 2
        height = height_at(mid)
        # Concavity bounds the maximum chord error by twice the midpoint error.
        if height - (left_depth + right_depth) / 2 > 0.0025:
            split(left, left_depth, mid, height)
            split(mid, height, right, right_depth)
            return
        if len(half) > limit:
            raise ValueError(f'A-A profile exceeds {limit} segments per side')
        half.append((right, right_depth))

    split(start, depth, width, 0)
    return half


def _tip_profile(radius: float, offset: float, width: float, depth: float) -> list[tuple[float, float]]:
    """Local drill bottom from left shoulder to right shoulder, including both."""
    if not depth:
        return [(-width, 0), (width, 0)]
    if not offset:
        return [(-width, 0), (0, depth), (width, 0)]
    half = _curve(0, width, depth * (1 - offset / radius),
                  lambda u: depth * (1 - math.hypot(u, offset) / radius), 60)
    return [(-u, height) for u, height in half[:0:-1]] + half


@dataclass
class _Cut:
    key: str
    x: float
    centered: bool
    through: bool
    area: float
    paths: list


def _integral(profile: list) -> float:
    return math.fsum((b - a) * (ha + hb) / 2 for (a, ha), (b, hb) in pairwise(profile))


def taper_ends(nominal: float, thickness: float, pin: dict) -> tuple[float, float]:
    """Return the small and large diameters in that order for either datum."""
    ratio = pin.get('ratio')
    if type(ratio) not in (float, int) or not math.isfinite(ratio) or ratio <= 0:
        raise ValueError('Invalid taper pin ratio')
    change = thickness / ratio
    small, large = (nominal, nominal + change) if pin['datum'] == 'small' else (nominal - change, nominal)
    if not 0 < small < large <= 1e6:
        raise ValueError('Invalid taper pin end diameters')
    return small, large


def _taper_cut(pin: dict, x: float, offset: float, inner: float, outer: float, mouth: float,
               front: float, back: float, through: bool) -> tuple[float, list]:
    face, sign = (front, 1) if pin['face'] == 'front' else (back, -1)
    ratio = pin['ratio']
    depth = back - front if through else (2 * mouth - 2 * offset) * ratio
    flank = [(inner, depth)]
    if offset:
        # The second derivative decreases with u. This step bounds chord error below 0.005 mm.
        u = inner
        while True:
            rho = math.hypot(offset, u)
            u += (rho / offset) * math.sqrt(0.0199 * rho / ratio)
            if u >= outer:
                break
            if len(flank) >= 127:
                raise ValueError('A-A taper pin wall exceeds 128 vertices')
            flank.append((u, (2 * mouth - 2 * math.hypot(u, offset)) * ratio))
    flank.append((outer, 0))
    area = 2 * (inner * depth + _integral(flank))
    left = [(x - u, face + sign * height) for u, height in reversed(flank)]
    right = [(x + u, face + sign * height) for u, height in flank]
    # At small-end tangency the two material regions share just the exit point.
    if through:
        return area, [left, right]
    return area, [left + right[1:]]


def _recess_cut(group: dict, x: float, offset: float, inner: float, outer: float,
                front: float, back: float) -> tuple[float, list]:
    recess = group.get('counterbore') or group['countersink']
    face, opposite = (front, back) if recess['face'] == 'front' else (back, front)
    sign = 1 if face == front else -1
    if 'counterbore' in group:
        depth = recess['depth']
        area = 2 * (outer - inner) * depth
        if not inner:
            path = _wall(x, face, recess, [(-outer, 0), (outer, 0)])
            return area, [path]
        flank = [(inner, depth), (outer, depth), (outer, 0)]
    else:
        angle = recess['angleDegrees']
        slope = 1 if angle == 90 else math.tan(angle * math.pi / 360)
        radius = recess['diameter'] / 2
        depth = (radius - (group['holeDiameter'] / 2 if inner else offset)) / slope
        flank = [(inner, depth), (outer, 0)]
        if offset:
            flank = _curve(inner, outer, depth, lambda u: (radius - math.hypot(u, offset)) / slope, 124)
        area = 2 * _integral(flank)
    left = [(x - u, face + sign * height) for u, height in reversed(flank)]
    right = [(x + u, face + sign * height) for u, height in flank]
    if not inner:
        return area, [left + right[1:]]
    left.append((x - inner, opposite))
    right.insert(0, (x + inner, opposite))
    return area + 2 * inner * (back - front), [left, right]


def _cuts(recipe: dict, front: float = 0) -> Iterator[_Cut]:
    back = front + recipe['thickness']
    for group in recipe.get('additionalGroups', []):
        pitch, radius = group['pitchDiameter'] / 2, group['holeDiameter'] / 2
        recess = group.get('counterbore') or group.get('countersink')
        mouth = recess['diameter'] / 2 if recess else radius
        pin = group.get('taperPin')
        if pin:
            small, large = taper_ends(group['holeDiameter'], recipe['thickness'], pin)
            radius, mouth = small / 2, large / 2
        tolerance = 32 * float_info.epsilon * pitch
        for key, angle in instances(group, group['id'] + '-', recipe['startAngleDegrees']):
            offset = abs(pitch * math.sin(angle))
            centered = offset <= tolerance
            if centered:
                offset = 0
            elif offset >= mouth - tolerance:
                continue
            x = pitch * math.cos(angle)
            width = mouth if centered else math.sqrt((mouth - offset) * (mouth + offset))
            if recess or pin:
                inner = radius if centered else 0
                if not centered and offset < radius - tolerance:
                    inner = math.sqrt((radius - offset) * (radius + offset))
                if pin:
                    area, paths = _taper_cut(pin, x, offset, inner, width, mouth, front, back,
                                             offset <= radius + tolerance)
                else:
                    area, paths = _recess_cut(group, x, offset, inner, width, front, back)
            elif blind := group.get('blindHole'):
                profile = _tip_profile(radius, offset, width, blind['tipDepth'])
                area = 2 * width * blind['depth'] + _integral(profile)
                paths = [_wall(x, front if blind['face'] == 'front' else back, blind, profile)]
            else:
                area = 2 * width * recipe['thickness']
                paths = [[(a, front), (a, back)] for a in (x - width, x + width)]
            yield _Cut(key, x, centered, len(paths) == 2, area, paths)


def extra_material_loss(recipe: dict) -> tuple[int, float]:
    cuts = list(_cuts(recipe))
    return sum(cut.through for cut in cuts), math.fsum(cut.area for cut in cuts)


def _remaining_area(recipe: dict, primary_count: int, loss: float) -> float:
    thickness, diameter = recipe['thickness'], recipe['holeDiameter']
    bore = recipe['boreDiameter']
    area = (recipe['outerDiameter'] - bore) * thickness
    if raised := recipe.get('raisedFace'):
        area += (raised['diameter'] - bore) * raised['height']
    primary = diameter * thickness
    if blind := recipe.get('blindHole'):
        primary = diameter * (blind['depth'] + blind['tipDepth'] / 2)
    elif pin := recipe.get('taperPin'):
        primary = sum(taper_ends(diameter, thickness, pin)) * thickness / 2
    elif recess := recipe.get('counterbore'):
        primary += (recess['diameter'] - diameter) * recess['depth']
    elif sink := recipe.get('countersink'):
        radial = (sink['diameter'] - diameter) / 2
        if not 0 < sink['angleDegrees'] < 180:
            raise ValueError('Invalid countersink included angle')
        primary += radial ** 2 / math.tan(math.radians(sink['angleDegrees'] / 2))
    return area - primary_count * primary - loss


def _polygon_area(loop: list[Vec2]) -> float:
    origin = loop[0]
    return abs(math.fsum((a - origin).det(b - origin) for a, b in pairwise(loop))) / 2


def contains_cut(loop: list[Vec2], path: list) -> bool:
    # A converter can rotate or reverse a closed outline.
    return any(all(loop[(i + step * j) % len(loop)].distance(target) <= EPS
                   for j, target in enumerate(path))
               for i in range(len(loop)) for step in (-1, 1))


def main_boundaries(space: Modelspace, layer: str, items: list[dict]) -> list:
    loops = list(material_boundaries(space, layer))
    if any(not 3 <= len(loop) <= 128 for loop in loops):
        raise ValueError(f'A-A {layer} region requires 3 to 128 vertices')
    suffixes = tuple(f'-detail-{side}{layer.lower()}' for side in ('', 'left-', 'right-'))
    for item in items:
        if not item.get('id', '').endswith(suffixes):
            continue
        path = item['points']
        matches = [i for i, loop in enumerate(loops) if len(loop) == len(path) and contains_cut(loop, path)]
        if len(matches) != 1:
            raise ValueError(f"Missing or duplicate {item['id']} in {layer}")
        loops.pop(matches[0])
    return loops


def _wall(x: float, face: float, blind: dict, profile: list[tuple[float, float]]) -> list:
    sign = 1 if blind['face'] == 'front' else -1
    shoulder = face + sign * blind['depth']
    bottom = [(x + u, shoulder + sign * height) for u, height in profile]
    return [(bottom[0][0], face), *bottom, (bottom[-1][0], face)]


def check_axis(space: Modelspace, item: dict, x: float, front: float, back: float) -> None:
    if item.get('type') != 'line' or item.get('layer') != 'CENTER':
        raise ValueError('Missing CENTER axis')
    start, end = sorted((Vec2(item['start']), Vec2(item['end'])), key=lambda p: p.y)
    if (abs(start.x - x) > EPS or abs(end.x - x) > EPS or start.y > front + EPS or end.y < back - EPS
            or not any((start.distance(line.dxf.start) <= EPS and end.distance(line.dxf.end) <= EPS)
                       or (start.distance(line.dxf.end) <= EPS and end.distance(line.dxf.start) <= EPS)
                       for line in space.query('LINE[layer=="CENTER"]'))):
        raise ValueError(f"Wrong axis {item['id']}")


def check_detail(space: Modelspace, items: dict, group: dict, thickness: float) -> dict:
    prefix = group['id'] + '-detail-'
    outline = items.get(prefix + 'section', {})
    hatch = items.get(prefix + 'hatch', {})
    if (outline.get('type') != 'polyline' or not outline.get('closed') or outline.get('layer') != 'SECTION'
            or hatch.get('type') != 'hatch' or hatch.get('layer') != 'HATCH'):
        raise ValueError(f'Invalid {prefix}section or hatch')
    loop = list(map(Vec2, outline['points']))
    front, back = min(p.y for p in loop), max(p.y for p in loop)
    axis = items.get(prefix + 'axis', {})
    x = axis.get('start', [0])[0]
    check_axis(space, axis, x, front, back)
    blind = group['blindHole']
    face = front if blind['face'] == 'front' else back
    radius = group['holeDiameter'] / 2
    path = _wall(x, face, blind, _tip_profile(radius, 0, radius, blind['tipDepth']))
    left, right = min(p.x for p in loop), max(p.x for p in loop)
    corners = [(a, b) for a in (left, right) for b in (front, back)]
    if (abs(back - front - thickness) > EPS or left >= path[0][0] or right <= path[-1][0]
            or len(loop) != len(path) + 4 or not contains_cut(loop, path)
            or any(not any(p.distance(c) <= EPS for p in loop) for c in corners)
            or len(hatch['points']) != len(loop) or not contains_cut(loop, hatch['points'])):
        raise ValueError(f'Wrong {prefix}section geometry or hatch')
    depths = {'blind-depth': (path[-1], path[-2])}
    if blind['tipDepth']:
        depths['blind-tip-depth'] = (path[-2], path[2])
    return depths


def check_section(space: Modelspace, items: dict, recipe: dict, front: float, back: float) -> None:
    lines = [item for item in items.values() if item['type'] == 'line' and item['layer'] == 'CENTER']
    if len(lines) != len(space.query('LINE[layer=="CENTER"]')):
        raise ValueError('Unexpected CENTER line count')
    paths = []
    axes = {}
    pitch = recipe['pitchDiameter'] / 2
    axes['section-axis-hole-0-of-1'] = pitch
    if recipe['holeCount'] % 2 == 0:
        axes['section-axis-hole-1-of-2'] = -pitch
    cuts = list(_cuts(recipe, front))
    gaps = sum(cut.through for cut in cuts)
    loss = math.fsum(cut.area for cut in cuts)
    expected = _remaining_area(recipe, len(axes), loss)
    regions = (2 if recipe['boreDiameter'] else 1) + gaps
    if not recipe.get('blindHole'):
        regions += len(axes)
    if not any(recipe.get(field) for field in ('blindHole', 'taperPin', 'counterbore', 'countersink')):
        radius = recipe['holeDiameter'] / 2
        for x in axes.values():
            paths.extend([[(a, front), (a, back)] for a in (x - radius, x + radius)])
    for cut in cuts:
        if cut.centered:
            axes[cut.key.replace('-hole-', '-section-axis-hole-')] = cut.x
        paths.extend(cut.paths)
    if {key for key in items if 'section-axis-hole-' in key} != set(axes):
        raise ValueError('Unexpected A-A hole axes')
    for key, x in axes.items():
        check_axis(space, items[key], x, front, back)
    for layer in ('SECTION', 'HATCH'):
        loops = main_boundaries(space, layer, list(items.values()))
        if len(loops) != regions:
            raise ValueError(f'Unexpected A-A material count in {layer}')
        for path in paths:
            if sum(contains_cut(loop, path) for loop in loops) != 1:
                raise ValueError(f'Missing A-A hole wall in {layer}')
        area = math.fsum(_polygon_area(loop) for loop in loops)
        if not math.isclose(area, expected, rel_tol=EPS, abs_tol=EPS):
            raise ValueError(f'Wrong A-A material area in {layer}')
