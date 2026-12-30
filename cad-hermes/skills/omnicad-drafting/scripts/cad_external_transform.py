"""从块的组合矩阵提取平面正等比变换，保留局部尺寸。"""

from collections import Counter, defaultdict
from math import atan2, degrees, hypot, isfinite

from ezdxf.math import Matrix44


def planar(matrix: Matrix44) -> tuple[float, float] | None:
    """返回 XY 比例、逆时针角度。拒绝倾斜、镜像、退化和非仿射矩阵。"""
    if not all(map(isfinite, matrix)):
        return None
    a, b, xz, xw = matrix.get_row(0)
    c, d, yz, yw = matrix.get_row(1)
    zx, zy, z, zw = matrix.get_row(2)
    scale = hypot(a, b)
    if not isfinite(scale) or scale <= 0 or z <= 0:
        return None
    if xw or yw or zw or matrix[3, 3] != 1:
        return None
    # 两基向量须同长且正交，并保留正向法线。
    if max(abs(a - d), abs(b + c), abs(xz), abs(yz)) > scale * 1e-10:
        return None
    if max(abs(zx), abs(zy)) > z * 1e-10:
        return None
    angle = round(degrees(atan2(b, a)) % 360, 10) % 360
    quarter = round(angle / 90) * 90
    if abs(angle - quarter) < 1e-9:
        angle = quarter % 360
    return scale, angle


def _ref_transform(doc, path):
    """逐层校验路径末级，防止镜像、非等比缩放在组合时相互抵消。"""
    from cad_external_views import _unclipped

    ref = doc.entitydb.get(path[-1]) if path else None
    if ref is None or ref.dxftype() != 'INSERT' or ref.mcount != 1:
        return None
    if ref.dxf.extrusion != (0, 0, 1) or min(ref.dxf.xscale, ref.dxf.yscale, ref.dxf.zscale) <= 0:
        return None
    return planar(ref.matrix44()) if _unclipped(doc, path[-1:]) else None


def planar_ref(doc, path) -> bool:
    return _ref_transform(doc, path) is not None


def orthogonal_ref(doc, path) -> bool:
    mapping = _ref_transform(doc, path)
    return bool(mapping and mapping[1] % 90 == 0)


def enlargements(doc, inserts: list[dict], eps: float) -> tuple[dict, list, set]:
    """Separate enlarged copies of an existing view from independently drawn details."""
    owners = Counter()
    details = defaultdict(list)
    for item in inserts:
        key = doc.blocks.get(item['name']).block_record_handle
        transform = planar(Matrix44(item['localToModel']))
        if not transform or transform[0] <= 1 + eps:
            owners[key] += 1
            continue
        # 旋转矩阵的单个分量包含角度，比例取基向量长度，消除三角计算尾差。
        scale = float(format(transform[0], '.15g'))
        details[key].append({'insertPath': item['path'], 'scale': scale})
    copies = {key: rows for key, rows in details.items() if owners[key] == 1}
    independent = [row for key, rows in details.items() if not owners[key] for row in rows]
    # 原件归属不唯一时同样排除放大副本，只是不把副本挂到任一原件。
    enlarged = {tuple(row['insertPath']) for key, rows in details.items() if owners[key] for row in rows}
    return copies, independent, enlarged


def projection_paths(matches):
    """仅端视和实配侧视可作来源，前缀只用于逐层变换和承载标注。"""
    paths = {tuple(item['insertPath']) for match in matches if match['projections']
             for item in (match, *match['projections'])}
    return paths, {path[:depth] for path in paths for depth in range(1, len(path) + 1)}
