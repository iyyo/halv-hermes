"""Require both a fully decoded outline run and matching dimension geometry."""

from cmath import rect
from collections import defaultdict
from math import radians
import re

from cad_pdf_dimension_candidates import _dimension_lines, _nearby
from cad_pdf_dimension_text import DIAMETER, Run, reading
from cad_source_pdf_holes import _MAX_BYTES, _MAX_OPERATIONS, _MAX_PATHS
from cad_stroke_dimensions import _bounds
from cad_valve_table import point_origin_ratio

_DIAMETER = re.compile(rf'{DIAMETER}\s*\d+(?:[.,]\d+)?')
_FIT = re.compile(r'[A-Za-z]{1,2}(?:0[01]|[1-9]|1[0-8])')


def _run(label: dict) -> Run:
    left, bottom, right, top = label['box']
    axis = rect(1, radians(label['angle']))
    corners = [complex(x, y) / axis for x in (left, right) for y in (bottom, top)]
    start = min(p.real for p in corners)
    base = min(p.imag for p in corners)
    size = max(p.imag for p in corners) - base
    width = max(p.real for p in corners) - start
    return Run(label['text'], complex(start, base) * axis, axis, size, width)


def _adjacent(first: Run, second: Run) -> bool:
    if first.axis != second.axis or not .7 < second.size / first.size < 1.4:
        return False
    delta = first.local(second.origin)
    return abs(delta.imag) <= .16 and -.02 <= delta.real - first.width / first.size <= .75


def _linear_labels(labels):
    """Join the plotted prefix or fit only along its own reading direction."""
    runs = [(_run(label), label) for label in labels if label['angle'] % 90 == 0]
    prefixes = [pair for pair in runs if pair[0].text.upper() == 'PCD']
    fits = [pair for pair in runs if _FIT.fullmatch(pair[0].text)]
    for run, label in runs:
        if '°' in run.text:
            continue
        if _DIAMETER.fullmatch(run.text):
            before = [item for other, item in prefixes if _adjacent(other, run)]
            after = [item for other, item in fits if _adjacent(run, other)]
            if len(before) + len(after) > 1:
                continue
            if before or after:
                pieces = [*before, label, *after]
                l, b, r, t = zip(*(piece['box'] for piece in pieces))
                label = {**label, 'text': ' '.join(piece['text'] for piece in pieces),
                         'box': (min(l), min(b), max(r), max(t))}
                run = _run(label)
        elif not reading(run.text) and not re.fullmatch(rf'PCD\s*{_DIAMETER.pattern}|\(\d+(?:[.,]\d+)?\)', run.text):
            continue
        yield run, label


def _supported(labels, paired, report):
    matches = defaultdict(list)
    for run, label in _linear_labels(labels):
        # The ink height omits font ascenders. Small dimensions can sit outside the arrows.
        axis = run.axis
        center = run.origin + axis * run.width / 2
        for line in paired:
            a, b = ((point - center) / axis / run.size for point in line)
            if abs(a.imag - b.imag) > .04 * abs(a - b):
                continue
            margin = 1.25 if abs(a - b) < 2 else .1
            if min(a.real, b.real) > margin or max(a.real, b.real) < -margin:
                continue
            offset = (a.imag + b.imag) / 2
            # A dimension can be printed on the other side of a short shaft.
            if -.98 <= offset <= .1 or (abs(a - b) < 2.5 and .95 <= offset <= 2):
                matches[line].append(label)
    for line in paired:
        options = matches[line]
        if len(options) != 1:
            report['incomplete'] = True
        else:
            yield options[0]


def _radii(labels, lines, arrows):
    """A radius has one arrow, with its stem extending toward the printed R."""
    radii = [label for label in labels if re.fullmatch(r'(?:R\d+(?:[.,]\d+)?|\(R\d+(?:[.,]\d+)?\))', label['text'])]
    if not radii:
        return
    heads = defaultdict(list)
    for base, tip, size in arrows:
        point = complex(*base)
        heads[round(point.real), round(point.imag)].append((point, (point, complex(*tip), size)))
    for line in lines:
        for start, end in (line, line[::-1]):
            for base, tip, size in _nearby(heads, start):
                axis = (base - tip) / size
                stem = (end - start) / axis
                if stem.real < size or abs(stem.imag) > .04 * stem.real:
                    continue
                for label in radii:
                    if abs((rect(1, radians(label['angle'])) / axis).imag) > .04:
                        continue
                    l, b, r, t = label['box']
                    center = complex(l + r, b + t) / 2
                    delta = (center - end) / axis
                    half = (abs(axis.real) * (r - l) + abs(axis.imag) * (t - b)) / 2
                    if abs(delta.imag) <= size and abs(delta.real - half) <= 2 * size:
                        yield label


def _placed(page, labels, report):
    for label in labels:
        if len(label['text']) > 160:
            report['incomplete'] = True
            continue
        l, b, r, t = label['box']
        bounds = _bounds(page, (l, r, b, t))
        left, bottom, right, top = label.get('origin', label['box'])
        point = point_origin_ratio(page, (left + right) / 2, (bottom + top) / 2)
        if bounds and point:
            yield {'text': label['text'], 'x': point[0], 'y': point[1], 'bounds': bounds}


def outline_source(page, contents, report: dict):
    """Keep the text, dimension lines and hole geometry on the same visible page."""
    if any(op == b'Do' for _, op in contents.operations):
        from cad_pdf_outline_forms import flattened_page
        expanded = flattened_page(page)
        if expanded is None:
            report['incomplete'] = True
            return page, []
        page = expanded
        contents = page.get_contents()
    return page, outline_dimensions(page, contents, report)


def outline_dimensions(page, contents, report: dict) -> list[dict]:
    if len(contents.get_data()) > _MAX_BYTES:
        report['incomplete'] = True
        return []
    operations = contents.operations
    if len(operations) > _MAX_OPERATIONS or sum(op in (b'm', b're') for _, op in operations) > _MAX_PATHS:
        report['incomplete'] = True
        return []
    if not any(op in (b'f', b'f*', b'F', b'B', b'B*', b'b', b'b*') for _, op in operations):
        return []
    from cad_pdf_outline_text import outline_text
    from cad_pdf_outline_frames import frame_labels, outline_geometry

    labels = outline_text(page)
    if not labels:
        return []
    if len(labels) > 2048:
        report['incomplete'] = True
        return []
    geometry = outline_geometry(page, operations, report)
    frames, claimed = frame_labels(geometry, labels, report)
    arrows = geometry[4]
    lines = [(complex(*a), complex(*b)) for a, b in geometry[2]]
    if len(arrows) > 2048 or len(arrows) * len(lines) > 4_000_000:
        report['incomplete'] = True
        return list(_placed(page, frames, report))
    if frames:
        from cad_pdf_outline_position import position_groups
        if groups := position_groups(page, labels, frames, geometry):
            report['positionGroups'] = groups[:32]
    labels = [item for i, item in enumerate(labels) if i not in claimed]
    paired, _ = _dimension_lines(lines, arrows)
    selected = list(_supported(labels, sorted(paired, key=lambda pair: (pair[0].real, pair[0].imag)), report))
    selected.extend(_radii(labels, lines, arrows))
    if any(label['text'].endswith('°') for label in labels):
        from cad_pdf_outline_angles import angle_labels
        selected.extend(angle_labels(page, labels, arrows))
    return list(_placed(page, [*selected, *frames], report))
