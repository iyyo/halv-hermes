"""Read DWG/DXF dimension evidence without changing the supplied drawing or choosing inspection values."""

import argparse
from collections import defaultdict
import hashlib
import json
from math import degrees, isclose, isfinite
import os
from pathlib import Path
import re
import sys
from tempfile import TemporaryDirectory

from ezdxf.document import Drawing
from ezdxf.entities import Dimension
from ezdxf.lldxf.const import DIM_ANGULAR, DIM_ANGULAR_3P, DIM_LINEAR
from ezdxf.math import Matrix44, Vec3
from ezdxf.tools.text import plain_mtext

from cad_precision_callouts import scan_callouts
from cad_precision_source_circle import definition, same_radius, source_circles
from cad_precision_source_linear import source_linear
from cad_precision_title import dwg_titles
from cad_external_views import projection_views, view_matches
from cad_external_model import bind_model_dimensions, frame_inserts_only, model_matches
from cad_valve_connection import connection_geometry, connection_view_matches
from deliver_drawing import read_dwg


# Empty stacked tolerances can survive DWG conversion and confuse the MTEXT reader.
_EMPTY_STACK = re.compile(r'\\S\s*\^\s*;')
_LABEL = re.compile(r'[Ø⌀ΦφR]?\s*([+-]?\d+(?:[.,]\d+)?)\s*°?', re.IGNORECASE)
_ANGLES = {DIM_ANGULAR, DIM_ANGULAR_3P}


def _labels(dim: Dimension) -> list[dict]:
    block = dim.get_geometry_block()
    if block is None:
        return []
    result = []
    for item in block.query('TEXT MTEXT'):
        if item.dxftype() == 'MTEXT':
            text = plain_mtext(_EMPTY_STACK.sub('', item.text)).strip()
        else:
            text = item.plain_text().strip()
        match = _LABEL.fullmatch(text)
        value = float(match[1].replace(',', '.')) if match else None
        result.append({'handle': item.dxf.handle, 'text': text[:160],
                       'value': value if value is not None and isfinite(value) else None})
        if len(result) == 4:
            break
    return result


def _circle_key(center) -> tuple[float, float, float]:
    return tuple(round(float(value), 7) for value in center)


def _circle_evidence(dim: Dimension, circles: dict) -> list[dict]:
    geometry = definition(dim)
    if geometry is None:
        return []
    center, radius, factor = geometry
    return [{'handle': circle.dxf.handle, 'value': circle.dxf.radius * factor}
            for circle in circles.get(_circle_key(center), [])
            if same_radius(circle.dxf.radius, radius)][:8]


def _linear_evidence(dim: Dimension, lines: list) -> dict | None:
    if dim.dimtype != DIM_LINEAR or not all(dim.dxf.hasattr(key) for key in ('defpoint2', 'defpoint3')):
        return None
    axis = Vec3.from_deg_angle(dim.dxf.angle)
    # Both extension origins must lie on finite edges perpendicular to the dimension.
    edges = []
    for point in (dim.dxf.defpoint2, dim.dxf.defpoint3):
        matches = []
        for line in lines:
            start, end = line.dxf.start, line.dxf.end
            delta = end - start
            if delta.magnitude < 1e-9 or abs(delta.dot(axis)) > 1e-8:
                continue
            along = (point - start).dot(delta.normalize())
            if -1e-8 <= along <= delta.magnitude + 1e-8 and start.lerp(end, along / delta.magnitude).distance(point) < 1e-8:
                matches.append(line)
        if len(matches) != 1:
            return None
        edges.append(matches[0])
    return {'handles': [edge.dxf.handle for edge in edges],
            'value': abs((edges[0].dxf.start - edges[1].dxf.start).dot(axis))}


def _dimension(dim: Dimension, path: list[str], circles: dict, lines: list) -> dict:
    angular = dim.dimtype in _ANGLES
    labels = _labels(dim)
    stored = dim.dxf.get('actual_measurement')
    if stored is not None and angular:
        stored = degrees(stored)
    if stored is not None and not isfinite(stored):
        stored = None
    try:
        length = dim.get_measurement()
        measured = length if isinstance(length, (int, float)) and isfinite(length) else None
    except (AttributeError, TypeError, ValueError, ZeroDivisionError):
        measured = None
    style = dim.override()
    factor = 1 if angular else style.get('dimlfac', 1)
    displayed = labels[0]['value'] if len(labels) == 1 else None
    status = '待核'
    if measured is not None and stored is not None and not isclose(measured, stored, rel_tol=1e-9, abs_tol=1e-8):
        status = '原生测量与定义点不符'
    elif displayed is not None and measured is not None and factor > 0:
        expected = measured * factor
        status = '一致' if isclose(displayed, expected, rel_tol=1e-9, abs_tol=1e-8) else '显示值差异'
    return {
        'handle': dim.dxf.handle, 'insertPath': path, 'layer': dim.dxf.layer, 'type': dim.dimtype,
        'unit': '°' if angular else 'drawing', 'definitionMeasurement': measured, 'nativeMeasurement': stored,
        'circles': _circle_evidence(dim, circles), 'linearEdges': _linear_evidence(dim, lines),
        'labels': labels, 'status': status,
        'style': dim.dxf.dimstyle, 'decimals': style.get('dimadec' if angular else 'dimdec'),
        'linearFactor': factor,
    }


def _attach_source(row, key, source, scaled):
    row[key] = source
    if row['status'] == '一致' and tuple(source['insertPath']) in scaled:
        if not isclose(row['labels'][0]['value'], source['value'], rel_tol=1e-9, abs_tol=1e-8):
            row['status'] = '显示值与块内原始尺寸不符'


def precision_review(doc: Drawing, *, sheet=False) -> dict:
    """Compare original block coordinates and labels. Transform metadata stays separate."""
    dimensions = []
    inserts = []
    visited = 0
    incomplete = False

    def visit(space, path: list[str], transform: Matrix44, ancestors: set[str]) -> None:
        nonlocal visited, incomplete
        visited += len(space)
        if visited > 200_000 or len(path) > 12 or len(inserts) >= 500 or len(dimensions) >= 200:
            incomplete = True
            return
        circles = defaultdict(list)
        lines = list(space.query('LINE'))
        if len(lines) > 5000:
            lines = []
            incomplete = True
        for circle in space.query('CIRCLE'):
            circles[_circle_key(circle.dxf.center)].append(circle)
        for item in space:
            if item.dxftype() == 'DIMENSION':
                if len(dimensions) >= 200:
                    incomplete = True
                    return
                dimensions.append(_dimension(item, path, circles, lines))
            elif item.dxftype() == 'INSERT':
                if len(inserts) >= 500 or visited > 200_000:
                    incomplete = True
                    return
                block = item.block()
                name = item.dxf.name
                if block is None or name in ancestors or item.mcount > 1:
                    incomplete = True
                    continue
                matrix = item.matrix44() @ transform
                child = [*path, item.dxf.handle]
                inserts.append({'path': child, 'name': name, 'localToModel': list(matrix)})
                visit(block, child, matrix, ancestors | {name})

    visit(doc.modelspace(), [], Matrix44(), set())
    matches = []
    connection_matches = []
    notes = []
    text = []
    views_incomplete = incomplete
    connection_matches = connection_view_matches(connection_geometry(doc))
    if not incomplete:
        try:
            projections = projection_views(doc, inserts)
            notes, spaces = scan_callouts(doc, inserts, matches=projections[0])
            matches = view_matches(doc, inserts, notes, spaces, projections=projections)
            if sheet:
                from cad_external_free_text import free_text
                text = free_text(doc, spaces, [row for row in matches if not row.get('modelSpace')])
            if not matches and frame_inserts_only(doc):
                matches = model_matches(doc)
        except Exception:
            # 保留独立尺寸复核，失效投影不可作为跨块旋转依据。
            matches = []
            views_incomplete = True
        try:
            scaled = {tuple(item['insertPath']) for match in matches
                      for item in (match, *match['projections'])
                      if item.get('section', match.get('blockTransform', {})).get('scale', 1) != 1}
            radial = source_circles(doc, inserts, dimensions, matches=matches)
            linear = source_linear(doc, inserts, dimensions, matches=matches)
            for row, source in radial:
                _attach_source(row, 'sourceCircle', source, scaled)
            for row, key, source in linear:
                _attach_source(row, key, source, scaled)
            bind_model_dimensions(doc, matches, dimensions)
        except Exception:
            views_incomplete = True
    return {
        'viewMatches': matches,
        'connectionViewMatches': connection_matches,
        'callouts': notes,
        **({'viewText': text} if sheet else {}),
        **({'viewMatchesIncomplete': True} if views_incomplete else {}),
        'units': doc.units, 'dimensions': dimensions, 'inserts': inserts, 'incomplete': incomplete,
        'headerDimdec': doc.header.get('$DIMDEC'),
        'conflictCount': sum(row['status'] not in ('一致', '待核') for row in dimensions),
        'note': '尺寸按所在块的局部坐标核对。PDF originRatio 为左上角起向右、向下的页宽高比例。'
                '同值及跨视图投影仅为候选，须核对图号、版次和位置。差异不得直接用于改图或检验。',
    }


def _stage(source: Path, destination: Path) -> str:
    if source.suffix.lower() != destination.suffix or not source.is_file():
        raise ValueError('请选择对应格式的图纸文件。')
    digest = hashlib.sha256()
    with source.open('rb') as reader, destination.open('xb') as writer:
        while chunk := reader.read(1024 * 1024):
            if writer.tell() + len(chunk) > 128 * 1024 * 1024:
                raise ValueError('读图文件超过 128 MiB，请拆分图纸。')
            digest.update(chunk)
            writer.write(chunk)
    return digest.hexdigest()


_INITIAL_READ = object()


def read_source(path: Path, folder: Path, dwg_reader, expected_digest=_INITIAL_READ) -> tuple[Drawing, str]:
    suffix = path.suffix.lower()
    if suffix not in ('.dwg', '.dxf'):
        raise ValueError('请选择 DWG 或 DXF 图纸。')
    source = folder / ('source' + suffix)
    digest = _stage(path, source)
    if expected_digest is not _INITIAL_READ and digest != expected_digest:
        raise ValueError('原图已换版，请重新读图')
    if suffix == '.dxf':
        from cad_precision_dxf import read_dxf
        return read_dxf(source), digest
    return dwg_reader(os.environ['HALV_CAD_DWGREAD'], source, folder / 'readback.dxf'), digest


def inspect_files(dwg: Path, pdf: Path | None = None) -> dict:
    """Bind evidence to the exact bytes processed, including any explicitly selected PDF."""
    with TemporaryDirectory(prefix='halv-precision-') as temp:
        folder = Path(temp)
        drawing, digest = read_source(dwg, folder, read_dwg)
        report = precision_review(drawing)
        report['sourceSha256'] = digest
        dwg_scan = dwg_titles(drawing)
        incomplete = dwg_scan.incomplete
        report['titleEvidence'] = {'dwg': dwg_scan.rows, 'pdf': []}
        if pdf is not None:
            from cad_pdf_evidence import compatible_reading, pdf_evidence
            from cad_valve_table import valve_dimension_table
            document = folder / 'reference.pdf'
            report['pdfSha256'] = _stage(pdf, document)
            from pypdf import PdfReader
            report['pdfPageSizes'] = [
                {'page': number, 'width': float(page.cropbox.width), 'height': float(page.cropbox.height)}
                for number, page in enumerate(PdfReader(document).pages, start=1)
            ]
            targets = []
            for row in report['dimensions']:
                readings = [row['definitionMeasurement'], row['nativeMeasurement']]
                readings.extend(circle['value'] for circle in row['circles'])
                for key in ('sourceCircle', 'sourceEdges', 'linearEdges'):
                    if row.get(key):
                        readings.append(row[key]['value'])
                # Retain raw values. Include projection noise correction only for PDF lookup.
                numbers = {v for v in readings if v is not None}
                numbers.update(round(v, 9) for v in readings if v is not None and abs(v) >= 1e-9)
                numbers.update(label['value'] for label in row['labels'] if label['value'] is not None)
                targets.append(numbers)
            try:
                candidates, titles = pdf_evidence(document, [value for numbers in targets for value in numbers])
            except Exception:
                incomplete = True
                report['pdfError'] = '无法读取 PDF 文字，请检查文件、页数及文字层。'
            else:
                report['pdfCandidates'] = candidates
                report['titleEvidence']['pdf'] = titles.rows
                report['titleEvidence']['pdfPageText'] = titles.page_text
                table = valve_dimension_table(document)
                if table:
                    report['tableEvidence'] = table
                incomplete = incomplete or titles.incomplete
                for row, numbers in zip(report['dimensions'], targets):
                    row['pdfCandidateIndices'] = [
                        index for index, candidate in enumerate(candidates)
                        if candidate['value'] in numbers and compatible_reading(candidate, row['type'])
                    ]
        if incomplete:
            report['titleEvidence']['incomplete'] = True
        connection = connection_geometry(drawing, report.get('tableEvidence'))
        if connection:
            if pdf is not None:
                from cad_valve_connection_pdf import connection_page_anchor, section_vector_evidence
                anchor = connection_page_anchor(pdf, connection, report.get('tableEvidence', {}).get('page', 1))
                if anchor:
                    connection['pageAnchor'] = anchor
                    section = section_vector_evidence(pdf, connection, anchor, anchor['page'])
                    if section:
                        connection['pdfSectionEvidence'] = section
            report['connectionGeometry'] = connection
            report['connectionViewMatches'] = connection_view_matches(connection)
        try:
            from cad_flange_candidate import confirm_flange_labels, flange_candidate
            candidate = flange_candidate(drawing, report, include_groups=True)
            if candidate:
                report['flangeGroups' if 'additionalGroups' in candidate else 'flangeCandidate'] = candidate
                confirm_flange_labels(drawing, report, candidate)
            elif drawing.units == 4 and report['dimensions']:
                from cad_flange_section_labels import confirm_section_labels
                confirm_section_labels(drawing, report)
            elif not report['dimensions'] and drawing.units in (0, 1):
                from cad_flange_scale import flange_scale
                scale = flange_scale(drawing, report)
                if scale:
                    if 'pdfPageText' in report['titleEvidence']:
                        scale['pdfPageText'] = report['titleEvidence']['pdfPageText']
                    report['flangeScale'] = scale
        except Exception:
            # 可选几何识别失败时保留原有尺寸、图签和投影依据。
            pass
        return report


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('drawing', type=Path, help='DWG 或 DXF 原图')
    parser.add_argument('pdf', nargs='?', type=Path)
    args = parser.parse_args()
    result = json.dumps(inspect_files(args.drawing, args.pdf), ensure_ascii=False, allow_nan=False)
    sys.stdout.buffer.write((result + '\n').encode('utf-8'))
