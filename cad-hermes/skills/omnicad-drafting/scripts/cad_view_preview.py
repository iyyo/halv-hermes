"""Read-only comparison of the actual local circles and straight projection edges."""
from io import BytesIO
import json
from math import radians
from pathlib import Path
import sys
from tempfile import TemporaryDirectory

from ezdxf.math import Matrix44
from PIL import Image, ImageDraw, ImageFont

from cad_dwg_precision import precision_review, read_source
from cad_external_detail import polyline_vertices
from cad_external_model import mixed_view, model_groups
from cad_external_leader import spline_points
from cad_external_multileader import MULTI_KINDS, branches
from cad_external_multileader_render import multi_entities
from cad_external_transform import planar
from cad_external_views import EPS, _view
from deliver_drawing import read_dwg


SIZE = 512
INK = '#475569'
MARK = '#c23614'


def _leader_paths(doc, path, handle):
    """Map the verified leader from its owning space into the end view."""
    leader = doc.entitydb[handle]
    transform = Matrix44()
    for ref_handle in reversed(path):
        ref = doc.entitydb[ref_handle]
        if ref.block().block_record_handle == leader.dxf.owner:
            break
        transform = transform @ ref.matrix44()
    else:
        if leader.dxf.owner != doc.modelspace().block_record_handle:
            raise ValueError('详图引线来源与端视图不符')
    transform.inverse()
    if leader.dxftype() in MULTI_KINDS:
        branch, = branches(leader)
        # 各可见线段独立投影，避免把断点两侧重新连起来。
        first = True
        for part in multi_entities(leader, 256, -branch[0].z):
            if part.dxftype() == 'SPLINE':
                vertices = spline_points(part)
            elif part.dxftype() == 'LINE':
                vertices = [part.dxf.start, part.dxf.end]
            else:
                continue
            points = [point.replace(z=branch[0].z) for point in vertices]
            if first:
                points.insert(0, branch[0])
                first = False
            yield list(transform.transform_vertices(points))
        if first:
            raise ValueError('详图多重引线缺少可见分支')
        return
    if leader.dxftype() in ('LWPOLYLINE', 'POLYLINE'):
        vertices = polyline_vertices(leader, EPS)
        if not vertices:
            raise ValueError('详图引线缺少有效的三点直边')
    elif leader.dxf.path_type == 1:
        curve = next((part for part in leader.virtual_entities() if part.dxftype() == 'SPLINE'), None)
        if curve is None:
            raise ValueError('详图曲线引线缺少样条')
        vertices = spline_points(curve)
    else:
        vertices = leader.vertices
    yield list(transform.transform_vertices(vertices))


def _leader_vertices(doc, path, handle):
    vertices, = _leader_paths(doc, path, handle)
    return vertices


def _panel(doc, source, caption, selected, height, leader=None, view=None):
    # 模型空间记录只标识来源，原坐标不经过 INSERT 变换。
    path = source['insertPath']
    if view is not None:
        if tuple(path) != view.path:
            raise ValueError('模型空间视图来源已变化')
        path = ()
    else:
        ref = doc.entitydb[path[-1]]
        view = _view(doc, {'path': path, 'name': ref.dxf.name, 'localToModel': list(Matrix44())})
        if view is None:
            raise ValueError('缺少预览图块')
    # 各栏独立适配尺寸，保留嵌套详图在原图上的朝向。
    transform = Matrix44()
    for handle in path:
        transform = doc.entitydb[handle].matrix44() @ transform
    placement = planar(transform)
    if placement is None:
        raise ValueError('图块比例或方向异常')
    turn = Matrix44.z_rotate(radians(placement[1]))
    if placement[1] and 'axisAngle' not in source:
        caption += f'  {placement[1]:g}°'
    shapes = []
    for circle in view.circles:
        x, y, _ = turn.transform(circle.dxf.center)
        r = circle.dxf.radius
        shapes.append(('circle', [(x-r, y-r), (x+r, y+r)], (circle.dxf.handle, None)))
    for start, end, handle, segment in view.lines:
        if handle == leader:
            continue
        shapes.append(('line', [turn.transform(start), turn.transform(end)], (handle, segment)))
    if leader:
        for vertices in _leader_paths(doc, path, leader):
            shapes.append(('line', list(turn.transform_vertices(vertices)), (leader, None)))
    if not selected.issubset({key for _, _, key in shapes}):
        raise ValueError('定位图元已变化')
    xs = [pt[0] for _, points, _ in shapes for pt in points]
    ys = [pt[1] for _, points, _ in shapes for pt in points]
    center_x = (min(xs) + max(xs)) / 2
    center_y = (min(ys) + max(ys)) / 2
    scale = min((SIZE - 64) / max(max(xs) - min(xs), 1e-9),
                (height - 62) / max(max(ys) - min(ys), 1e-9))

    def pixel(point):
        return SIZE + (point[0] - center_x) * scale * 2, height + 28 - (point[1] - center_y) * scale * 2

    image = Image.new('RGB', (SIZE * 2, height * 2), 'white')
    pen = ImageDraw.Draw(image)
    pen.text((SIZE, 36), caption, font=ImageFont.load_default(size=34), fill=INK, anchor='mm')
    for kind, points, key in sorted(shapes, key=lambda shape: shape[2] in selected):
        color, width = (MARK, 9) if key in selected else (INK, 3)
        if kind == 'circle':
            left, bottom = pixel(points[0])
            right, top = pixel(points[1])
            pen.ellipse((left, top, right, bottom), outline=color, width=width)
        else:
            pen.line([pixel(p) for p in points], fill=color, width=width)
    return image.resize((SIZE, height), Image.Resampling.LANCZOS)


def comparison(doc, match, format_name='DWG'):
    """Show only matched primitives, with a separately fitted extent for each block."""
    face_view = side_view = None
    model = [doc.modelspace().block_record_handle]
    if match.get('modelSpace') or any(side.get('modelSpace') for side in match['projections']):
        direct = mixed_view(doc)
        if not direct:
            raise ValueError('模型空间与图块投影已变化，请重新读图')
        if match['insertPath'] == model:
            face_view = direct
        else:
            side_view = direct
    elif match['insertPath'][:1] == model:
        views = model_groups(doc).get(tuple(match['insertPath']))
        if views is None:
            raise ValueError('模型空间端视或侧视已变化，请重新读图')
        face_view, side_view = views
    detail = match.get('detail')
    height = (1 + len(match['projections']) + int(bool(detail))) * 114
    selected = {(match['circleHandle'], None)}
    for side in match['projections']:
        section = side.get('section', {})
        if 'cutSegment' in section:
            selected.add((section['cutHandle'], section['cutSegment']))
    panels = [_panel(doc, match, format_name + '  ' + match['insertPath'][-1] + '/' + match['circleHandle'],
                     selected, height, detail and detail['leaderHandle'], view=face_view)]
    for side in match['projections']:
        edges = set(zip(side['edgeHandles'], side.get('edgeSegments', [None, None])))
        axis = side['axis'].upper()
        if 'axisAngle' in side:
            axis = f"Local {axis} / Axis {side['axisAngle']:g}°"
        if section := side.get('section'):
            axis = f"SECTION {section['label']}  ({section['scale']:g}x)  {axis}"
            if 'cutSegment' in section:
                axis = f"STEP {section['cutSegment']}  {axis}"
        panels.append(_panel(doc, side, axis + '  ' + side['insertPath'][-1], edges, height,
                             view=side_view if side['insertPath'][:1] == model else None))
    if detail:
        title = f"DETAIL  {detail['label']}  {detail['insertPath'][-1]}  ({detail['scale']:g}x)"
        panels.append(_panel(doc, detail, title, {(detail['circleHandle'], None)}, height))
    result = Image.new('RGB', (len(panels) * SIZE, height), 'white')
    for index, panel in enumerate(panels):
        result.paste(panel, (index * SIZE, 0))
    output = BytesIO()
    result.save(output, format='PNG')
    return output.getvalue()


def preview(dwg: Path, digest: str, expected: dict) -> bytes:
    with TemporaryDirectory(prefix='halv-views-') as temp:
        doc, _ = read_source(dwg, Path(temp), read_dwg, digest)
        if expected not in precision_review(doc)['viewMatches']:
            raise ValueError('投影已变化，请重新读图')
        return comparison(doc, expected, dwg.suffix[1:].upper())


if __name__ == '__main__':
    sys.stdout.buffer.write(preview(Path(sys.argv[1]), sys.argv[2], json.loads(sys.stdin.buffer.read())))
