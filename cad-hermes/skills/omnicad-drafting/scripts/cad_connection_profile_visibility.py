"""Index fully stroked profile edges and closed subpaths in raw PDF coordinates."""

from dataclasses import dataclass, replace
from itertools import pairwise
from math import isfinite

from pypdf import PageObject
from pypdf.errors import PyPdfError
from pypdf.generic import ArrayObject, RectangleObject

from cad_connection_profile_ink import ProfileInk
from cad_pdf_outline_forms import (_IDENTITY, _MAX_STACK, _local_stream, _matrix,
                                   _numbers, _rectangle, flattened_page)
from cad_source_pdf_holes import (_FINISH, _MAX_BYTES, _MAX_OPERATIONS, _MAX_PATHS, _STROKES,
                                  _clip_box, _layer_operations, _painted_paths)
from cad_valve_connection_pdf import _contour_area, _transform


_FILL_ONLY = (b'f', b'F', b'f*')
_FILLS = (*_FILL_ONLY, b'B', b'B*', b'b', b'b*')
_IMAGES = (b'Do', b'INLINE IMAGE')  # Vector Forms have already been expanded.
_SPACES = {b'G': '/DeviceGray', b'RG': '/DeviceRGB', b'K': '/DeviceCMYK'}
_COMPONENTS = {'/DeviceGray': 1, '/DeviceRGB': 3, '/DeviceCMYK': 4}
_LINE_STYLE = {b'w': 'width', b'J': 'cap', b'j': 'join', b'M': 'miter'}
_STATE_STYLE = {'/LW': 'width', '/LC': 'cap', '/LJ': 'join', '/ML': 'miter', '/CA': 'alpha'}


@dataclass
class _Pen:
    space: str = '/DeviceGray'
    masking: bool = False
    width: float = 1
    cap: int = 0
    join: int = 0
    miter: float = 10
    alpha: float = 1

    def color(self, op, args):
        if op == b'CS':
            self.space, = args
            # Device spaces start at black. An unresolved color cannot prove
            # visibility and may itself erase an earlier stroke.
            self.masking = self.space not in _COMPONENTS
            return
        self.space = _SPACES.get(op, self.space)
        if self.space not in _COMPONENTS:
            self.masking = True
            return
        values = _numbers(args, _COMPONENTS[self.space])
        # Round each device component to 8 bits, with half steps rounded up.
        if self.space == '/DeviceCMYK':
            self.masking = max(values) * 255 < 0.5
        else:
            self.masking = min(values) * 255 >= 254.5

    def validate(self):
        if (not 0 <= self.alpha <= 1 or not 0 <= self.width <= 1e9 or not 1 <= self.miter <= 1e9
                or self.cap not in (0, 1, 2) or self.join not in (0, 1, 2)):
            raise ValueError('Invalid profile graphics state')


def _vector_page(page, reader):
    # Keep pypdf's lazy crop-box and resource lookups off the caller's page.
    copy = PageObject(pdf=page.pdf or reader)
    copy.update(page)
    crop, media = copy.cropbox, copy.mediabox
    if not all(map(isfinite, (*crop, *media))):
        raise ValueError('Invalid profile page bounds')
    copy.cropbox = RectangleObject((max(crop.left, media.left), max(crop.bottom, media.bottom),
                                    min(crop.right, media.right), min(crop.top, media.top)))
    contents = copy['/Contents']
    streams = contents if isinstance(contents, ArrayObject) else [contents]
    if len(streams) > _MAX_OPERATIONS:
        raise ValueError('Too many profile streams')
    remaining = _MAX_BYTES
    for ref in streams:
        stream = ref.get_object()
        _local_stream(stream)
        remaining -= len(stream.get_data()) + 1
        if remaining < 0:
            raise ValueError('Profile content exceeds byte budget')
    return flattened_page(copy)


def _visible_operations(page, operations, resources):
    if '/Properties' not in resources:
        yield from operations
        return
    # Pass fills and images through the shared stroke-only layer filter.
    marked = [(op, b'S') if op in _FILL_ONLY or op in _IMAGES else (args, op)
              for args, op in operations]
    for args, op in _layer_operations(page, marked, resources):
        if not isinstance(args, bytes):
            yield args, op
        elif op == b'S':
            yield [], args
        elif args in _FILL_ONLY:
            yield [], b'n'


def _path_operations(operations, paths, styles, ink, clip):
    """Supply one subpath per m/re to the shared paint and clip interpreter."""
    matrix = _IDENTITY
    stack = []
    path = None
    start = 0
    controls = []
    fill_alpha = 1.0
    pen = _Pen()
    clipping = False
    for args, op in operations:
        if clipping and op not in _FINISH:
            raise ValueError('Unfinished profile clip')
        if op == b'q':
            if len(stack) >= _MAX_STACK:
                raise ValueError('Profile graphics stack exceeds budget')
            stack.append((matrix, clip, fill_alpha, replace(pen)))
        elif op == b'Q':
            matrix, clip, fill_alpha, pen = stack.pop()
        elif op == b'cm':
            matrix = _matrix(matrix, args)
        elif op in _SPACES or op in (b'CS', b'SC', b'SCN'):
            pen.color(op, args)
        elif op in _LINE_STYLE:
            setattr(pen, _LINE_STYLE[op], _numbers(args, 1)[0])
            pen.validate()
        elif op == b'gs':
            style = styles[args[0]]
            if style.get('/SMask', '/None') != '/None' or style.get('/BM', '/Normal') != '/Normal':
                raise ValueError('Unsupported profile visibility')
            for key, field in _STATE_STYLE.items():
                if key in style:
                    setattr(pen, field, float(style[key]))
            pen.validate()
            if '/ca' in style:
                fill_alpha = float(style['/ca'])
                if not 0 <= fill_alpha <= 1:
                    raise ValueError('Invalid fill opacity')
        elif op in _IMAGES and fill_alpha > 0:
            # All image samples map to the transformed unit square. Withhold
            # intersecting evidence without decoding an unbounded raster.
            ink.cover([_rectangle(matrix, (0, 0, 1, 1))], [], clip, False)
        elif op == b'Tr' and args[0] >= 4:
            raise ValueError('Text clipping is unsupported')
        elif op in (b'm', b're'):
            if op == b're':
                path = _rectangle(matrix, _numbers(args, 4))
                path.append(path[0])
            else:
                path = [_transform(matrix, _numbers(args, 2))]
            paths.append(path)
        elif op in (b'l', b'h', b'c', b'v', b'y'):
            if path is None:
                raise ValueError('Profile edge without a starting point')
            if op == b'l':
                path.append(_transform(matrix, _numbers(args, 2)))
            elif op == b'h':
                if path[-1] != path[0]:
                    path.append(path[0])
            else:
                # A gap preserves the next line's true start without introducing
                # control polygon edges or a chord through the curve.
                values = _numbers(args, 6 if op == b'c' else 4)
                for offset in range(0, len(values) - 2, 2):
                    controls.append(_transform(matrix, values[offset:offset + 2]))
                path.extend((None, _transform(matrix, values[-2:])))
                continue
        elif op in (b'W', b'W*'):
            if path is None or None in path:
                raise ValueError('Unsupported profile clip')
            clipping = True
        elif op in _FINISH:
            # Apply the fill before yielding this command's own strokes to
            # _painted_paths. A new clipping path takes effect after painting.
            if op in _FILLS and fill_alpha == 1:
                ink.cover(paths[start:], controls, clip, op.endswith(b'*'))
            # Keep the raw paint command for Form geometry extraction. Only
            # the visibility pass excludes white or unresolved strokes.
            ink.masking = pen.masking
            if op in _STROKES and pen.masking and pen.alpha > 0:
                ink.cover_stroke(paths[start:], controls, matrix, clip, pen, op in (b's', b'b', b'b*'))
            if clipping:
                clip = _clip_box(clip, paths[start:])
            start = len(paths)
            controls.clear()
            path = None
            clipping = False
        yield args, op
    if stack or clipping or path is not None:
        raise ValueError('Unbalanced profile stream')


def _point_key(point, clip):
    if point is None:
        return None
    x, y = point
    left, bottom, right, top = clip
    if left <= x <= right and bottom <= y <= top:
        return round(x, 6), round(y, 6)
    return None


def _visible_edges(path, clip, ink):
    if ink.masking or clip[0] >= clip[2] or clip[1] >= clip[3]:
        return
    # Preserve gaps for cropped edges. Joining surviving vertices would
    # manufacture a line across the clipped portion of a profile.
    points = [_point_key(point, clip) for point in path]
    edges = frozenset((a, b) if a < b else (b, a) for a, b in pairwise(points)
                      if a is not None and b is not None and a != b)
    closed = (len(edges) >= 3 and None not in points and path[0] == path[-1]
              and len(edges) == len(points) - 1 and _contour_area(points))
    ink.stroke(edges, closed)


def visible_profile_paths(page, reader) -> tuple[set, set] | None:
    """Return undirected edges and polygon rings, or None on uncertain parsing."""
    try:
        if '/Contents' not in page:
            return set(), set()
        page = _vector_page(page, reader)
        if page is None:
            return None
        stream = page.get_contents()
        if len(stream.get_data()) > _MAX_BYTES:
            return None
        operations = stream.operations
        if len(operations) > _MAX_OPERATIONS or sum(op in (b'm', b're') for _, op in operations) > _MAX_PATHS:
            return None
        resources = page['/Resources'] if '/Resources' in page else {}
        styles = resources['/ExtGState'] if '/ExtGState' in resources else {}
        operations = _visible_operations(page, operations, resources)
        paths = []
        ink = ProfileInk()
        commands = _path_operations(operations, paths, styles, ink, tuple(map(float, page.cropbox)))
        for path, _, clip in _painted_paths(page, commands, paths, styles):
            _visible_edges(path, clip, ink)
        return ink.result()
    except (PyPdfError, OSError, KeyError, IndexError, TypeError, ValueError,
            ArithmeticError, RecursionError, NotImplementedError, AttributeError):
        return None
