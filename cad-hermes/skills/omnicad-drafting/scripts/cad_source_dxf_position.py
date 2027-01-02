"""Associate a DWG position reading with its printed group and pointed hole pattern."""

from collections import Counter
from dataclasses import dataclass, field
from itertools import islice
import re

from ezdxf.document import Drawing
from ezdxf.math import BoundingBox2d, Matrix44, Vec2

from cad_external_frame import _paper_transforms
from cad_external_transform import planar
from cad_external_views import _visible
from cad_precision_callouts import MAX_TEXTS
from cad_precision_title import MAX_ENTITIES
from cad_source_position_group import match_group


_GROUP = re.compile(r'(G[1-9][0-9]{0,2})\s+([1-9][0-9]?)\s*孔')
_MAX_GROUPS = 32


def _group_note(box: BoundingBox2d, notes: list[tuple]) -> tuple[str, int] | None:
    """Only the short caption immediately above the frame belongs to this callout."""
    height = box.size.y
    matches = []
    for token, match in notes:
        label = token['box']
        gap = label.extmin.y - box.extmax.y
        if (abs(label.extmin.x - box.extmin.x) <= height * .25
                and label.extmax.x <= box.extmax.x + height * .25
                and -.1 * height <= gap <= height * .5
                and .25 * height <= label.size.y <= height):
            matches.append((match[1], int(match[2])))
    if len(matches) == 1 and 2 <= matches[0][1] <= 64:
        return matches[0]
    return None


def _leader_tip(box: BoundingBox2d, leaders: list) -> Vec2 | None:
    """LEADER vertices run from the arrowhead to the frame, in layout coordinates."""
    tolerance = box.size.y * .02
    tip = None
    for leader in leaders:
        points = leader.vertices
        if len(points) < 2 or not leader.dxf.has_arrowhead:
            continue
        end = Vec2(points[-1])
        if abs(end.y - box.center.y) > tolerance:
            continue
        previous = Vec2(points[-2])
        left = abs(end.x - box.extmin.x) <= tolerance and previous.x < box.extmin.x
        right = abs(end.x - box.extmax.x) <= tolerance and previous.x > box.extmax.x
        if not (left or right):
            continue
        if tip is not None or box.inside(Vec2(points[0])) or Vec2(points[0]) == Vec2(points[1]):
            return None
        tip = Vec2(points[0])
    return tip


@dataclass
class FrameScan:
    """One candidate pass over visible, unclipped instances. Only complete scans have bounds."""
    bounds: tuple | None = None
    transforms: dict = field(default_factory=dict)
    frames: dict = field(default_factory=dict)

    def record(self, path: tuple, transform: Matrix44, tokens: list, frames: dict) -> None:
        self.transforms[path] = transform
        if frames:
            self.frames[path] = tokens, frames


def _placements(doc: Drawing, scan: FrameScan | None) -> dict:
    from cad_source_dxf_holes import _annotation

    root = doc.modelspace()
    remaining = MAX_ENTITIES
    matrices = {}
    transforms = _paper_transforms(doc, root) if scan is None else scan.transforms.items()
    for path, transform in transforms:
        layout = root
        if path:
            if scan is not None and not planar(transform):
                continue
            ref = doc.entitydb[path[-1]]
            if path[:-1] not in matrices or _annotation(ref.dxf.name) or _annotation(ref.dxf.layer):
                continue
            layout = ref.block()
        remaining -= len(layout)
        if remaining < 0:
            return {}
        matrices[path] = transform
    return matrices


def _bindings(doc: Drawing, bounds: tuple, requested: Counter, matrices: dict, scan: FrameScan | None) -> dict:
    from cad_dxf_dimension_candidates import _BOM_LAYER, _tokens
    from cad_dxf_dimension_frames import dimension_frames

    left, bottom, right, top = bounds
    remaining = MAX_TEXTS
    bindings = {}
    for path, transform in matrices.items():
        layout = doc.entitydb[path[-1]].block() if path else doc.modelspace()
        if scan is None:
            tokens = list(islice(_tokens(doc, layout), remaining + 1))
            remaining -= len(tokens)
            if remaining < 0:
                return {}
            frames = dimension_frames(layout, tokens)
        elif path in scan.frames:
            tokens, frames = scan.frames[path]
        else:
            continue
        notes = [(token, match) for token in tokens if (match := _GROUP.fullmatch(token['text']))
                 and not _BOM_LAYER.search(token['entity'].dxf.layer)]
        leaders = [e for e in layout.query('LEADER') if _visible(doc, e)]
        for frame in frames.values():
            if frame is None or not frame.text.startswith('位置度 '):
                continue
            center = transform.transform(frame.center)
            key = ((center.x - left) / (right - left), (top - center.y) / (top - bottom), frame.text)
            if requested[key] != 1:
                continue
            # An overlaid second occurrence cannot establish a unique source.
            if key in bindings or not notes or not leaders:
                bindings[key] = None
                continue
            note = _group_note(frame.box, notes)
            tip = _leader_tip(frame.box, leaders)
            if note and tip is not None:
                point = transform.transform(tip)
                normalized = ((point.x - left) / (right - left), (top - point.y) / (top - bottom))
                bindings[key] = (*note, normalized)
            else:
                bindings[key] = None
    return bindings


def _has_label_source(doc: Drawing, report: dict) -> bool:
    if report['dimensions']:
        return True
    # Avoid computing preview extents on geometry-only drawings, including repeated blocks.
    names = dict.fromkeys(row['name'] for row in report['inserts'])
    layouts = [doc.modelspace(), *(doc.blocks[name] for name in names)]
    return any(e.dxftype() in ('TEXT', 'MTEXT') for layout in layouts for e in layout)


def attach_balloon_readings(doc: Drawing, report: dict) -> None:
    """Use the same native, table, text and frame readings as the CAD balloon page."""
    try:
        if report['incomplete'] or not _has_label_source(doc, report):
            return
        from cad_dxf_dimension_candidates import dimension_candidates

        scan = FrameScan()
        evidence = dimension_candidates(doc, review=report, include_tolerances=True, frame_scan=scan)
        items = []
        for row in evidence['candidates']:
            if row.get('field') == 'DN':
                continue
            report['hasBalloonReadings'] = True
            if row['source'] == 'frame':
                x, y = row['originRatio']
                items.append(dict(text=row['text'], x=x, y=y))
        if items and (groups := position_groups(doc, items, scan=scan)):
            report['positionGroups'] = groups
    except Exception:
        # Optional evidence must not invalidate the original precision report on damaged geometry.
        return


def position_groups(doc: Drawing, items: list[dict], *, scan: FrameScan | None = None) -> list[dict]:
    """Return unambiguous controlled holes in the source preview's top-left coordinate system."""
    requested = Counter((item['x'], item['y'], item['text']) for item in items
                        if item['text'].startswith('位置度 '))
    if not requested or (scan is not None and not scan.bounds):
        return []
    from cad_dxf_dimension_candidates import _page_bounds
    from cad_source_dxf_holes import _native_circles

    try:
        matrices = _placements(doc, scan)
        # A datum letter can lie inside the flange rim. The generic hole-ring
        # label filter would discard that rim, which is needed to prove the axis.
        model = list(_native_circles(doc, matrices))
        if not model:
            return []
        bounds = _page_bounds(doc, None) if scan is None else scan.bounds
        if not bounds:
            return []
        bindings = _bindings(doc, bounds, requested, matrices, scan)
    except (ValueError, ArithmeticError):
        # Invalid or truncated block geometry cannot establish a complete hole pattern.
        return []

    left, bottom, right, top = bounds
    width, height = right - left, top - bottom
    circles = [((x - left) / width, (top - y) / height, radius / width) for x, y, radius in model]
    result = []
    for key in requested:
        binding = bindings.get(key)
        if not binding:
            continue
        group, count, tip = binding
        holes = match_group(circles, tip, count, width / height)
        if len(holes) == count:
            x, y, text = key
            result.append(dict(x=x, y=y, text=text, group=group, holes=holes))
            if len(result) == _MAX_GROUPS:
                break
    return result
