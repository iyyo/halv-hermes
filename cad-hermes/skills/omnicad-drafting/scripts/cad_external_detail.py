"""独立详图仅凭可见引线、唯一编号和原始圆径共同关联。"""

from collections import Counter, defaultdict
from math import dist, isfinite
import re

from ezdxf.lldxf.encoding import decode_dxf_unicode
from ezdxf.math import Vec3
from ezdxf.tools.text import plain_mtext

from cad_external_leader import valid_leader
from cad_external_multileader import MULTI_KINDS, branches

_LABEL = re.compile(r'(?:DETAIL\s+|详图\s*)([A-Z])', re.IGNORECASE | re.ASCII)


def _labels(entities, embedded=False):
    for entity in entities:
        if embedded and entity.dxftype() in MULTI_KINDS:
            raw = entity.get_mtext_content()
            if len(raw) > 2048:
                continue
            text = plain_mtext(raw)
        elif entity.dxftype() in ('TEXT', 'MTEXT') and len(entity.dxf.text) <= 2048:
            text = entity.plain_text()
        else:
            continue
        match = _LABEL.fullmatch(decode_dxf_unicode(text).strip())
        if match:
            yield match.group(1).upper(), entity


def _near(text, point, eps):
    if text.dxftype() == 'TEXT':
        _, anchor, _ = text.get_placement()
        height = text.dxf.height
    else:
        anchor = text.dxf.insert
        height = text.dxf.char_height
    return (text.dxf.extrusion.isclose((0, 0, 1)) and abs(anchor.z) <= eps
            and isfinite(height) and height > 0 and dist(anchor, point) <= height / 2 + eps)


def polyline_vertices(entity, eps: float) -> tuple[Vec3, ...]:
    """只接受无宽度、无弧段且与端视同平面的开放三点折线。"""
    if (len(entity) != 3 or entity.is_closed or entity.has_width
            or not entity.dxf.extrusion.isclose((0, 0, 1))):
        return ()
    if entity.dxftype() == 'LWPOLYLINE':
        vertices = tuple(entity.vertices_in_wcs())
    elif entity.is_2d_polyline and not entity.dxf.flags & 6:
        vertices = tuple(entity.points_in_wcs())
    else:
        return ()
    if entity.has_arc or any(not all(map(isfinite, p)) or abs(p.z) > eps for p in vertices):
        return ()
    return vertices


def _endpoints(entity, eps):
    if entity.dxftype() == 'LEADER' and valid_leader(entity, eps):
        return Vec3(entity.vertices[0]), Vec3(entity.vertices[-1])
    if entity.dxftype() not in ('LWPOLYLINE', 'POLYLINE'):
        return
    points = polyline_vertices(entity, eps)
    if not points:
        return
    tip, bend, tail = points
    if abs(tip.y - bend.y) <= eps:
        tip, tail = tail, tip
    if (abs(bend.y - tail.y) <= eps and abs(bend.x - tail.x) > eps
            and abs(tip.x - bend.x) > eps and abs(tip.y - bend.y) > eps):
        return tip, tail


def _source_links(sources, eps, external):
    labels = defaultdict(set)
    leaders = Counter()
    links = defaultdict(list)
    for path, entities in sources:
        block = list(entities)
        texts = []
        circles = [entity for entity in block if entity.dxftype() == 'CIRCLE']
        for label, text in _labels(block, embedded=True):
            labels[label].add((path, text.dxf.handle))
            if text.dxftype() not in MULTI_KINDS:
                texts.append((label, text))
                continue
            if not circles:
                continue
            try:
                paths = branches(text)
            except (ValueError, ArithmeticError):
                continue
            if len(paths) != 1 or abs(paths[0][0].z) > eps:
                continue
            tip = paths[0][0]
            hits = [c for c in circles if abs(dist(tip, c.dxf.center) - c.dxf.radius) <= eps]
            if len(hits) == 1:
                leaders[label] += 1
                links[path, hits[0].dxf.handle].append((label, text.dxf.handle, text.dxf.handle))
        if not texts:
            continue
        for leader in block:
            ends = _endpoints(leader, eps)
            if not ends:
                continue
            start, end = ends
            if not (abs(start.z) <= eps and abs(end.z) <= eps and dist(start, end) > eps):
                continue
            nearby = [(label, text) for label, text in texts if _near(text, end, eps)]
            leaders.update(label for label, _ in nearby)
            if len(nearby) != 1:
                continue
            label, text = nearby[0]
            if leader.dxftype() != 'LEADER' and any(
                    other is not text and other.dxftype() in ('TEXT', 'MTEXT') and _near(other, end, eps)
                    for other in block):
                continue
            hits = [circle for circle in circles
                    if abs(dist(start, circle.dxf.center) - circle.dxf.radius) <= eps]
            if len(hits) == 1:
                key = (path, hits[0].dxf.handle)
                links[key].append((label, leader.dxf.handle, text.dxf.handle))
    for note, text in external:
        for label, entity in _labels([text], embedded=True):
            labels[label].add((tuple(note['insertPath']), entity.dxf.handle))
            leaders[label] += 1
            circle = note['sourceCircle']
            key = (tuple(circle['insertPath']), circle['handle'])
            links[key].append((label, note['leaderHandle'], entity.dxf.handle))
    result = {}
    for key, rows in links.items():
        label = rows[0][0]
        if len(rows) == 1 and len(labels[label]) == leaders[label] == 1:
            result[key] = rows[0]
    return result


def _detail_blocks(targets):
    blocks = defaultdict(list)
    for instance, entities in targets:
        block = list(entities)
        texts = list(_labels(block))
        if not texts:
            continue
        circles = [entity for entity in block if entity.dxftype() == 'CIRCLE']
        for label, text in texts:
            # Multiple titles in one block leave the circle's owner ambiguous.
            blocks[label].append((instance, text.dxf.handle, circles if len(texts) == 1 else []))
    return blocks


def attach_details(matches, sources, targets, eps, external=()):
    links = _source_links(sources, eps, external)
    if not links:
        return
    blocks = _detail_blocks(targets)
    for row in matches:
        link = links.get((tuple(row['insertPath']), row['circleHandle']))
        if not link:
            continue
        label, leader, source_text = link
        if len(blocks[label]) != 1:
            continue
        instance, detail_text, circles = blocks[label][0]
        hits = [circle for circle in circles if abs(circle.dxf.radius * 2 - row['diameter']) <= eps]
        if len(hits) != 1:
            continue
        circle = hits[0]
        if not (circle.dxf.extrusion.isclose((0, 0, 1)) and abs(circle.dxf.center.z) <= eps
                and all(map(isfinite, circle.dxf.center))):
            continue
        row['detail'] = {**instance, 'viewName': decode_dxf_unicode(instance['viewName']),
                         'circleHandle': circle.dxf.handle, 'label': label,
                         'leaderHandle': leader, 'sourceTextHandle': source_text, 'detailTextHandle': detail_text}
