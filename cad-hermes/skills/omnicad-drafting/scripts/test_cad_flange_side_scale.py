"""从 Texas 产品图的侧视轮廓、箭头和文字分别验证只读英寸证据。"""

import os
from unittest.mock import patch

from ezdxf.math import BoundingBox, Matrix44

import cad_dwg_precision as precision
from test_cad_flange_scale import READER, TexasFixture, geometry


def side_entities(doc):
    center = geometry(doc)[0].dxf.center
    profiles = []
    labels = {}
    for ref in doc.modelspace().query('INSERT'):
        origin = ref.dxf.insert
        if abs(origin.x - center.x) > 1e-7 or origin.y >= center.y:
            continue
        block = ref.block()
        if len(block.query('LINE')) == len(block):
            profiles.append(ref)
            continue
        texts = {text.dxf.text: text for text in block.query('TEXT')}
        number, = [text for value, text in texts.items() if value.replace('.', '', 1).isdigit()]
        tips = [ref.matrix44().transform(s.dxf.vtx1) for s in block.query('SOLID')]
        if '%%c' in texts:
            key = 'faceDiameter'
        else:
            key = 'faceHeight' if min(p.y for p in tips) < origin.y - 1e-7 else 'thickness'
        labels[key] = ref, number, texts, tips
    return profiles, labels


def profile_points(ref):
    matrix = ref.matrix44()
    return [matrix.transform(point) for line in ref.block().query('LINE')
            for point in (line.dxf.start, line.dxf.end)]


class FlangeSideScaleTests(TexasFixture):
    def assert_side(self, doc, report, scale, *, end_scale=0.8):
        self.assert_scale(doc, report, end_scale)
        side = report['flangeScale'].get('side')
        self.assertIsNotNone(side, '缺少侧视英寸证据')
        self.assertEqual(set(side), {'scale', 'profileHandles', 'thickness', 'faceDiameter', 'faceHeight'})
        self.assertAlmostEqual(side['scale'], scale)
        profiles, labels = side_entities(doc)
        self.assertEqual(len(profiles), 3)
        self.assertCountEqual(side['profileHandles'], [ref.dxf.handle for ref in profiles])
        self.assertEqual(set(labels), {'thickness', 'faceDiameter', 'faceHeight'})

        # 两侧矩形的高度是本体厚度，中间轮廓最低的水平边是突面。
        middle, = [ref for ref in profiles if len(ref.block()) == 8]
        base = middle.dxf.insert.y
        points = profile_points(middle)
        bottom = min(p.y for p in points)
        face = [p.x for p in points if abs(p.y - bottom) < 1e-7]
        raw = dict(faceDiameter=max(face) - min(face), faceHeight=base - bottom,
                   thickness=max(p.y for p in points) - base)
        for ref in profiles:
            if ref is not middle:
                ys = [p.y for p in profile_points(ref)]
                self.assertAlmostEqual(min(ys), base)
                self.assertAlmostEqual(max(ys) - min(ys), raw['thickness'])
        for key, (ref, number, texts, tips) in labels.items():
            self.assertIn('"', texts)
            a, b = tips
            self.assertAlmostEqual(a.distance(b), raw[key])
            reading = side[key]
            self.assertEqual(set(reading), {'raw', 'value', 'insertHandle', 'textHandle', 'decimals'})
            self.assertEqual(reading['insertHandle'], ref.dxf.handle)
            self.assertEqual(reading['textHandle'], number.dxf.handle)
            self.assertAlmostEqual(reading['raw'], raw[key], delta=1e-7)
            self.assertEqual(reading['value'], float(number.dxf.text))
            self.assertEqual(reading['decimals'], len(number.dxf.text.partition('.')[2]))
            # DWG 回读的突面高度为 0.049999999249…，在图面坐标上容纳转换误差。
            error = abs(raw[key] - scale * reading['value'])
            self.assertLessEqual(error, scale * 0.5 * 10 ** -reading['decimals'] + 1e-7)
        return side

    def assert_end_only(self, doc):
        report = self.inspect(doc)
        self.assert_scale(doc, report, 0.8)
        self.assertNotIn('side', report['flangeScale'])

    def test_renamed_product_keeps_measured_and_printed_height(self):
        with patch.dict(os.environ, HALV_CAD_DWGREAD=READER):
            report = precision.inspect_files(self.source)
        side = self.assert_side(self.document(), report, 0.8)
        self.assertEqual(side['faceDiameter']['value'], 1.38)
        self.assertEqual(side['thickness']['value'], 0.38)
        height = side['faceHeight']
        self.assertAlmostEqual(height['raw'], 0.05)
        self.assertAlmostEqual(height['raw'] / side['scale'], 0.0625)
        self.assertEqual(height['value'], 0.063)
        self.assertEqual(height['decimals'], 3)

    def test_changed_handles_and_model_scale(self):
        doc = self.document()
        profiles, labels = side_entities(doc)
        for entity in profiles + [e for ref, number, _, _ in labels.values() for e in (ref, number)]:
            self.assertTrue(doc.entitydb.reset_handle(entity, doc.entitydb.next_handle()))
        for entity in doc.modelspace():
            entity.transform(Matrix44.scale(0.75))
        self.assert_side(doc, self.inspect(doc), 0.6, end_scale=0.6)

    def half_size_side(self, doc, skip=None):
        profiles, labels = side_entities(doc)
        refs = profiles + [ref for ref, _, _, _ in labels.values()]
        self.assertEqual(len(refs), 6)
        origin = profiles[0].dxf.insert
        bounds = BoundingBox(p for ref in profiles for p in profile_points(ref))
        bounds.grow(1e-7)
        edges = [line for line in doc.modelspace().query('LINE')
                 if bounds.inside(line.dxf.start) and bounds.inside(line.dxf.end)]
        self.assertEqual(len(edges), 24)
        transform = Matrix44.chain(Matrix44.translate(*(-origin)), Matrix44.scale(0.5),
                                   Matrix44.translate(*origin))
        omitted = {'轮廓': profiles[0], '标注': labels['thickness'][0],
                   '模型边': min(edges, key=lambda e: e.dxf.start.x + e.dxf.end.x)}.get(skip)
        for entity in refs + edges:
            if entity is not omitted:
                entity.transform(transform)
        for ref in refs:
            self.assertTrue(ref.dxf.insert.isclose(origin))
            self.assertAlmostEqual(ref.dxf.xscale, 0.8 if ref is omitted else 0.4)

    def test_independent_side_scale_about_its_own_origin(self):
        doc = self.document()
        self.half_size_side(doc)
        side = self.assert_side(doc, self.inspect(doc), 0.4, end_scale=0.8)
        self.assertAlmostEqual(side['thickness']['raw'], 0.152)
        self.assertAlmostEqual(side['faceDiameter']['raw'], 0.552)
        self.assertAlmostEqual(side['faceHeight']['raw'], 0.025)
        self.assertAlmostEqual(side['faceHeight']['raw'] / side['scale'], 0.0625)
        self.assertEqual(side['faceHeight']['value'], 0.063)

    def test_reject_mixed_side_scales_only(self):
        for skip in ('轮廓', '标注', '模型边'):
            with self.subTest(unscaled=skip):
                doc = self.document()
                self.half_size_side(doc, skip)
                self.assert_end_only(doc)

    def test_height_precision_including_trailing_zero(self):
        for value in ('0.0625', '0.06', '0.0630', '0.064'):
            with self.subTest(value=value):
                doc = self.document()
                side_entities(doc)[1]['faceHeight'][1].dxf.text = value
                if value in ('0.0625', '0.06'):
                    self.assert_side(doc, self.inspect(doc), 0.8)
                else:
                    self.assert_end_only(doc)

    def test_reject_mismatched_side_annotation_only(self):
        original = self.document()
        self.assert_side(original, self.inspect(original), 0.8)
        for key in ('faceDiameter', 'thickness', 'faceHeight'):
            for change in ('读数', '单位', '隐藏', '箭头', '错位', '重复'):
                with self.subTest(key=key, change=change):
                    doc = self.document()
                    ref, number, texts, _ = side_entities(doc)[1][key]
                    if change == '读数':
                        number.dxf.text = str(round(float(number.dxf.text) + 0.01, 3))
                    elif change == '单位':
                        texts['"'].dxf.text = 'mm'
                    elif change == '隐藏':
                        number.dxf.invisible = 1
                    elif change == '箭头':
                        ref.block().query('SOLID')[0].dxf.vtx1 += (0.1, 0, 0)
                    elif change == '错位':
                        ref.dxf.insert += (0.1, 0, 0)
                    else:
                        doc.modelspace().add_entity(ref.copy())
                    self.assert_end_only(doc)

    def test_reject_missing_or_changed_profile_only(self):
        original = self.document()
        self.assert_side(original, self.inspect(original), 0.8)
        for change in ('缺轮廓', '隐藏', '不等比', '断边', '突面高度', '直径符号', '图框'):
            with self.subTest(change=change):
                doc = self.document()
                profiles, labels = side_entities(doc)
                middle, = [ref for ref in profiles if len(ref.block()) == 8]
                wing = next(ref for ref in profiles if ref is not middle)
                if change == '缺轮廓':
                    doc.modelspace().delete_entity(wing)
                elif change == '隐藏':
                    wing.dxf.invisible = 1
                elif change == '不等比':
                    middle.dxf.yscale *= 1.1
                elif change == '断边':
                    wing.block().query('LINE')[0].dxf.end += (0.1, 0, 0)
                elif change == '突面高度':
                    for line in middle.block().query('LINE'):
                        for attr in ('start', 'end'):
                            point = line.dxf.get(attr)
                            if point.y < -1e-7:
                                line.dxf.set(attr, point.replace(y=point.y - 0.01))
                elif change == '直径符号':
                    labels['faceDiameter'][2]['%%c'].dxf.text = 'R'
                else:
                    doc.layers.add('DRAWING_FRAME')
                    middle.dxf.layer = 'DRAWING_FRAME'
                self.assert_end_only(doc)
