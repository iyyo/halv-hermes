"""Inline simple vector Form invocations for the path-only PDF readers."""

from math import isfinite

from pypdf import PageObject
from pypdf.errors import PyPdfError
from pypdf.generic import (ArrayObject, ContentStream, DecodedStreamObject, DictionaryObject,
                           FloatObject, NameObject, StreamObject)

from cad_source_pdf_holes import _MAX_BYTES, _MAX_OPERATIONS, _MAX_PATHS, _clip_box
from cad_valve_connection_pdf import _multiply, _transform


_IDENTITY = (1, 0, 0, 1, 0, 0)
_MAX_DEPTH = 8
_MAX_FORMS = 256
_MAX_STACK = 128
_FINISH = {b'n', b'S', b's', b'f', b'F', b'f*', b'B', b'B*', b'b', b'b*'}
_DRAW = {b'm': 2, b'l': 2, b'c': 6, b'v': 4, b'y': 4, b'h': 0, b're': 4}
_STYLE = {b'w', b'J', b'j', b'M', b'd', b'ri', b'i', b'G', b'g', b'RG', b'rg', b'K', b'k',
          b'SC', b'sc', b'SCN', b'scn'}
_DEVICES = {'/DeviceGray', '/DeviceRGB', '/DeviceCMYK'}


def _numbers(values, count: int) -> tuple:
    if len(values) != count or not all(isinstance(x, (int, float)) and isfinite(x) and abs(x) <= 1e9
                                       for x in values):
        raise ValueError('Invalid PDF coordinates')
    return tuple(map(float, values))


def _matrix(parent: tuple, values) -> tuple:
    matrix = _numbers(_multiply(parent, _numbers(values, 6)), 6)
    a, b, c, d, _, _ = matrix
    if a * d == b * c:
        raise ValueError('Singular matrix')
    return matrix


def _rectangle(matrix: tuple, args) -> list:
    x, y, w, h = _numbers(args, 4)
    return [_transform(matrix, p) for p in ((x, y), (x + w, y), (x + w, y + h), (x, y + h))]


def _check_clip(path: list | None) -> None:
    # The downstream readers intersect axis-aligned rectangles in page space.
    if not path or not _clip_box((-1e30, -1e30, 1e30, 1e30), [path]):
        raise ValueError('Unsupported clipping path')


def _path(path: list | None, matrix: tuple, op: bytes, args) -> list | None:
    """Track only a potential clip rectangle. None denotes a complex active path."""
    values = _numbers(args, _DRAW[op])
    if path == [] and op not in (b'm', b're'):
        raise ValueError('Missing start of path')
    if path is None or op == b'h':
        return path
    if op == b're' and not path:
        return _rectangle(matrix, values)
    if (op == b'm' and not path) or (op == b'l' and len(path) < 5):
        path.append(_transform(matrix, values))
        return path
    return None


def _local_stream(stream) -> None:
    if not isinstance(stream, StreamObject) or any(key in stream for key in ('/F', '/FFilter', '/FDecodeParms')):
        raise ValueError('Expected a self-contained stream')
    if '/Filter' in stream:
        filters = stream['/Filter']
        for name in filters if isinstance(filters, ArrayObject) else [filters]:
            if name not in ('/FlateDecode', '/ASCII85Decode', '/ASCIIHexDecode', '/RunLengthDecode', '/LZWDecode'):
                raise ValueError('Unsupported content filter')


def _object(resources: dict, args) -> StreamObject:
    if len(args) != 1 or not isinstance(args[0], NameObject):
        raise ValueError('Invalid XObject name')
    obj = resources['/XObject'][args[0]]
    if not isinstance(obj, StreamObject) or obj.get('/Subtype') not in ('/Form', '/Image'):
        raise ValueError('Unsupported XObject')
    return obj


class _Expansion:
    def __init__(self, page: PageObject):
        self.page = page
        self.active = set()
        self.remaining = _MAX_BYTES
        self.remaining_ops = _MAX_OPERATIONS
        self.calls = 0
        self.operations = []
        self.states = DictionaryObject()
        self.names = {}

    def read(self, stream: ContentStream) -> list:
        # Charge repeated invocations as well as distinct stream objects.
        self.remaining -= len(stream.get_data())
        if self.remaining < 0:
            raise ValueError('Expanded content exceeds byte budget')
        operations = stream.operations
        self.remaining_ops -= len(operations)
        if self.remaining_ops < 0:
            raise ValueError('Too many operations')
        return operations

    def state(self, resources, args, opacity):
        # Scope aliases by dictionary, since adjacent Forms can both use /GS1.
        states = resources['/ExtGState']
        name, = args
        style = states[name]
        if (not isinstance(style, DictionaryObject)
                or style.get('/SMask', '/None') != '/None' or style.get('/BM', '/Normal') != '/Normal'
                or any(key in style for key in ('/TR', '/TR2', '/Font'))):
            raise ValueError('Unsupported graphics state')
        key = (id(states), name)
        if key not in self.names:
            alias = NameObject(f'/OutlineGS{len(self.names)}')
            self.names[key] = alias
            self.states[alias] = DictionaryObject(style)
        alphas = tuple(float(style[k]) if k in style else old
                       for k, old in zip(('/CA', '/ca'), opacity))
        return [self.names[key]], alphas

    def form(self, obj, inherited, parent, opacity):
        self.calls += 1
        if self.calls > _MAX_FORMS or len(self.active) >= _MAX_DEPTH or id(obj) in self.active:
            raise ValueError('Repeated or recursive Form exceeds budget')
        if obj.get('/Subtype') != '/Form' or any(k in obj for k in ('/Ref', '/OC', '/Group', '/OPI', '/PS')):
            raise ValueError('Unsupported Form visibility or external reference')
        _local_stream(obj)
        matrix = _numbers(obj['/Matrix'] if '/Matrix' in obj else _IDENTITY, 6)
        current = _matrix(parent, matrix)
        left, bottom, right, top = _numbers(obj['/BBox'], 4)
        if right <= left or top <= bottom:
            raise ValueError('Empty Form box')
        rect = (left, bottom, right - left, top - bottom)
        _check_clip(_rectangle(current, rect))
        resources = obj['/Resources'] if '/Resources' in obj else inherited
        self.active.add(id(obj))
        self.remaining_ops -= 5  # Six wrapper operations replace one Do.
        self.operations.extend([([], b'q'), (list(map(FloatObject, matrix)), b'cm'),
                                (list(map(FloatObject, rect)), b're'), ([], b'W'), ([], b'n')])
        self.walk(self.read(ContentStream(obj, self.page.pdf)), resources, current, opacity)
        self.operations.append(([], b'Q'))
        self.active.remove(id(obj))

    def walk(self, operations, resources, matrix=_IDENTITY, opacity=(1, 1)):
        stack = []
        path = []
        clipping = False
        for args, op in operations:
            if clipping and op not in _FINISH:
                raise ValueError('Unfinished clip')
            if op == b'Do':
                if path != []:
                    raise ValueError('Form inside a path')
                self.form(_object(resources, args), resources, matrix, opacity)
                continue
            if op == b'q':
                if len(stack) >= _MAX_STACK:
                    raise ValueError('Graphics stack exceeds budget')
                stack.append((matrix, opacity))
            elif op == b'Q':
                matrix, opacity = stack.pop()
            elif op == b'cm':
                matrix = _matrix(matrix, args)
            elif op == b'gs':
                args, opacity = self.state(resources, args, opacity)
            elif op in _DRAW:
                path = _path(path, matrix, op, args)
            elif op in (b'W', b'W*'):
                _check_clip(path)
                clipping = True
            elif op in _FINISH:
                stroke, fill = opacity
                if (op not in (b'n', b'f', b'f*', b'F') and not 0 < stroke <= 1
                        or op not in (b'n', b'S', b's') and not 0 < fill <= 1):
                    raise ValueError('Invisible paint')
                path = []
                clipping = False
            elif op in (b'CS', b'cs'):
                if args[0] not in _DEVICES:
                    raise ValueError('Unsupported color space')
            elif op not in _STYLE or (op in (b'SCN', b'scn') and isinstance(args[-1], NameObject)):
                raise ValueError('Unsupported operator or marked content')
            self.operations.append((args, op))
        if stack or path != [] or clipping:
            raise ValueError('Unbalanced content stream')

    def result(self) -> PageObject:
        if sum(op in (b'm', b're') for _, op in self.operations) > _MAX_PATHS:
            raise ValueError('Expanded geometry exceeds budget')
        content = ContentStream(None, self.page.pdf)
        content.operations = self.operations
        data = content.get_data()
        if len(data) > _MAX_BYTES:
            raise ValueError('Serialized page exceeds byte budget')
        stream = DecodedStreamObject()
        stream.set_data(data)
        result = PageObject(pdf=self.page.pdf)
        result.update(self.page)
        result[NameObject('/Contents')] = stream
        result[NameObject('/Resources')] = DictionaryObject({NameObject('/ExtGState'): self.states})
        return result


def flattened_page(page: PageObject) -> PageObject | None:
    """Return an isolated vector page, the original when unused, or None on uncertain evidence."""
    try:
        if '/Contents' not in page:
            return page
        contents = page['/Contents']
        for stream in contents if isinstance(contents, ArrayObject) else [contents]:
            _local_stream(stream.get_object())
        expansion = _Expansion(page)
        operations = expansion.read(page.get_contents())
        resources = page['/Resources'] if '/Resources' in page else {}
        if not any(op == b'Do' and _object(resources, args)['/Subtype'] == '/Form'
                   for args, op in operations):
            return page
        expansion.walk(operations, resources)
        return expansion.result()
    except (PyPdfError, KeyError, IndexError, TypeError, ValueError, OverflowError, RecursionError, NotImplementedError):
        return None
