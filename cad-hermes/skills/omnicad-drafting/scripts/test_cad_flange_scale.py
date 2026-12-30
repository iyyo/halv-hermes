"""用产品图的圆、箭头和英寸文字独立核对比例，所有篡改仅发生在回读副本上。"""

from hashlib import sha256
from math import isclose
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from ezdxf.document import Drawing
from ezdxf.math import Matrix44

import cad_dwg_precision as precision
from deliver_drawing import read_drawing
from test_cad_section import tool


SAMPLE = Path(__file__).resolve().parents[4] / '.codex/valve-references-20261227/Texas-0.5-150-BLIND-RF.dwg'
READER = tool('dwgread')


def geometry(doc: Drawing):
    circles = list(doc.modelspace().query('CIRCLE'))
    outer = max(circles, key=lambda c: c.dxf.radius)
    holes = [c for c in circles if c.dxf.center.distance(outer.dxf.center) + c.dxf.radius < outer.dxf.radius]
    return outer, holes


def evidence(doc: Drawing):
    """从端视图中心的三个带直径符号的箭头块取证，避开侧视图和图签。"""
    outer, _ = geometry(doc)
    readings = {}
    for ref in doc.modelspace().query('INSERT'):
        if not ref.dxf.insert.isclose(outer.dxf.center):
            continue
        block = ref.block()
        texts = {entity.dxf.text: entity for entity in block.query('TEXT')}
        if '%%c' not in texts:
            continue
        tips = [ref.matrix44().transform(solid.dxf.vtx1) for solid in block.query('SOLID')]
        key = 'pitch' if 'BOLT CIRCLE' in texts else 'hole' if len(tips) == 1 else 'outer'
        number, = [text for label, text in texts.items() if label.replace('.', '', 1).isdigit()]
        readings[key] = ref, number, texts, tips
    return readings


@unittest.skipUnless(SAMPLE.is_file() and READER, '需要 Texas 产品 DWG 与 LibreDWG')
class TexasFixture(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        folder = TemporaryDirectory()
        cls.addClassCleanup(folder.cleanup)
        cls.source = Path(folder.name) / 'product.dwg'
        cls.source.write_bytes(SAMPLE.read_bytes())
        cls.readback = Path(folder.name) / 'product.dxf'
        precision.read_dwg(READER, cls.source, cls.readback)

    def document(self) -> Drawing:
        return read_drawing(self.readback)

    def inspect(self, doc: Drawing) -> dict:
        # 仅替换转换边界，保留 inspect_files 的图签、几何、读数与候选检查。
        with patch.dict(os.environ, HALV_CAD_DWGREAD=READER), patch.object(precision, 'read_dwg', return_value=doc):
            return precision.inspect_files(self.source)

    def assert_read_only(self, report):
        self.assertNotIn('flangeCandidate', report)
        self.assertNotIn('flangeGroups', report)
        self.assertFalse(report['viewMatches'])
        self.assertEqual(report['dimensions'], [])
        self.assertEqual(report['conflictCount'], 0)

    def assert_scale(self, doc, report, scale, values=(3.5, 0.62, 2.38)):
        self.assert_read_only(report)
        self.assertIn('flangeScale', report, '未返回独立英寸比例证据')
        result = report['flangeScale']
        expected = {'scale', 'unit', 'outerHandle', 'holeHandles', 'outer', 'hole', 'pitch'}
        if 'side' in result:
            self.assertIsInstance(result['side'], dict)
            expected.add('side')
        self.assertEqual(set(result), expected)
        self.assertEqual(result['unit'], 'in')
        self.assertAlmostEqual(result['scale'], scale)
        outer, holes = geometry(doc)
        self.assertEqual(len(holes), 4)
        self.assertEqual(result['outerHandle'], outer.dxf.handle)
        self.assertCountEqual(result['holeHandles'], [hole.dxf.handle for hole in holes])
        raw = {'outer': 2 * outer.dxf.radius, 'hole': 2 * holes[0].dxf.radius,
               'pitch': 2 * holes[0].dxf.center.distance(outer.dxf.center)}
        for hole in holes:
            self.assertAlmostEqual(2 * hole.dxf.radius, raw['hole'])
            self.assertAlmostEqual(2 * hole.dxf.center.distance(outer.dxf.center), raw['pitch'])
        sources = evidence(doc)
        for key, inches in zip(('outer', 'hole', 'pitch'), values):
            ref, number, texts, tips = sources[key]
            self.assertIn('"', texts)
            self.assertEqual(float(number.dxf.text), inches)
            if key == 'hole':
                tip, = tips
                self.assertEqual(sum(isclose(tip.distance(h.dxf.center), h.dxf.radius, abs_tol=1e-6) for h in holes), 1)
            else:
                a, b = tips
                self.assertTrue(a.lerp(b).isclose(outer.dxf.center, abs_tol=1e-6))
                self.assertAlmostEqual(a.distance(b), raw[key], places=6)
            reading = result[key]
            self.assertEqual(set(reading), {'raw', 'value', 'insertHandle', 'textHandle'})
            self.assertEqual(reading['insertHandle'], ref.dxf.handle)
            self.assertEqual(reading['textHandle'], number.dxf.handle)
            self.assertAlmostEqual(reading['raw'], raw[key])
            self.assertEqual(reading['value'], inches)
            self.assertAlmostEqual(reading['raw'] / reading['value'], result['scale'])


class FlangeScaleTests(TexasFixture):
    @unittest.skipUnless(SAMPLE.with_suffix('.pdf').is_file(), '需要 Texas 配套 PDF')
    def test_pdf_page_text_keeps_scale_field(self):
        with patch.dict(os.environ, HALV_CAD_DWGREAD=READER):
            report = precision.inspect_files(self.source, SAMPLE.with_suffix('.pdf'))
        self.assertEqual(report['titleEvidence']['pdfPageText'], [False])
        self.assertEqual(report['flangeScale']['pdfPageText'], [False])

    def test_renamed_product_with_title_logo(self):
        doc = self.document()
        self.assertEqual(doc.units, 0)
        self.assertEqual(len(doc.modelspace().query('CIRCLE')), 15)
        with patch.dict(os.environ, HALV_CAD_DWGREAD=READER):
            report = precision.inspect_files(self.source)
        self.assertEqual(report['sourceSha256'], sha256(SAMPLE.read_bytes()).hexdigest())
        self.assertEqual(report['units'], 0)
        self.assert_scale(doc, report, 0.8)

    def test_other_scale_handles_and_source_digest(self):
        doc = self.document()
        outer, holes = geometry(doc)
        refs = [entity for ref, number, _, _ in evidence(doc).values() for entity in (ref, number)]
        for entity in [outer, *holes, *refs]:
            self.assertTrue(doc.entitydb.reset_handle(entity, doc.entitydb.next_handle()))
        for entity in doc.modelspace():
            entity.transform(Matrix44.scale(0.75))
        with patch('cad_dwg_precision.read_dwg', return_value=doc), patch.dict(os.environ, HALV_CAD_DWGREAD=READER):
            other = self.source.with_name('unrelated.dwg')
            other.write_bytes(b'independent reader fixture')
            report = precision.inspect_files(other)
        self.assertNotEqual(report['sourceSha256'], sha256(SAMPLE.read_bytes()).hexdigest())
        self.assert_scale(doc, report, 0.6)

    def assert_rejected(self, doc):
        report = self.inspect(doc)
        self.assertNotIn('flangeScale', report)
        self.assert_read_only(report)

    def test_other_inch_values_with_same_model_diameters(self):
        doc = self.document()
        outer, _ = geometry(doc)
        sources = evidence(doc)
        # 块内尺寸翻倍、插入比例减半，图面的箭头仍落在同一组圆上。
        for ref in doc.modelspace().query('INSERT'):
            if ref.dxf.insert.isclose(outer.dxf.center):
                for entity in ref.block():
                    entity.transform(Matrix44.scale(2))
                ref.dxf.xscale /= 2
                ref.dxf.yscale /= 2
                ref.dxf.zscale /= 2
        for _, number, _, _ in sources.values():
            number.dxf.text = str(float(number.dxf.text) * 2)
        self.assert_scale(doc, self.inspect(doc), 0.4, (7, 1.24, 4.76))

    def test_reject_conflicting_units_or_insert_scale(self):
        doc = self.document()
        doc.units = 4
        self.assert_rejected(doc)

        doc = self.document()
        for _, number, _, _ in evidence(doc).values():
            number.dxf.text = str(float(number.dxf.text) * 2)
        self.assert_rejected(doc)

    def test_reject_frame_or_title_block_as_evidence(self):
        for change in ('图框圆', '图签数字', '图签块'):
            with self.subTest(change=change):
                doc = self.document()
                ref, number, _, _ = evidence(doc)['pitch']
                if change == '图框圆':
                    doc.layers.add('DRAWING_FRAME')
                    geometry(doc)[0].dxf.layer = 'DRAWING_FRAME'
                elif change == '图签数字':
                    doc.layers.add('TITLE_BLOCK')
                    number.dxf.layer = 'TITLE_BLOCK'
                else:
                    doc.blocks.rename_block(ref.dxf.name, 'TITLE_BLOCK')
                    ref.dxf.name = 'TITLE_BLOCK'
                    self.assertIsNotNone(ref.block())
                self.assert_rejected(doc)

    def test_reject_changed_or_hidden_readings(self):
        for key in ('outer', 'hole', 'pitch'):
            for change in ('数值', '英寸符号', '直径符号', '隐藏文字', '隐藏块', '重复块', '错位块'):
                with self.subTest(key=key, change=change):
                    doc = self.document()
                    ref, number, texts, _ = evidence(doc)[key]
                    if change == '数值':
                        number.dxf.text = str(float(number.dxf.text) + 0.1)
                    elif change == '英寸符号':
                        texts['"'].dxf.text = 'mm'
                    elif change == '直径符号':
                        texts['%%c'].dxf.text = 'R'
                    elif change == '隐藏文字':
                        number.dxf.invisible = 1
                    elif change == '隐藏块':
                        ref.dxf.invisible = 1
                    elif change == '重复块':
                        doc.modelspace().add_entity(ref.copy())
                    else:
                        ref.dxf.insert += (0.3, 0, 0)
                    self.assert_rejected(doc)

    def test_reject_mismatched_geometry_and_arrows(self):
        for change in ('孔径', '孔位', '缺孔', '外径', '箭头落点', '分度圆说明', '孔数', '互换数字'):
            with self.subTest(change=change):
                doc = self.document()
                outer, holes = geometry(doc)
                sources = evidence(doc)
                if change == '孔径':
                    holes[-1].dxf.radius *= 1.1
                elif change == '孔位':
                    delta = holes[-1].dxf.center - outer.dxf.center
                    holes[-1].dxf.center = outer.dxf.center + delta.rotate_deg(10)
                elif change == '缺孔':
                    doc.modelspace().delete_entity(holes[-1])
                elif change == '外径':
                    outer.dxf.radius *= 1.1
                elif change == '箭头落点':
                    arrow, = sources['hole'][0].block().query('SOLID')
                    arrow.dxf.vtx1 += (0.2, 0, 0)
                elif change == '分度圆说明':
                    sources['pitch'][2]['BOLT CIRCLE'].dxf.text = 'BORE'
                elif change == '孔数':
                    count, = [text for ref in doc.modelspace().query('INSERT')
                              for text in ref.block().query('TEXT') if text.dxf.text == '4']
                    count.dxf.text = '8'
                else:
                    a, b = sources['outer'][1], sources['pitch'][1]
                    a.dxf.text, b.dxf.text = b.dxf.text, a.dxf.text
                self.assert_rejected(doc)

    def test_reject_frame_logo_with_product_labels_but_no_product_circles(self):
        doc = self.document()
        outer, holes = geometry(doc)
        for circle in [outer, *holes]:
            doc.modelspace().delete_entity(circle)
        self.assertEqual(len(doc.modelspace().query('CIRCLE')), 10)
        self.assert_rejected(doc)


if __name__ == '__main__':
    unittest.main()
