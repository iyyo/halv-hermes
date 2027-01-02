"""Vector diameter marks in the assembly name column, independent of local drawings."""

from io import BytesIO
from math import cos, pi, sin
import unittest

from pypdf import PdfReader, PdfWriter
from pypdf.generic import DecodedStreamObject, NameObject

from cad_pdf_part_evidence import page_part_evidence
from cad_valve_table import point_origin_ratio


def diameter(x=120, baseline=64, height=6):
    points = [(x + height / 3 * cos(i * pi / 8), baseline + height / 2 + height / 3 * sin(i * pi / 8))
              for i in range(16)]
    ring = ' '.join(f'{a:.3f} {b:.3f} {op}' for (a, b), op in zip(points, 'm' + 'l' * 15, strict=True))
    slash = f'{x - height * 0.225} {baseline} m {x + height * 0.225} {baseline + height} l S'
    return [ring + ' h S', slash]


def scan(paths, runs=((100, '垫片'), (124, '36X'), (144, '24'))):
    writer = PdfWriter()
    page = writer.add_blank_page(width=280, height=120)
    rules = [f'{x} 30 m {x} 90 l S' for x in (50, 90, 160, 230, 270)]
    stream = DecodedStreamObject()
    stream.set_data('\n'.join([*rules, *paths]).encode('ascii'))
    page[NameObject('/Contents')] = writer._add_object(stream)
    data = BytesIO()
    writer.write(data)
    reader = PdfReader(data)
    page = reader.pages[0]
    cells = [(60, 42, '序号'), (100, 42, '名称及规格'), (175, 42, '材料'), (235, 42, '数量'),
             (60, 64, '1'), *((x, 64, text) for x, text in runs), (175, 64, '304'), (235, 64, '2')]
    tokens = {i: {'text': value, 'x': x, 'y': y, 'page': 1, 'originRatio': point_origin_ratio(page, x, y)}
              for i, (x, y, value) in enumerate(cells)}
    evidence, excluded = page_part_evidence(page, reader, 1, tokens)
    row, = evidence['partRows']
    return row, excluded


class PartNameTests(unittest.TestCase):
    def test_only_the_printed_prefix_changes_the_name_and_fingerprint(self):
        plain, excluded = scan([])
        first, marked = scan(diameter())
        both, _ = scan([*diameter(), *diameter(x=141, height=4.5)])
        self.assertEqual((plain['name'], first['name'], both['name']), ('垫片36X24', '垫片Ø36X24', '垫片Ø36XØ24'))
        self.assertNotEqual(first['evidenceFingerprint'], plain['evidenceFingerprint'])
        self.assertEqual(both['tokens'], plain['tokens'])
        self.assertEqual(marked, excluded)
        self.assertEqual((both['serial'], both['material'], both['quantity']), ('1', '304', 2))

    def test_partial_offset_reversed_or_ambiguous_strokes_are_not_diameters(self):
        ring, slash = diameter()
        for paths in ([ring], [slash], [ring, '121.35 64 m 118.65 70 l S'],
                      [ring, '117 64 m 119.7 70 l S'], diameter(x=115), diameter(baseline=68),
                      [*diameter(), *diameter(x=120.3)]):
            with self.subTest(paths=paths):
                self.assertEqual(scan(paths)[0]['name'], '垫片36X24')

    def test_keep_column_edges_explicit_symbols_and_ambiguous_text(self):
        for paths, runs, expected in [
            (diameter(x=91), [(95, '36')], '36'),
            (diameter(), [(100, '垫片Ø'), (124, '36')], '垫片Ø36'),
            (diameter(), [(100, '垫片'), (124, 'Ø36')], '垫片Ø36'),
            (diameter(), [(100, '螺栓'), (124, 'M14')], '螺栓M14'),
            (diameter(), [(100, '垫片'), (123.8, '3'), (124, '6')], '垫片36'),
        ]:
            with self.subTest(runs=runs):
                self.assertEqual(scan(paths, runs)[0]['name'], expected)


if __name__ == '__main__':
    unittest.main()
