"""Model-space balloon candidates and the Q944F dimension-table layouts."""

from collections import Counter
from hashlib import sha256
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import ezdxf
from ezdxf import bbox
from ezdxf.addons.drawing.properties import RenderContext
from ezdxf.addons.drawing.text import simplified_text_chunks
from ezdxf.addons.drawing.unified_text_renderer import UnifiedTextRenderer
from ezdxf.disassemble import recursive_decompose
from ezdxf.enums import TextEntityAlignment
from ezdxf.math import BoundingBox
from ezdxf.npshapes import to_matplotlib_path
from PIL import Image

from cad_dwg_precision import read_source
from cad_dxf_dimension_candidates import dimension_candidates, inspect_drawing
from cad_pdf import render_pdf
from deliver_drawing import cad_symbol_font_path, chinese_font_path, read_dwg
from test_cad_section import tool


DWG_FOLDER = Path.home() / 'Desktop/1202halv/Q944F-40C_DN80_CAD'
DXF_SAMPLE = Path(__file__).resolve().parents[3] / '.codex/q944f-current-readback.dxf'
VALUES = {'DN': 80, 'L': 280, 'L2': 140, 'D': 200, 'D1': 160, 'D2': 132, 'b': 24, 'f': 2, 'Z-d': 18}


def label(space, text, x, y, *, layer='0'):
    return space.add_mtext(text, dxfattribs={'insert': (x, y), 'attachment_point': 5,
                                            'char_height': 2, 'layer': layer})


def glyph_box(entity):
    """Independent Matplotlib curve extrema for simple single-line fixtures."""
    font = RenderContext(entity.doc).resolve_font(entity)
    engine = UnifiedTextRenderer()
    (text, transform, height), = simplified_text_chunks(entity, engine, font_face=font)
    paths = engine.get_text_glyph_paths(text, font, height)
    for path in paths:
        path.transform_inplace(transform)
    return BoundingBox(to_matplotlib_path(paths).get_extents().get_points())


def table(space):
    label(space, '主要外形尺寸、连接尺寸（mm）', 30, 25)
    cells = {}
    for index, (name, value) in enumerate(VALUES.items()):
        x = 10 + index * 10
        label(space, name.replace('Z-d', 'Z-∅d'), x, 20)
        text = str(value)
        if name == 'Z-d':
            text = '8-∅18'
        cells[name] = label(space, text, x, 15).dxf.handle
    return cells


class DimensionCandidatesTest(unittest.TestCase):
    def setUp(self):
        self.doc = ezdxf.new(setup=True, units=4)
        self.model = self.doc.modelspace()

    def test_native_printed_override_and_table_readings_remain_distinct(self):
        cells = table(self.model)
        dim = self.model.add_linear_dim((10, 50), (10, 35), (30, 35), text='b 24', dimstyle='Standard')
        dim.render()
        report = dimension_candidates(self.doc, sheet=(0, 0, 100, 100))
        self.assertEqual(report['nativeDimensionCount'], 1)
        self.assertFalse(report['incomplete'])
        native, = [row for row in report['candidates'] if row['source'] == 'dimension']
        self.assertEqual((native['handle'], native['field'], native['value']), (dim.dimension.dxf.handle, 'b', 24))
        self.assertEqual(native['definitionMeasurement'], 20)
        self.assertEqual(self.doc.entitydb[native['labelHandle']].plain_text(), 'b 24')
        self.assertEqual(native['originRatio'], [0.2, 0.5])
        self.assert_table(report['candidates'], cells)
        json.dumps(report, allow_nan=False)

    def assert_table(self, rows, cells=None):
        table_rows = [item for item in rows if item['source'] == 'table']
        self.assertEqual(len(table_rows), 9)
        self.assertEqual({item['field']: item['value'] for item in table_rows}, VALUES)
        if cells:
            self.assertEqual({item['field']: item['handle'] for item in table_rows}, cells)
        holes, = [item for item in table_rows if item['field'] == 'Z-d']
        self.assertEqual((holes['text'], holes['count']), ('8-∅18', 8))

    def assert_label_bounds(self, row):
        box = row['bounds']
        self.assertEqual(set(box), {'left', 'top', 'right', 'bottom'})
        x, y = row['originRatio']
        self.assertTrue(0 <= box['left'] <= x <= box['right'] <= 1, row)
        self.assertTrue(0 <= box['top'] <= y <= box['bottom'] <= 1, row)
        self.assertLess(box['left'], box['right'])
        self.assertLess(box['top'], box['bottom'])

    def test_bounds_preserve_default_rows_and_fingerprints_without_boxing_compound_notes(self):
        table(self.model)
        self.model.add_linear_dim((10, 50), (10, 35), (30, 35), text='b 24', dimstyle='Standard').render()
        self.model.add_text('D 200   D2 132', height=2).set_placement((20, 70))
        sheet = (0, 0, 100, 100)
        original = dimension_candidates(self.doc, sheet=sheet)
        enriched = dimension_candidates(self.doc, sheet=sheet, include_bounds=True)
        self.assertEqual(Counter(r['source'] for r in enriched['candidates']), Counter(table=9, dimension=1, text=2))
        for row in enriched['candidates']:
            if row['source'] == 'text':
                self.assertNotIn('bounds', row)
            else:
                self.assert_label_bounds(row)
                del row['bounds']
        self.assertEqual(enriched, original)

    def test_nested_mirrored_scaled_and_rotated_text_boxes(self):
        inner = self.doc.blocks.new('Detail')
        cells = table(inner)
        inner.delete_entity(self.doc.entitydb[cells['L']])
        value = inner.add_text('280', height=2, dxfattribs={'oblique': 20, 'width': 1.15})
        value.set_placement((20, 15), align=TextEntityAlignment.MIDDLE_CENTER)
        dim = inner.add_linear_dim((10, 50), (10, 35), (30, 35), text='b 24', dimstyle='Standard')
        dim.render()
        outer = self.doc.blocks.new('View')
        nested = outer.add_blockref('Detail', (5, 4), dxfattribs={'xscale': -1.5, 'yscale': 0.75})
        ref = self.model.add_blockref('View', (300, 200), dxfattribs={'rotation': 30, 'xscale': 2, 'yscale': 2})
        sheet = (-20, -10, 400, 350)
        rows = dimension_candidates(self.doc, sheet=sheet, include_bounds=True)['candidates']
        with patch('cad_dxf_dimension_bounds.Frontend.draw_entities', return_value=None):
            fallback = dimension_candidates(self.doc, sheet=sheet, include_bounds=True)['candidates']
        printed = {item.plain_text(): item for item in recursive_decompose(self.model)
                   if item.dxftype() in ('TEXT', 'MTEXT')}
        native, = [item for item in dim.dimension.virtual_entities() if item.dxftype() in ('TEXT', 'MTEXT')]
        for source, field, entity in [('table', 'L', value), ('dimension', 'b', native)]:
            row, = [r for r in rows if r['source'] == source and r['field'] == field]
            self.assert_label_bounds(row)
            backup, = [r for r in fallback if r['source'] == source and r['field'] == field]
            self.assertEqual(row['originRatio'], backup['originRatio'])
            ink = glyph_box(printed[row['text']])
            if source == 'dimension':
                self.assertLess(ink.extmax.x, sheet[0])
                self.assertEqual(row['bounds'], backup['bounds'])
            else:
                self.assertAlmostEqual(row['bounds']['left'], (ink.extmin.x + 20) / 420)
                self.assertAlmostEqual(row['bounds']['right'], (ink.extmax.x + 20) / 420)
                self.assertAlmostEqual(row['bounds']['top'], (350 - ink.extmax.y) / 360)
                self.assertAlmostEqual(row['bounds']['bottom'], (350 - ink.extmin.y) / 360)
            local = bbox.extents([entity])
            corners = [ref.matrix44().transform(nested.matrix44().transform((x, y)))
                       for x in (local.extmin.x, local.extmax.x) for y in (local.extmin.y, local.extmax.y)]
            xs = [(p.x + 20) / 420 for p in corners]
            ys = [(350 - p.y) / 360 for p in corners]
            for key, expected in [('left', min(xs)), ('right', max(xs)), ('top', min(ys)), ('bottom', max(ys))]:
                self.assertAlmostEqual(backup['bounds'][key], expected)

    def test_bounds_clip_to_the_sheet_without_moving_the_anchor(self):
        self.model.add_linear_dim((10, 50), (10, 35), (30, 35), text='b 24', dimstyle='Standard').render()
        for sheet, origin in [((20, 0, 100, 50), [0, 0]), ((0, 50, 20, 100), [1, 1])]:
            row, = dimension_candidates(self.doc, sheet=sheet, include_bounds=True)['candidates']
            self.assertEqual(row['originRatio'], origin)
            self.assert_label_bounds(row)

    def test_serial_material_grade_and_marked_bom_specs_do_not_become_dimensions(self):
        for y, columns in [(70, ('序号', '零件名称', '材料')), (75, ('1', 'Ø18', '304')),
                           (80, ('2', '8-Ø18', 'R12'))]:
            for x, text in zip((10, 30, 60), columns):
                label(self.model, text, x, y)
        for y, text in enumerate(['1', '2', '14', '304', 'D1', 'L2', 'DN80 Q944F-40C', '4.0 MPa',
                                  '≤150°C', '2Cr13', 'A193 B7/A194 2H', 'a  Ø16', '1.按 GB/T13927']):
            label(self.model, text, 110, 3 * y)
        label(self.model, 'R9', 120, 20, layer='BOM_ITEMS')
        cells = table(self.model)
        rows = dimension_candidates(self.doc)['candidates']
        self.assertEqual(len(rows), 9)
        self.assert_table(rows, cells)

    def test_ambiguous_column_cannot_borrow_a_nearby_number(self):
        cells = table(self.model)
        label(self.model, '304', 20, 15)
        rows = dimension_candidates(self.doc)['candidates']
        self.assertFalse(any(row['value'] in (280, 304) for row in rows))
        self.assertCountEqual([row['handle'] for row in rows if row['source'] == 'table'],
                              [handle for name, handle in cells.items() if name != 'L'])

    def test_only_visible_model_space_labels_in_the_requested_frame(self):
        self.doc.layers.new('Hidden').off()
        label(self.model, 'R12', -50, 70)
        label(self.model, 'Ø30', 200, 80)
        label(self.model, 'Ø31', 10, 70, layer='Hidden')
        label(self.model, 'Ø32', 20, 70).dxf.invisible = 1
        label(self.doc.layout(), 'Ø33', 15, 40)
        label(self.doc.blocks.new('Unused'), 'Ø34', 5, 40)
        row, = dimension_candidates(self.doc, sheet=(-100, 20, 100, 120))['candidates']
        self.assertEqual((row['text'], row['originRatio'], row['page']), ('R12', [0.25, 0.5], 1))
        self.assertEqual((row['status'], row['needsConfirmation']), ('candidate', True))
        for bounds in [(1, 0, 1, 10), (1, 2, 5, 1), (0, 0, float('inf'), 1)]:
            with self.subTest(bounds=bounds), self.assertRaises(ValueError):
                dimension_candidates(self.doc, sheet=bounds)

    def test_nested_rotated_scaled_instances_map_to_distinct_page_points(self):
        inner = self.doc.blocks.new('Detail')
        label(inner, 'Ø12', 10, 5)
        dim = inner.add_linear_dim((0, 8), (0, 0), (12, 0), text='12', dimstyle='Standard')
        dim.render()
        outer = self.doc.blocks.new('View')
        nested = outer.add_blockref('Detail', (5, 0))
        refs = [self.model.add_blockref('View', (x, 20), dxfattribs={'rotation': 90, 'xscale': 2, 'yscale': 2})
                for x in (50, 150)]
        report = dimension_candidates(self.doc, sheet=(0, 0, 200, 100))
        self.assertEqual(report['nativeDimensionCount'], 2)
        rows = report['candidates']
        self.assertEqual(len({row['evidenceFingerprint'] for row in rows}), 4)
        for ref, x in zip(refs, (50, 150)):
            by_source = {row['source']: row for row in rows if row['insertPath'] == [ref.dxf.handle, nested.dxf.handle]}
            for source, dx, y in [('text', 10, 50), ('dimension', 16, 42)]:
                row = by_source[source]
                self.assertEqual(row['value'], 12)
                self.assertAlmostEqual(row['originRatio'][0], (x - dx) / 200)
                self.assertAlmostEqual(row['originRatio'][1], 1 - y / 100)

    def test_suppressed_dimension_is_counted_without_synthesizing_a_label(self):
        self.model.add_linear_dim((0, 10), (0, 0), (12, 0), text=' ', dimstyle='Standard').render()
        auto = dimension_candidates(self.doc)
        self.assertEqual(auto['nativeDimensionCount'], 1)
        self.assertEqual(auto['candidates'], [])
        self.assertTrue(auto['incomplete'])
        fixed = dimension_candidates(self.doc, sheet=(-10, -10, 50, 50))
        self.assertEqual(fixed, {'nativeDimensionCount': 1, 'candidates': [], 'incomplete': False})

    def test_automatic_page_fits_wide_and_tall_extents(self):
        for w, h in [(500, 100), (120, 300)]:
            with self.subTest(width=w, height=h):
                doc = ezdxf.new()
                doc.modelspace().add_line((-w, 0), (0, h))
                label(doc.modelspace(), 'R5', -w / 4, h / 4)
                row, = dimension_candidates(doc)['candidates']
                width = 1.07 * max(w, h * 297 / 210)
                self.assertAlmostEqual(row['originRatio'][0], 0.5 + w / (4 * width))
                self.assertAlmostEqual(row['originRatio'][1], 0.5 + h / (4 * width) * 11.69 / 8.27)

    def test_dxf_path_preserves_source_and_separates_compound_note_anchors(self):
        self.model.add_text('D 200   D1 / PCD 160   D2 132   8 x %%c18', height=6).set_placement((30, 29))
        with TemporaryDirectory() as tmp:
            path = Path(tmp) / '连接尺寸.DXF'
            self.doc.saveas(path)
            data = path.read_bytes()
            report = inspect_drawing(path)
            self.assertEqual(path.read_bytes(), data)
            self.assertEqual(list(path.parent.iterdir()), [path])
        self.assertEqual(report['sourceSha256'], sha256(data).hexdigest())
        self.assertEqual(report['nativeDimensionCount'], 0)
        rows = report['candidates']
        self.assertEqual([r['value'] for r in rows], [200, 160, 132, 18])
        self.assertEqual([r.get('field') for r in rows], ['D', 'D1', 'D2', None])
        self.assertEqual(rows[-1]['count'], 8)
        self.assertEqual(len({r['handle'] for r in rows}), 1)
        xs = [r['originRatio'][0] for r in rows]
        self.assertEqual(xs, sorted(set(xs)))

    def assert_q944f(self, report, native):
        self.assertFalse(report['incomplete'])
        self.assertEqual(report['nativeDimensionCount'], native)
        rows = report['candidates']
        self.assert_table(rows)
        expected = Counter(table=9)
        if native:
            expected.update(dimension=4, text=4)
            self.assertEqual({r['text'] for r in rows if r['source'] == 'dimension'},
                             {'L 280', 'L2 140', 'b 24', 'f 2'})
        self.assertEqual(Counter(r['source'] for r in rows), expected)
        self.assertEqual({r['handle'] for r in rows if r['text'] == '2'}, {'1481'})
        self.assertFalse(any(r['value'] == 304 for r in rows))

    @unittest.skipUnless(DXF_SAMPLE.is_file(), '需要 Q944F 回读 DXF')
    def test_existing_q944f_readback(self):
        self.assert_q944f(inspect_drawing(DXF_SAMPLE), 4)

    def assert_table_ink(self, gray, row, x, y, native):
        # Q944F table interiors at 2400 px, excluding rules and adjacent cells.
        half_width, half_height = (11, 6) if native else (34, 18)
        if row['field'] == 'Z-d':
            half_width = 13 if native else 39
        left, top = x - half_width, y - half_height
        crop = gray.crop((left, top, x + half_width, y + half_height))
        edges = crop.point(lambda value: 255 if value < 150 else 0).getbbox()
        self.assertIsNotNone(edges, row)
        for key, edge, offset, scale in zip(('left', 'top', 'right', 'bottom'), edges,
                                            (left, top, left, top), (gray.width, gray.height) * 2):
            self.assertAlmostEqual(row['bounds'][key] * scale, offset + edge, delta=1, msg=row['text'])

    @unittest.skipUnless(DWG_FOLDER.is_dir() and tool('dwgread'), '需要 1202halv 和 LibreDWG')
    def test_q944f_original_clean_full_and_calibrated_preview(self):
        for suffix, native in [('', 4), ('_clean', 0), ('_full', 0), ('_尺寸校准', 0)]:
            source = DWG_FOLDER / f'Q944F-40C_DN80{suffix}.dwg'
            with self.subTest(source=source.name), TemporaryDirectory() as tmp:
                digest = sha256(source.read_bytes()).hexdigest()
                with patch.dict(os.environ, HALV_CAD_DWGREAD=tool('dwgread')):
                    doc, _ = read_source(source, Path(tmp), read_dwg, digest)
                raster = Path(tmp) / 'preview.png'
                render_pdf(doc, raster, (chinese_font_path(), cad_symbol_font_path()), None)
                report = dimension_candidates(doc, include_bounds=True)
                self.assert_q944f(report, native)
                plain = dimension_candidates(doc)['candidates']
                self.assertEqual([{k: v for k, v in r.items() if k != 'bounds'} for r in report['candidates']], plain)
                with Image.open(raster) as image:
                    image.thumbnail((2400, 2400))
                    gray = image.convert('L')
                for row in report['candidates']:
                    rx, ry = row['originRatio']
                    x, y = round(rx * gray.width), round(ry * gray.height)
                    self.assertTrue(6 <= x < gray.width - 6 and 6 <= y < gray.height - 6)
                    nearby = gray.crop((x - 6, y - 6, x + 7, y + 7))
                    self.assertLess(nearby.getextrema()[0], 175, row['text'])
                    if row['source'] == 'table':
                        self.assert_table_ink(gray, row, x, y, native)
                    if row['source'] in ('dimension', 'table'):
                        self.assert_label_bounds(row)
                        box = row['bounds']
                        label_area = gray.crop((box['left'] * gray.width, box['top'] * gray.height,
                                                box['right'] * gray.width, box['bottom'] * gray.height))
                        self.assertLess(label_area.getextrema()[0], 175, row['text'])
                self.assertEqual(sha256(source.read_bytes()).hexdigest(), digest)


if __name__ == '__main__':
    unittest.main()
