"""Extract only the stroked Form paths of a connection profile in page coordinates."""

from pypdf import PageObject, PdfReader
from pypdf.errors import PyPdfError

from cad_connection_profile_ink import ProfileInk


def _form_strokes(original, expanded):
    """Mute page strokes but keep their graphics state, including page clips."""
    from cad_source_pdf_holes import _STROKES

    # flattened_page preserves each page operator except Do, which it replaces
    # with a balanced q ... Q block. A page and a Form may draw identical lines.
    source = iter(original)
    depth = 0
    for args, op in expanded:
        if not depth:
            _, root = next(source, (None, None))
            if root != b'Do':
                if root != op:
                    raise ValueError('Unexpected expanded page operator')
                yield ([], b'n') if op in _STROKES else (args, op)
                continue
            if op != b'q':
                raise ValueError('Expected a scoped Form')
        if op == b'q':
            depth += 1
        elif op == b'Q':
            depth -= 1
        yield args, op
    if depth or next(source, None) is not None:
        raise ValueError('Incomplete Form expansion')


def form_paths(page: PageObject, reader: PdfReader | None) -> list[list[list[float]]]:
    """Return complete linear Form strokes, or no evidence on uncertain expansion."""
    # The profile helpers themselves import cad_valve_connection_pdf.
    from cad_connection_profile_visibility import _path_operations, _point_key, _vector_page
    from cad_source_pdf_holes import _painted_paths

    try:
        if '/Contents' not in page or '/Resources' not in page or '/XObject' not in page['/Resources']:
            return []
        flat = _vector_page(page, reader)
        if flat is None:
            return []
        operations = _form_strokes(page.get_contents().operations, flat.get_contents().operations)
        resources = flat['/Resources']
        styles = resources['/ExtGState'] if '/ExtGState' in resources else {}
        paths = []
        # Keep raw path occurrences in order. The whole-page visibility pass
        # checks covering fills and duplicate strokes across page and Form paths.
        commands = _path_operations(operations, paths, styles, ProfileInk(), tuple(map(float, flat.cropbox)))
        result = []
        for path, curves, clip in _painted_paths(flat, commands, paths, styles):
            if curves or len(path) < 2 or clip[0] >= clip[2] or clip[1] >= clip[3]:
                continue
            if all(_point_key(point, clip) is not None for point in path):
                result.append(path)
        return result
    except (PyPdfError, OSError, KeyError, IndexError, TypeError, ValueError,
            ArithmeticError, RecursionError, NotImplementedError, AttributeError):
        return []
