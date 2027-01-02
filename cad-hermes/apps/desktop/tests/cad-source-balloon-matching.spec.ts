import { describe, expect, it } from 'vitest'
import { sameReading, sourceMarks } from '../src/cad-source-balloon-contract.ts'

describe('原图气泡同页核对候选', () => {
  it.each([
    ['Z-d 8-∅18', 'Z-d 8-Ø18'],
    ['Z-d 8-∅18', '8 x Ø18'],
    ['Z-d 8-Ø18', '8 x Ø18'],
    ['Z-d 8-18', '8 × φ18.00'],
    ['Z - Ød：12 × 6.50', '12Xø6.5'],
    ['4–Φ10', '4-⌀10.0'],
    ['200×Ø0.50', 'Z-d 200-∅0.5'],
    ['D1 / PCD 160', 'PCD 160'],
    ['D1／PCD Ø160.00', 'PCD 160.0'],
    ['PCD: 86.500', 'pcd Φ86.5'],
    ['200', '∅200'],
    [' Ø 200.00 ', '200'],
    ['⌀80', 'ø80.0'],
    ['Φ132.50', 'φ132.5'],
    ['140.00', '140.0'],
    ['L 280.00', 'L 280'],
    ['D1 160.0', 'D1 160'],
    ['Ø999999999999.0000000000010', '999999999999.000000000001'],
    [' Ø20 +0.02/−0.01 mm ', 'Ø20 +0.02/−0.01 mm'],
  ])('允许双向核对 %s 和 %s', (left, right) => {
    expect(sameReading(left, right)).toBe(true)
    expect(sameReading(right, left)).toBe(true)
  })

  it.each([
    ['', '  '], ['Ø', ''], ['ØØ18', 'Ø18'], ['1 60', '160'],
    ['L 200', '∅200'], ['D 200', '200'], ['D1 160', 'D2 160'], ['L2 140', 'L 140'],
    ['D1 160', 'PCD 160'], ['D1 160', 'D1 / PCD 160'], ['D2 / PCD 160', 'PCD 160'],
    ['D1 160', 'd1 160'], ['PCD Ø0.0', 'PCD 0'], ['PCD 1 60', 'PCD 160'],
    ['PCD 160', 'Ø160'], ['PCD 160', '160'], ['D1 / PCD 160', 'PCD 160.01'],
    ['R18', 'Ø18'], ['SR18', 'R18'], ['45°', '45'], ['2×45°', '2×Ø45'],
    ['8-18', '8-Ø18'], ['8-18', 'Z-d 8-18'], ['8 x 18', '8 x Ø18'],
    ['8-Ø18', 'Ø18'], ['8-Ø18', '6×Ø18'], ['Z-d 8-Ø18', '8×Ø18.1'],
    ['1.5×Ø18', '1×Ø18'], ['0-Ø18', '0×Ø18'], ['8-Ø0', '8×Ø0.0'],
    ['201×Ø18', 'Z-d 201-18'], ['8 x O18', '8 x Ø18'], ['8-Ø1 8', '8-Ø18'],
    ['8×Ø18 通孔', '8×Ø18'], ['8×Ø18×25', '8×Ø18'], ['8×Ø18', '8×Ø18 mm'],
    ['Ø18 mm', 'Ø18 μm'], ['Ø18±0.1', 'Ø18'], ['Ø18±0.1', 'Ø18±0.2'],
    ['Ø18±0.1', '∅18±0.1'], ['Ø18 mm', '∅18 mm'], ['R18.0', 'R18'], ['45.0°', '45°'],
    ['8-Ø18 +0.03/-0.01', '8×Ø18'], ['PCD 160±0.1', 'PCD 160'], ['Ø18 H7', 'Ø18 h7'],
    ['Ø18.00.0', 'Ø18'], ['Ø100', 'Ø10'], ['999999999999.000000000001', '999999999999'],
  ])('分开保留 %s 和 %s', (left, right) => {
    expect(sameReading(left, right)).toBe(false)
    expect(sameReading(right, left)).toBe(false)
  })

  it('保留独立气泡及人工关联前后的编号、当前读数和原文', () => {
    const main = { serial: 1, x: .2, y: .3, text: 'Z-d 8-∅18', original: 'Z-d 8-∅18', checked: false }
    const ref = { serial: 7, x: .6, y: .7, text: '8 x Ø18.0', original: '8 x Ø18', checked: true }
    expect(sourceMarks.parse([main, ref])).toStrictEqual([main, ref])
    const linked = [{ ...main, references: [ref] }]
    expect(sourceMarks.parse(linked)).toStrictEqual(linked)
    expect(sourceMarks.safeParse([{ ...main, references: [{ ...ref, text: '8-18' }] }]).success).toBe(false)
  })
})
