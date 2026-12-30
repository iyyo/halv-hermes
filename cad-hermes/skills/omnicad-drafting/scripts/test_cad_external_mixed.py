"""直画模型视图与平移块之间的投影、标注归属及气泡回归。"""

from io import BytesIO
import json
import unittest
from xml.etree import ElementTree as ET

from PIL import Image

from cad_dwg_precision import precision_review
from cad_external_sheet import render
from cad_view_preview import comparison
from test_cad_external_model import flange
from test_cad_external_sheet import DIGEST, SVG, payload


def mixed(model_face, axis='x', nested=False, polyline=False):
    doc, pairs = flange(axis)
    model = doc.modelspace()
    hole = next(handle for handle in pairs if doc.entitydb[handle].dxf.radius == 4)
    if polyline:
        for handle in pairs[hole]:
            model.delete_entity(doc.entitydb[handle])
        outline = model.add_lwpolyline([(31, -100), (39, -100), (39, -88), (31, -88)], close=True)
        pairs[hole] = [outline.dxf.handle] * 2
    block = doc.blocks.new('侧视块' if model_face else '端视块')
    for entity in list(model):
        if (entity.dxftype() == 'CIRCLE') != model_face:
            model.move_to_layout(entity, block)
            entity.translate(-70, 20, 0)
    if nested:
        parent = doc.blocks.new('组件')
        child = parent.add_blockref(block.name, (50, 10))
        refs = [model.add_blockref(parent.name, (20, -30)), child]
    else:
        refs = [model.add_blockref(block.name, (70, -20))]
    return doc, pairs, hole, refs


class MixedViewTests(unittest.TestCase):
    def check_pairs(self, doc, pairs, refs, model_face, axis='x', sheet=False):
        report = precision_review(doc, sheet=sheet)
        self.assertFalse(report['incomplete'])
        self.assertFalse(report.get('viewMatchesIncomplete'))
        path = [ref.dxf.handle for ref in refs]
        self.assertEqual([item['path'] for item in report['inserts']], [path[:i + 1] for i in range(len(path))])
        model_path = [doc.modelspace().block_record_handle]
        face_path, side_path = (model_path, path) if model_face else (path, model_path)
        rows = report['viewMatches']
        self.assertCountEqual([row['circleHandle'] for row in rows], pairs)
        for row in rows:
            self.assertEqual(row['insertPath'], face_path)
            self.assertEqual(row['viewName'], '模型空间端视' if model_face else '端视块')
            side, = row['projections']
            self.assertEqual(side['insertPath'], side_path)
            self.assertEqual(side['viewName'], '侧视块' if model_face else '模型空间侧视')
            self.assertEqual(side['axis'], axis)
            self.assertCountEqual(side['edgeHandles'], pairs[row['circleHandle']])
        return report

    def test_both_directions_and_axes(self):
        for model_face in (True, False):
            for axis in ('x', 'y'):
                with self.subTest(model_face=model_face, axis=axis):
                    doc, pairs, _, refs = mixed(model_face, axis)
                    self.check_pairs(doc, pairs, refs, model_face, axis)

    def test_nested_translation_comparison(self):
        for model_face in (True, False):
            with self.subTest(model_face=model_face):
                doc, pairs, hole, refs = mixed(model_face, nested=True)
                rows = self.check_pairs(doc, pairs, refs, model_face)['viewMatches']
                match, = [row for row in rows if row['circleHandle'] == hole]
                with Image.open(BytesIO(comparison(doc, match))) as image:
                    self.assertEqual(image.format, 'PNG')
                    self.assertEqual(image.size, (1024, 228))
                    for left in (0, 512):
                        panel = image.crop((left, 0, left + 512, image.height)).convert('RGB')
                        colors = panel.getcolors(maxcolors=panel.width * panel.height)
                        self.assertTrue(any(r > max(g, b) + 100 for _, (r, g, b) in colors))

    def test_nested_translation_balloons(self):
        for model_face in (True, False):
            with self.subTest(model_face=model_face):
                doc, pairs, _, refs = mixed(model_face, nested=True)
                rows = self.check_pairs(doc, pairs, refs, model_face)['viewMatches']
                data = payload(rows)
                path = '/'.join(rows[0]['insertPath'])
                root = ET.fromstring(render(doc, DIGEST, data))
                section, = root.findall(SVG + 'g[@data-insert]')
                self.assertEqual(section.get('data-insert'), path)
                groups = section.findall(SVG + 'g[@data-source]')
                self.assertCountEqual([group.get('data-source') for group in groups], pairs)
                preview = json.loads(render(doc, DIGEST, {**data, 'format': 'preview'}))
                self.assertCountEqual([(t['id'], t['number']) for t in preview['targets']],
                                      [(item['id'], i) for i, item in enumerate(data['items'], 1)])
                self.assertFalse(any(t.get('issue') for t in preview['targets']))

    def test_model_dimension_conflicts_follow_circle_and_reversed_polyline_edges(self):
        for model_face in (True, False):
            with self.subTest(model_face=model_face):
                doc, pairs, hole, refs = mixed(model_face, nested=True, polyline=True)
                model = doc.modelspace()
                model.add_diameter_dim(center=(35, 0), radius=4, angle=0, text='9').render()
                model.add_linear_dim(base=(35, -111), p1=(39, -94), p2=(31, -94), text='10').render()
                report = self.check_pairs(doc, pairs, refs, model_face, sheet=True)
                self.assertEqual(report['conflictCount'], 2)
                diameter, width = report['dimensions']
                self.assertEqual(diameter['insertPath'], [])
                self.assertEqual(width['insertPath'], [])
                match, = [row for row in report['viewMatches'] if row['circleHandle'] == hole]
                side, = match['projections']
                self.assertEqual(side['edgeSegments'], [4, 2])
                self.assertEqual(diameter['sourceCircle'], {
                    'insertPath': match['insertPath'], 'handle': hole, 'value': 8,
                })
                self.assertEqual(width['sourceEdges'], {
                    'insertPath': side['insertPath'], 'handles': pairs[hole], 'segments': [2, 4], 'value': 8,
                })
                root = ET.fromstring(render(doc, DIGEST, payload([match])))
                texts = [text.text for text in root.findall('.//' + SVG + 'text')]
                self.assertIn('9', texts)
                self.assertNotIn('10', texts)

    def test_same_block_reversed_polyline_conflict_and_model_face_line(self):
        doc, pairs, hole, refs = mixed(True, nested=True, polyline=True)
        doc.modelspace().add_line((-15, 0), (15, 0))
        block = refs[-1].block()
        block.add_linear_dim(base=(-35, -91), p1=(-31, -74), p2=(-39, -74), text='10').render()
        report = self.check_pairs(doc, pairs, refs, True)
        dimension, = report['dimensions']
        self.assertEqual(report['conflictCount'], 1)
        self.assertEqual(dimension['sourceEdges'], {
            'insertPath': [r.dxf.handle for r in refs], 'handles': pairs[hole],
            'segments': [2, 4], 'value': 8,
        })

    def test_frame_with_nested_logo_preserves_direct_pair(self):
        doc, pairs = flange()
        model = doc.modelspace()
        border = doc.blocks.new('SHEET_BORDER')
        border.add_lwpolyline([(-180, -150), (180, -150), (180, 120), (-180, 120)], close=True)
        logo = doc.blocks.new('LOGO')
        for radius in (45, 28):
            logo.add_circle((0, 0), radius)
        border.add_blockref('LOGO', (100, 60))
        model.add_blockref('SHEET_BORDER', (0, 0))
        report = precision_review(doc, sheet=True)
        self.assertFalse(report.get('viewMatchesIncomplete'))
        rows = report['viewMatches']
        self.assertCountEqual([m['circleHandle'] for m in rows], pairs.keys())
        for row in rows:
            self.assertEqual(row['insertPath'], [model.block_record_handle])
            self.assertEqual(row['projections'][0]['insertPath'], row['insertPath'])
        self.assertTrue(comparison(doc, rows[0]))
        self.assertTrue(render(doc, DIGEST, payload(rows)))

    def test_duplicate_insert_invalidates_previous_evidence(self):
        for model_face in (True, False):
            with self.subTest(model_face=model_face):
                doc, pairs, _, refs = mixed(model_face)
                data = payload(self.check_pairs(doc, pairs, refs, model_face)['viewMatches'])
                ref, = refs
                doc.modelspace().add_blockref(ref.dxf.name, ref.dxf.insert)
                self.assertEqual(precision_review(doc)['viewMatches'], [])
                with self.assertRaises(ValueError):
                    render(doc, DIGEST, data)

    def test_hidden_scaled_or_rotated_insert_at_either_level(self):
        for model_face in (True, False):
            for level in (0, 1):
                for change in ({'invisible': 1}, {'xscale': 2, 'yscale': 2}, {'rotation': 90}):
                    with self.subTest(model_face=model_face, level=level, change=change):
                        doc, _, _, refs = mixed(model_face, nested=True)
                        refs[level].update_dxf_attribs(change)
                        # 反向调整块内几何保持模型投影重合，避免因错位而碰巧通过拒绝测试。
                        if 'invisible' not in change:
                            transform = refs[1].matrix44() @ refs[0].matrix44()
                            transform.inverse()
                            for entity in refs[1].block():
                                entity.translate(70, -20, 0)
                                entity.transform(transform)
                        self.assertEqual(precision_review(doc)['viewMatches'], [])


if __name__ == '__main__':
    unittest.main()
