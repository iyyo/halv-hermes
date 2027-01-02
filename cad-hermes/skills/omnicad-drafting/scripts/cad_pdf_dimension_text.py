"""Validate printed dimension fragments without changing the source PDF text."""

import re
from collections import Counter
from collections.abc import Iterable, Iterator
from dataclasses import dataclass
from decimal import Decimal
from itertools import accumulate, pairwise
from typing import Self

Line = tuple[complex, complex]
DIAMETER = r'[∅Ø⌀Φφ]'
_NUMBER = r'(?:\d+(?:[.,]\d+)?|[.,]\d+)'
_COUNT = r'[1-9]\d*\s*[-×xX]\s*'
_DIMENSION = re.compile(
    rf'(?:{_COUNT})?(?:{DIAMETER}|SR|R|M)?\s*{_NUMBER}'
    rf'(?:\s*[×xX]\s*{_NUMBER})*(?:\s*±\s*{_NUMBER})?(?:\s*(?:°|mm))?'
)
_HOLE_VALUE = rf'{_COUNT}{DIAMETER}?\s*{_NUMBER}'
_UNIT = r'(?:\s*(mm|°|μm))?'
_SIGNED = rf'([+-]\s*{_NUMBER}){_UNIT}'
_LIMITS = rf'{_UNIT}\s*(?:±\s*{_NUMBER}{_UNIT}|{_SIGNED}\s*/\s*{_SIGNED})'
_LABELLED = rf'([上下])偏差\s*[:：=]?\s*([+-]\s*{_NUMBER}|0(?:[.,]0+)?){_UNIT}'
_BOUND = re.compile(rf'(?:({DIAMETER}|SR|R)?\s*[≤≥]|[≤≥]\s*({DIAMETER}))\s*({_NUMBER}){_UNIT}')
_DIAMETERS = ('D', 'D1', 'D2', 'D3', 'd')
_SIGNS = str.maketrans('＋−–－／µu', '+---/μμ')
_LIMIT_MARKS = '±+＋−–－-／/'


def _bound(text: str, field: str | None) -> bool:
    match = _BOUND.fullmatch(text)
    if not match or field in ('DN', 'Z-d'):
        return False
    before, after, value, unit = match.groups()
    symbol = before or after
    if unit == '°':
        return not field and not symbol
    if symbol and field and (field not in _DIAMETERS or symbol in ('R', 'SR')):
        return False
    return not symbol or Decimal(value.replace(',', '.')) > 0


def _ordered(upper: str, lower: str) -> bool:
    high, low = (Decimal(''.join(value.split()).replace(',', '.')) for value in (upper, lower))
    return high >= low


def reading(text: str, field: str | None = None) -> bool:
    """Check a complete reading without inferring a missing sign, side or unit."""
    label = f'{field} {text}' if field else text
    if len(label) > 160 or re.search(r'[\x00-\x1f\x7f-\x9f\u2028\u2029]', label):
        return False
    if '≤' in text or '≥' in text:
        return _bound(text.translate(_SIGNS), field)
    if field is None:
        if _DIMENSION.fullmatch(text):
            # Keep 8-18, but a negative fraction alone can be an incomplete deviation.
            if re.fullmatch(r'\d+\s*-\s*0?[.,]\d+(?:\s*mm)?', text):
                return False
            return not ('°' in text and re.search(rf'{DIAMETER}|R|M', text))
        nominal = rf'(?:(?:{_COUNT})?{DIAMETER}|SR|R)?\s*{_NUMBER}'
    else:
        nominal = _HOLE_VALUE if field == 'Z-d' else _NUMBER
        if re.fullmatch(nominal, text):
            return True
        if field == 'DN':
            return False
        if field in _DIAMETERS:
            nominal = rf'{DIAMETER}?\s*{_NUMBER}'
    value = text.translate(_SIGNS)
    if '偏差' in value:
        match = re.fullmatch(rf'({nominal}){_UNIT}\s*{_LABELLED}(?:\s*[/，,]?\s*{_LABELLED})?', value)
        if not match:
            return False
        base, unit, side, first, first_unit, other, second, second_unit = match.groups()
        if side == other or (not unit and 'μm' in (first_unit, second_unit)):
            return False
        upper, lower = (first, second) if side == '上' else (second, first)
        offsets = (first_unit, second_unit) if other else (first_unit,)
    else:
        match = re.fullmatch(rf'({nominal}){_LIMITS}', value)
        if not match:
            return False
        base, unit, symmetric_unit, upper, upper_unit, lower, lower_unit = match.groups()
        offsets = (upper_unit, lower_unit) if upper else (symmetric_unit,)
    units = {unit, *offsets} - {None}
    if '°' in units and (field or not re.fullmatch(_NUMBER, base)):
        return False
    # With a millimetre nominal each directed micrometre offset must carry its own unit.
    if len(units) > 1 and not (unit == 'mm' and '±' not in value and set(offsets) == {'μm'}):
        return False
    return upper is None or lower is None or _ordered(upper, lower)


def compatible_size(ratio: float, left: str, right: str) -> bool:
    """Allow smaller inline deviations, without joining arbitrary small numbers."""
    if 0.65 <= ratio <= 1.5:
        return True
    if not 0.5 <= ratio < 0.65:
        return False
    return right[0] in _LIMIT_MARKS or left[-1] in _LIMIT_MARKS or right in ('mm', 'μm', 'µm', 'um', '°')


def _separate_numbers(left: str, right: str, gap: float) -> bool:
    """Only tightly spaced individual digits can continue a number across text runs."""
    if not left[-1].isdigit() or not re.match(r'[.,]?\d', right):
        return False
    return gap > 0.18 or bool(re.search(r'[\d.,]\d$', left) or re.match(r'\d[\d.,]|[.,]', right))


@dataclass(frozen=True)
class Run:
    text: str
    origin: complex
    axis: complex
    size: float
    width: float
    last_origin: complex | None = None

    @classmethod
    def from_pdf(cls, text: str, matrix: tuple, size: float) -> Self | None:
        a, b, c, d, x, y = matrix
        direction = complex(a, b)
        height = abs(complex(c, d) * size)
        if not direction or not height:
            return None
        axis = direction / abs(direction)
        cardinal = complex(round(axis.real), round(axis.imag))
        if abs(axis - cardinal) < 0.04:
            axis = cardinal
        return cls(text, complex(x, y), axis, height, len(text) * abs(direction * size) * 0.5)

    def local(self, point: complex) -> complex:
        """Express a PDF point along and above this baseline, in font heights."""
        return (point - self.origin) / self.axis / self.size

    def supporting(self, lines: Iterable[Line]) -> Iterator[Line]:
        center = self.width / self.size / 2
        for start, end in lines:
            a, b = self.local(start), self.local(end)
            if abs(a.imag - b.imag) > 0.04 * abs(a - b):
                continue
            if min(a.real, b.real) - 0.1 <= center <= max(a.real, b.real) + 0.1:
                offset = a.imag + (center - a.real) * (b.imag - a.imag) / (b.real - a.real)
                if -0.95 <= offset <= 0.15:
                    yield start, end

    def join(self, previous: str, item: Self, paired: set[Line]) -> Self | None:
        offset = ((item.origin - self.origin) / self.axis).real
        gap = (offset - self.width) / self.size
        if not -0.35 <= gap <= 0.45 or not compatible_size(item.size / self.size, self.text, item.text):
            return None
        separate = _separate_numbers(previous, item.text, gap)
        # A shelf or extension of one dimension cannot establish a second reading.
        if paired and (separate or gap > 0.18) and reading(self.text) and reading(item.text):
            left = set(self.supporting(paired))
            right = set(item.supporting(paired))
            if left and right and left.isdisjoint(right):
                return None
        text = self.text + (' ' if separate else '') + item.text
        return Run(text, self.origin, self.axis, self.size, offset + item.width, item.last_origin or item.origin)

    def separated(self, part: Self, lines: list[Line]) -> bool:
        """A printed rule crossing the gap breaks the link to a smaller offset."""
        end = self.origin + self.width * self.axis
        gap = part.origin - end
        if not gap:
            return False
        for start, stop in lines:
            a, b = (start - end) / gap, (stop - end) / gap
            if a.imag * b.imag < 0 and 0 < (a.real * b.imag - b.real * a.imag) / (b.imag - a.imag) < 1:
                return True
        return False


def positioned_runs(value: str, positions: list, font: dict | None, size: float) -> Iterator[Run]:
    """Split text concatenated by pypdf at explicit text positions, including repeated origins."""
    if '\n' in value or '\r' in value:
        # Only a single text position can own an embedded line break between signed offsets.
        if len(positions) != 1 or len(value) > 160:
            return
        lines = [line.strip() for line in re.split(r'\r\n?|\n', value)]
        if len(lines) not in (2, 3) or not all(re.fullmatch(_SIGNED, line.translate(_SIGNS)) for line in lines[1:]):
            return
        value = ' '.join(lines[:-1]) + '/' + lines[-1]
    parts = [(value, positions[0])]
    if len(positions) > 1:
        if len(positions) == len(value):
            parts = zip(value, positions)
        else:
            stride = 2 if font and font.get('/Encoding') in ('/Identity-H', '/UniGB-UCS2-H') else 1
            lengths = [n // stride if n % stride == 0 else 0 for _, _, n in positions]
            if all(lengths) and sum(lengths) == len(value):
                spans = pairwise(accumulate(lengths, initial=0))
                parts = zip((value[start:end] for start, end in spans), positions)
    for part, (matrix, _, _) in parts:
        if run := Run.from_pdf(part, matrix, size):
            yield run


def resolve_shaft_overprints(selected: dict[Run, str | None]) -> bool:
    """Drop competing readings on the same baseline origin after table cells have been resolved."""
    seen = {}
    incomplete = False
    for item, field in list(selected.items()):
        if field:
            continue
        first = seen.setdefault((item.origin, item.axis), item)
        if first is item:
            continue
        del selected[item]
        if first.text != item.text:
            selected.pop(first, None)
            incomplete = True
    return incomplete


def _nominal(text: str, field: str) -> tuple[int, Decimal] | None:
    """Only plain values may agree by number. Units and deviations require identical text."""
    if len(text) > 160:
        return None
    if field == 'Z-d':
        if not re.fullmatch(_HOLE_VALUE, text):
            return None
        count, diameter = re.findall(_NUMBER, text)
        return int(count), Decimal(diameter.replace(',', '.'))
    match = re.fullmatch(rf'(?:{re.escape(field)}(?:\s*[:：=]\s*|\s+))?({_NUMBER})', text)
    if match:
        return 1, Decimal(match[1].replace(',', '.'))
    return None


def table_value(values: list[Run], field: str) -> tuple[Run | None, bool]:
    """Return one printed cell value and whether competing readings made it ambiguous."""
    if len(values) == 1:
        value, = values
        if reading(value.text, field):
            return value, False
        # Run.join separates adjacent, independently plotted numbers with a space.
        conflict = value.last_origin is not None and re.fullmatch(rf'{_NUMBER}(?:\s+{_NUMBER})+', value.text)
        return None, bool(conflict)

    cell = next((value for value in values if reading(value.text, field)), None)
    if cell is None:
        return None, True
    nominal = _nominal(cell.text, field)
    for other in values:
        if abs(cell.origin - other.origin) > 1e-7:
            return None, True
        if other.text != cell.text and (nominal is None or _nominal(other.text, field) != nominal):
            return None, True
    return cell, False


def stacked_limits(runs: list[Run]) -> Iterator[tuple[Run, Run, Run, Run]]:
    """Only one nominal may own the two aligned signed offsets to its right."""
    signed = [run for run in runs if re.fullmatch(_SIGNED, run.text.translate(_SIGNS))]
    if len(signed) < 2:
        return
    matches = {}
    owners = Counter()
    for base in runs:
        if not reading(base.text):
            continue
        offsets = []
        for part in signed:
            if part.axis != base.axis or not .5 <= part.size / base.size <= .8:
                continue
            delta = base.local(part.origin)
            if -.1 <= delta.real - base.width / base.size <= .25 and -.3 <= delta.imag <= .8:
                offsets.append((delta, part))
        if len(offsets) != 2:
            continue
        (high, upper), (low, lower) = sorted(offsets, key=lambda pair: -pair[0].imag)
        if abs(high.real - low.real) > .05 or abs(upper.size - lower.size) > .05 * base.size:
            continue
        if not (-.3 <= low.imag <= .05 and .3 <= high.imag <= .8):
            continue
        if not .8 <= (high.imag - low.imag) * base.size / upper.size <= 1.3:
            continue
        matches[base] = upper, lower
        owners.update((upper, lower))
    for base, (upper, lower) in matches.items():
        if owners[upper] != 1 or owners[lower] != 1:
            continue
        if any(part.axis == base.axis and part.text.startswith(('/', '／'))
               and abs(offset.local(part.origin) - offset.width / offset.size) <= .45
               for offset in (upper, lower) for part in runs):
            continue
        # A slash represents the upper/lower layout in a single-line draft label.
        text = f'{base.text} {upper.text}/{lower.text}'
        if not reading(text):
            continue
        width = max(base.local(part.origin).real * base.size + part.width for part in (upper, lower))
        merged = Run(text, base.origin, base.axis, base.size, width, lower.origin)
        yield base, upper, lower, merged
