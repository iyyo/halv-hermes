import { describe, expect, it } from 'vitest'
import { sourceCandidate } from '../src/cad-source-balloon-contract.ts'
import type { ScanWord } from '../src/cad-source-ocr.ts'
import { scanCandidates } from '../src/cad-source-scan-candidates.ts'

function line(row: string): ScanWord[] {
  return row.split(' ').map((text, index) => ({
    text, left: index / 32, right: (index + 0.75) / 32, top: 0.25, bottom: 0.28,
  }))
}

function labels(...rows: string[]) {
  return scanCandidates(rows.map(line)).items.map(item => item.text)
}

describe('扫描原图的机械读数', () => {
  it('同一行逐字段取框，保留分度圆与孔组的完整前缀', () => {
    const row = line('DN 80 D 200 D1 / PCD 160 D2 132 8 x Ø18 L 280 L2 140 b 24 f 2')
    const result = scanCandidates([row])
    expect(result.incomplete).toBe(false)
    expect(result.items.map(item => item.text)).toEqual([
      'D 200', 'D1 / PCD 160', 'D2 132', '8 x Ø18', 'L 280', 'L2 140', 'b 24', 'f 2',
    ])
    expect(result.items[1]).toEqual({
      text: 'D1 / PCD 160', x: 5.875 / 32, y: 0.265,
      bounds: { left: 4 / 32, right: 7.75 / 32, top: 0.25, bottom: 0.28 },
    })
    for (const item of result.items) expect(sourceCandidate.parse(item)).toEqual(item)
  })

  it('Q944F 第 2 页只保留 OCR 实际读出的字段，孔组外框包含较矮的乘号', () => {
    const lines = [
      line('D 200'), line('D? 132'),
      [
        { text: '8', left: 0.3083, top: 0.7794, right: 0.3156, bottom: 0.7939 },
        { text: 'x', left: 0.3261, top: 0.7835, right: 0.3334, bottom: 0.7936 },
        { text: 'Ø18', left: 0.3439, top: 0.7794, right: 0.3659, bottom: 0.7939 },
      ],
      line('PCD 160'), line('DN80'),
    ]
    const { items, incomplete } = scanCandidates(lines)
    expect(incomplete).toBe(true)
    expect(items.map(item => item.text)).toEqual(['D 200', '8 x Ø18', 'PCD 160'])
    expect(items[1]?.bounds).toEqual({ left: 0.3083, top: 0.7794, right: 0.3659, bottom: 0.7939 })
    expect(items[1]?.x).toBeCloseTo(0.3371)
    expect(items[1]?.y).toBeCloseTo(0.78665)
  })

  it('竖置词框沿用原 PNG 坐标，中心取自并集', () => {
    const row = [
      { text: 'L', left: 0.19, top: 0.2, right: 0.20, bottom: 0.21 },
      { text: '310', left: 0.188, top: 0.22, right: 0.201, bottom: 0.25 },
    ]
    const { items } = scanCandidates([row])
    expect(items[0]?.bounds).toEqual({ left: 0.188, top: 0.2, right: 0.201, bottom: 0.25 })
    expect(items[0]?.x).toBeCloseTo(0.1945)
    expect(items[0]?.y).toBeCloseTo(0.225)
  })

  it('字母 l 与数字 1 混淆时只框选可独立确认的 PCD', () => {
    const { items } = scanCandidates([line('Dl / PCD 160')])
    expect(items).toEqual([{
      text: 'PCD 160', x: 2.875 / 32, y: 0.265,
      bounds: { left: 2 / 32, right: 3.75 / 32, top: 0.25, bottom: 0.28 },
    }])
  })

  it.each([
    'D1 160', 'D2:132', 'D3 = 98', 'd 80', 'D1 Ø40', 'L1 140', 'H 25', 'R5', 'SR 3.5', 'Ø 18',
    '8Xφ18', '8 - ∅18', '8 × ⌀18 通孔', 'Z-d 8-18', 'Z - d 8 - 18', 'Z-Ød：8 × 18',
    'D1 / PCD Ø160', '孔径 Ø20', 'Ra 1.6 µm', '45°', '28 mm', '12 μm', '22.5°±0.5°',
    '20 ± 0.20', 'Ø18±.02', 'R 3 +0.02/-0.01', 'Ø40 mm +18 μm / -2 μm', 'L 280.000 ± 0.2',
    'D1 160±0.10 mm', 'D2 132+0.1/-0.05', 'Ø20 ＋ 0.015 ／ − 0.010', '8 x Ø18 ± 0.2 mm', 'Z-d 8-18 +0.05/−0.00 mm',
  ])('原样保留 %s', (text) => {
    expect(labels(text)).toEqual([text])
  })

  it('单位、公差和孔组各自属于对应的标注', () => {
    expect(labels('R 3 ± 0.10 20 mm 8 x Ø18 +0.05 / −0.00 mm D 200')).toEqual([
      'R 3 ± 0.10', '20 mm', '8 x Ø18 +0.05 / −0.00 mm', 'D 200',
    ])
  })

  it('保留同一行的完整标注，跳过相邻的残缺读数', () => {
    expect(labels('D 200 D2 13a L 280 ± b 24 f 2')).toEqual(['D 200', 'b 24', 'f 2'])
    expect(labels('D 200 D1 / PCD 160 D? 132 8 x Ø18')).toEqual(['D 200', 'D1 / PCD 160', '8 x Ø18'])
    expect(labels('D 200, D1 160, D2 132, b 24, f 2')).toEqual(['D 200', 'D1 160', 'D2 132', 'b 24', 'f 2'])
  })
})

describe('扫描件的误标防护', () => {
  it.each([
    'DN80', 'DN 80 mm', 'DN Ø80', 'PN 16', '80', '132 160 200', '8-18', '8 x 18', '8 × 018',
    '8 x O18', 'D? 132', 'DI 160', 'L 28O', 'D2 13a', 'D 2 132', 'D 1 160 mm', 'Z-Ød', '8-018', '0×Ø18',
    '201 x Ø18', '8 x Ø0', '8-Ø18 304', 'Ø36XØ24', 'Ø36xØ24X1.5', 'Ø36 x Ø24', 'M12X50',
    'DN80 Q944F-40-07', '1. GB/T12237', 'HG / T 20592-2009 D 200', 'ISO 2768 R 3',
    '2026-12-27', '2026 / 12 / 27', '日期 2026.12.27', '明细 序号 8 × Ø18', 'BOM 8-Ø18',
    '技 术 要 求 R 3', '未注尺寸公差 ± 0.1 mm', '未注圆角 R3', 'REMOVE BURRS R3', '1. R 5',
    'Ø18 ±', 'Ø18 +0.10', 'Ø18 +0.10 /', 'Ø18 +0.1 / 0', 'Ø18 -0.1 / +0.2', 'Ø18 ± 0.1 %',
    'Ø20 H7', 'Ø20 H 7', 'Ø20 0.1 / -0.2', 'Ø18 ± 0.1 ± 0.2', 'Ø18 ± 1°', '20 mm ± 0.1 μm',
    'D1 -0.3 mm', 'D2 0.1°', '1 R5', '1 Ø18', 'D 20 , 5 mm',
    '±0.20 mm', '+0.1 mm', '−0.05 mm', '20 +0.10 / −0.05 /', '8 x Ø18 x 25',
  ])('排除 %s', (text) => {
    expect(labels(text)).toEqual([])
  })

  it('不跨行、跨远处的单元格或跨基线拼数', () => {
    const label = { text: 'D', left: 0.1, top: 0.1, right: 0.12, bottom: 0.12 }
    const value = { text: '200', left: 0.13, top: 0.1, right: 0.16, bottom: 0.12 }
    expect(scanCandidates([[], [label], [value], [label, { ...value, left: 0.7, right: 0.75 }],
      [label, { ...value, top: 0.3, bottom: 0.32 }]])).toEqual({ items: [], incomplete: false })
  })

  it('相同位置的同文读数去重，异处重复标注保留，超过 200 个独立候选才提示截断', () => {
    const rows = Array.from({ length: 201 }, (_, index) => [{
      text: 'Ø18', left: 0, right: 0.02, top: index / 256, bottom: (index + 1) / 256,
    }])
    const first = rows.slice(0, 200)
    const full = scanCandidates([...first, ...first])
    expect(full.items).toHaveLength(200)
    expect(full.incomplete).toBe(false)
    expect(scanCandidates([...first, ...rows])).toEqual({ ...full, incomplete: true })
  })
})
