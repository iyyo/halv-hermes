"""纯模型空间并排同规格法兰：端侧视、尺寸和气泡须属于同一外圆。"""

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


def groups(axis='x'):
    doc, first = flange(axis)
    model = doc.modelspace()
    shift = (150, 0, 0) if axis == 'x' else (0, 150, 0)
    copies = {}
    # 反序加入第二组，避免把实体遍历顺序当作端侧视对应关系。
    for entity in reversed(list(model)):
        clone = entity.copy()
        clone.translate(*shift)
        model.add_entity(clone)
        copies[entity.dxf.handle] = clone.dxf.handle
    second = {copies[circle]: [copies[edge] for edge in edges] for circle, edges in first.items()}
    return doc, (first, second)


def circle(doc, pairs, radius):
    handle, = [key for key in pairs if doc.entitydb[key].dxf.radius == radius]
    return handle


def group_path(doc, pairs):
    return [doc.modelspace().block_record_handle, circle(doc, pairs, 45)]


class ModelGroupTests(unittest.TestCase):
    def check_groups(self, doc, pair_sets, axis='x'):
        report = precision_review(doc, sheet=True)
        self.assertFalse(report['incomplete'])
        self.assertFalse(report.get('viewMatchesIncomplete'))
        self.assertEqual(report['inserts'], [])
        self.assertFalse(list(doc.modelspace().query('INSERT')))
        rows = report['viewMatches']
        self.assertCountEqual([row['circleHandle'] for row in rows], [h for pairs in pair_sets for h in pairs])
        by_handle = {row['circleHandle']: row for row in rows}
        for pairs in pair_sets:
            path = group_path(doc, pairs)
            for handle, edges in pairs.items():
                row = by_handle[handle]
                self.assertEqual(row['insertPath'], path)
                self.assertEqual(row['viewName'], '模型空间端视 · ' + path[-1])
                self.assertEqual(row['diameter'], doc.entitydb[handle].dxf.radius * 2)
                side, = row['projections']
                self.assertEqual(side['axis'], axis)
                self.assertEqual(side['insertPath'], path)
                self.assertEqual(side['viewName'], '模型空间侧视 · ' + path[-1])
                self.assertCountEqual(side['edgeHandles'], edges)
        return report, by_handle

    def test_equal_flanges_along_either_axis_and_single_group_compatibility(self):
        for axis in ('x', 'y'):
            with self.subTest(axis=axis):
                doc, pair_sets = groups(axis)
                self.check_groups(doc, pair_sets, axis)
                first, second = pair_sets
                for handle, edges in second.items():
                    for key in (handle, *edges):
                        doc.modelspace().delete_entity(doc.entitydb[key])
                rows = precision_review(doc)['viewMatches']
                self.assertCountEqual([row['circleHandle'] for row in rows], first)
                for row in rows:
                    side, = row['projections']
                    self.assertEqual(row['insertPath'], [doc.modelspace().block_record_handle])
                    self.assertEqual(side['insertPath'], row['insertPath'])
                    self.assertEqual(row['viewName'], '模型空间端视')
                    self.assertEqual(side['viewName'], '模型空间侧视')

    def test_comparison_fits_only_the_selected_group(self):
        for axis in ('x', 'y'):
            with self.subTest(axis=axis):
                doc, pair_sets = groups(axis)
                _, rows = self.check_groups(doc, pair_sets, axis)
                single, _ = flange(axis)
                reference, = [r for r in precision_review(single)['viewMatches'] if r['diameter'] == 8]
                with Image.open(BytesIO(comparison(single, reference))) as image:
                    # 除去含句柄的标题，两栏应与单组独立适配的几何完全一致。
                    region = (0, 40, image.width, image.height)
                    expected = image.crop(region).tobytes()
                for pairs in pair_sets:
                    match = rows[circle(doc, pairs, 4)]
                    with Image.open(BytesIO(comparison(doc, match))) as image:
                        self.assertEqual(image.size, (1024, 228))
                        self.assertTrue(image.crop(region).tobytes() == expected)

    def test_interleaved_sheet_items_keep_group_geometry_and_numbers(self):
        doc, pair_sets = groups()
        _, rows = self.check_groups(doc, pair_sets)
        data = payload([rows[h] for pair in zip(*pair_sets) for h in pair])
        expected = {item['id']: i for i, item in enumerate(data['items'], 1)}
        root = ET.fromstring(render(doc, DIGEST, data))
        sections = root.findall(SVG + 'g[@data-insert]')
        self.assertEqual(len(sections), 2)
        by_path = {section.attrib['data-insert']: section for section in sections}
        for pairs in pair_sets:
            path = '/'.join(group_path(doc, pairs))
            section = by_path[path]
            circles = section.findall('.//' + SVG + 'circle[@data-handle]')
            self.assertCountEqual([c.attrib['data-handle'] for c in circles], pairs)
            bubbles = section.findall(SVG + 'g[@data-source]')
            self.assertCountEqual([g.attrib['data-source'] for g in bubbles], pairs)
            for bubble in bubbles:
                key = path + '/' + bubble.attrib['data-source']
                self.assertEqual(int(bubble.find(SVG + 'text').text), expected[key])
        preview = json.loads(render(doc, DIGEST, {**data, 'format': 'preview'}))
        self.assertCountEqual([(t['id'], t['number']) for t in preview['targets']], expected.items())
        self.assertFalse(any(t.get('issue') for t in preview['targets']))

    def test_reversed_dimensions_and_conflicts_belong_to_local_group(self):
        doc, pair_sets = groups()
        model = doc.modelspace()
        evidence = []
        for i, pairs in enumerate(pair_sets):
            hole = circle(doc, pairs, 4)
            x = doc.entitydb[hole].dxf.center.x
            for handle in pairs[hole]:
                model.delete_entity(doc.entitydb[handle])
            points = [(x - 4, -100), (x + 4, -100), (x + 4, -88), (x - 4, -88)]
            outline = model.add_lwpolyline(points, close=True)
            pairs[hole] = [outline.dxf.handle] * 2
            diameter = model.add_diameter_dim(center=(x, 0), radius=4, angle=0, text=str(9 + i))
            width = model.add_linear_dim(base=(x, -111), p1=(x + 4, -94), p2=(x - 4, -94), text=str(11 + i))
            diameter.render()
            width.render()
            evidence.append((diameter.dimension.dxf.handle, width.dimension.dxf.handle))
        report, rows = self.check_groups(doc, pair_sets)
        self.assertEqual(report['conflictCount'], 4)
        dims = {row['handle']: row for row in report['dimensions']}
        for pairs, (diameter, width) in zip(pair_sets, evidence):
            path = group_path(doc, pairs)
            hole = circle(doc, pairs, 4)
            self.assertEqual(dims[diameter]['insertPath'], [])
            self.assertEqual(dims[width]['insertPath'], [])
            self.assertEqual(dims[diameter]['sourceCircle'], {'insertPath': path, 'handle': hole, 'value': 8})
            self.assertEqual(dims[width]['sourceEdges'], {
                'insertPath': path, 'handles': pairs[hole], 'segments': [2, 4], 'value': 8,
            })
            self.assertEqual(rows[hole]['projections'][0]['edgeSegments'], [4, 2])
        holes = [rows[circle(doc, pairs, 4)] for pairs in pair_sets]
        root = ET.fromstring(render(doc, DIGEST, payload(holes)))
        for i, pairs in enumerate(pair_sets):
            path = '/'.join(group_path(doc, pairs))
            section = root.find(SVG + f'g[@data-insert="{path}"]')
            texts = {t.text for t in section.findall('.//' + SVG + 'text')}
            self.assertEqual(texts & {'9', '10', '11', '12'}, {str(9 + i)})

    def test_lost_angle_needs_both_witness_lines_and_symmetric_dimension_break(self):
        doc, pairs = groups('y')
        model = doc.modelspace()
        dim = model.add_linear_dim(base=(51, -35), p1=(0, -39), p2=(0, -31), angle=90,
                                   override={'dimtxt': 2.5, 'dimasz': 2.5})
        dim.render()
        dim.dimension.dxf.discard('angle')
        dim.dimension.dxf.actual_measurement = 8

        def read():
            row, = precision_review(doc)['dimensions']
            self.assertEqual(row['definitionMeasurement'], 0)
            self.assertEqual(row['status'], '原生测量与定义点不符')
            return row.get('sourceCircle')

        self.assertEqual(read(), {'handle': circle(doc, pairs[0], 4), 'value': 8,
                                  'insertPath': group_path(doc, pairs[0])})
        block = dim.dimension.get_geometry_block()
        lines = list(block.query('LINE'))
        self.assertEqual(len(lines), 4)
        for line in lines:
            original = line.dxf.end
            line.dxf.end = original + (0, 0.1, 0)
            self.assertIsNone(read())
            line.dxf.end = original
        dim.dimension.dxf.angle = 0
        self.assertIsNone(read())

    def test_dimension_spanning_two_profiles_cannot_bind_to_either_group(self):
        doc, pair_sets = groups()
        # 两个定义点分别落在不同侧视孔边，显示值却与两组孔径相同。
        doc.modelspace().add_linear_dim(base=(110, -111), p1=(39, -94), p2=(181, -94), text='8').render()
        report, _ = self.check_groups(doc, pair_sets)
        width, = report['dimensions']
        self.assertEqual(report['conflictCount'], 1)
        self.assertNotIn('sourceCircle', width)
        for pairs in pair_sets:
            self.assertNotEqual(width.get('sourceEdges', {}).get('insertPath'), group_path(doc, pairs))

    def test_same_diameter_cannot_authorize_another_groups_projection(self):
        doc, pair_sets = groups()
        _, rows = self.check_groups(doc, pair_sets)
        first, second = [rows[circle(doc, pairs, 4)] for pairs in pair_sets]
        foreign, = second['projections']
        for forged in (foreign, {**foreign, 'insertPath': first['insertPath'],
                                 'viewName': first['projections'][0]['viewName']}):
            with self.subTest(path=forged['insertPath']):
                data = payload([{**first, 'projections': [forged]}])
                with self.assertRaises(ValueError):
                    render(doc, DIGEST, data)

    def test_duplicate_or_missing_evidence_never_borrows_the_other_group(self):
        for problem in ('circle', 'edge', 'missing'):
            with self.subTest(problem=problem):
                doc, pair_sets = groups()
                _, rows = self.check_groups(doc, pair_sets)
                first, second = pair_sets
                hole = circle(doc, first, 4)
                data = payload([rows[hole]])
                model = doc.modelspace()
                edge = doc.entitydb[first[hole][0]]
                if problem == 'circle':
                    model.add_circle((35, 12), 4)
                elif problem == 'edge':
                    model.add_line(edge.dxf.start, edge.dxf.end)
                else:
                    model.delete_entity(edge)
                matches = precision_review(doc)['viewMatches']
                handles = {row['circleHandle'] for row in matches}
                self.assertNotIn(hole, handles)
                self.assertTrue(set(second).issubset(handles))
                for row in matches:
                    handle = row['circleHandle']
                    owner = first if handle in first else second
                    self.assertEqual(row['insertPath'], group_path(doc, owner))
                    side, = row['projections']
                    self.assertCountEqual(side['edgeHandles'], owner[handle])
                with self.assertRaises(ValueError):
                    render(doc, DIGEST, data)


if __name__ == '__main__':
    unittest.main()
