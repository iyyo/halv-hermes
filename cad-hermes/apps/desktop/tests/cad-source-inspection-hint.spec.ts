import { describe, expect, it } from 'vitest'
import { sourceInspectionHint } from '../src/cad-source-inspection-hint.ts'

const holes = { name: '孔径', point: '孔', count: 8 }

describe('14 份原图检验表 C 列的 28 种读数', () => {
  it.each(['Z-d 8-18', 'Z-d 8-∅18', 'Z-d 8-Ø18', '8-∅18', '8 x Ø18'])(
    '%s 给出孔组，保留待确认的单位和公差', (text) => {
      expect(sourceInspectionHint(text)).toStrictEqual(holes)
    },
  )

  it.each(['∅80', '∅132', '∅160', '∅200'])('%s 只给出直径', (text) => {
    expect(sourceInspectionHint(text)).toStrictEqual({ name: '直径' })
  })

  it.each(['L 280', 'L 310'])('%s 只给出长度', (text) => {
    expect(sourceInspectionHint(text)).toStrictEqual({ name: '长度' })
  })

  it('识别明确标出的 PCD', () => {
    expect(sourceInspectionHint('D1 / PCD 160')).toStrictEqual({ name: '分度圆直径' })
  })

  it.each([
    'D 200', 'D1 160', 'D2 132', 'D2 138', 'L2 140', 'b 24', 'b 20', 'f 2', 'f 3',
    '200', '160', '132', '2', '24', '280', '140',
  ])('%s 缺少特性或测点依据，保留空白', (text) => {
    expect(sourceInspectionHint(text)).toStrictEqual({})
  })
})

describe('孔组与单一尺寸', () => {
  it.each(['8 × Ø18', '8Xφ18', '8–Φ18', '8-⌀18', 'Z-Ød：8 × 18', ' Z - d  8 - 18.5 '])(
    '%s 允许排版及直径符号差异', (text) => {
      expect(sourceInspectionHint(text)).toStrictEqual(holes)
    },
  )

  it.each([1, 200])('接受明确标注的 %i 个孔', (count) => {
    expect(sourceInspectionHint(String(count) + '-Ø18 mm')).toStrictEqual({ ...holes, count, unit: 'mm' })
  })

  it('孔数只来自组标，公差作用在孔径上', () => {
    expect(sourceInspectionHint('8×Ø8.0±0.1 通孔')).toStrictEqual({
      ...holes, lowerLimit: '7.9', upperLimit: '8.1',
    })
    expect(sourceInspectionHint('Z-d 8-18 +0.05/−0.00 mm')).toStrictEqual({
      ...holes, unit: 'mm', lowerLimit: '18.00', upperLimit: '18.05',
    })
  })

  it.each([
    '', '8-18', '8 x 18', '8×18 mm', '2×45°', '8 + 8', '18 18', 'Ø18 Ø18', '∅18×∅18',
    'D1 8-18', 'BOM 8-Ø18', '8 × Ø18 垫圈', '8-Ø18 304', '序号 8 数量 18',
    '8×Ø18×25', 'Z-d 8-18 / 8-18', '0-Ø18', '201×Ø18', '1000-Ø18', '1.5×Ø18', '8-Ø0',
    'ØØ18', '角度 Ø18', 'L Ø18', 'Ø0', 'Ø-5±1', 'PCD Ø0.0', '8-Ø+10', 'Z-d 8--18',
  ])('%s 缺少完整且有效的单项标注', (text) => {
    expect(sourceInspectionHint(text)).toStrictEqual({})
  })

  it('只采用原文明确的特性和单位', () => {
    expect(sourceInspectionHint('Ø20 mm')).toStrictEqual({ name: '直径', unit: 'mm' })
    expect(sourceInspectionHint('孔径 Ø20')).toStrictEqual({ name: '孔径', point: '孔' })
    expect(sourceInspectionHint('PCD Ø86')).toStrictEqual({ name: '分度圆直径' })
    expect(sourceInspectionHint('45°')).toStrictEqual({ name: '角度', unit: '°' })
    expect(sourceInspectionHint('长度 20')).toStrictEqual({ name: '长度' })
    expect(sourceInspectionHint('Ra 1.6 µm')).toStrictEqual({ name: '表面粗糙度', unit: 'μm' })
    expect(sourceInspectionHint('Ra 1.6')).toStrictEqual({ name: '表面粗糙度' })
  })

  it('表头代号只保留独立可读的单位与偏差', () => {
    expect(sourceInspectionHint('D1 160±0.10 mm')).toStrictEqual({
      unit: 'mm', lowerLimit: '159.90', upperLimit: '160.10',
    })
    expect(sourceInspectionHint('L2 140 mm')).toStrictEqual({ unit: 'mm' })
  })
})

describe('原图分度圆、配合与参考尺寸', () => {
  it.each(['PCD Ø150', 'D1／PCD：⌀150.00', 'pcd Φ86,5'])('%s 与孔径分开', (text) => {
    expect(sourceInspectionHint(text)).toStrictEqual({ name: '分度圆直径' })
  })

  it.each(['Ø40 k6', '⌀32h7', 'φ25,00 js10', 'Ø30c2'])('%s 只建议轴径，不套用配合表', (text) => {
    expect(sourceInspectionHint(text)).toStrictEqual({ name: '轴径' })
  })

  it('配合只带原文标出的长度单位', () => {
    expect(sourceInspectionHint('Ø40 k6 mm')).toStrictEqual({ name: '轴径', unit: 'mm' })
    expect(sourceInspectionHint('Ø25 mm g6')).toStrictEqual({ name: '轴径', unit: 'mm' })
    expect(sourceInspectionHint('Ø800 µm h5')).toStrictEqual({ name: '轴径', unit: 'μm' })
  })

  it.each(['45°', '135°'])('%s 不推定为孔组角度', (text) => {
    expect(sourceInspectionHint(text)).toStrictEqual({ name: '角度', unit: '°' })
  })

  it.each([
    '(180)', '(R4.5005)', '（Ø40 k6）', '(PCD Ø150)', '(45°)', '(Ø20±0.1 mm)', '(4×Ø18)',
    '45°/135°', 'PCD Ø150 k6', 'PCD 4×Ø18', 'Ø150 PCD', '4×Ø18 k6', '孔径 Ø40 k6',
    '40 k6', 'Ø0 k6', 'Ø-40 k6', 'Ø40 K6', 'Ø40 H7/g6', 'Ø40 k', 'Ø40 k 6', 'Ø40 k19',
    'Ø40 xx6', 'Ø40 x6', 'Ø40 k6±0.1', 'Ø40 k6 h7', 'Ø40 k6°', 'Ø40° k6', 'Ø40 mm k6 μm',
  ])('%s 为参考值、缺证据或有冲突时留空', (text) => {
    expect(sourceInspectionHint(text)).toStrictEqual({})
  })
})

describe('原图形位公差框', () => {
  it.each([
    ['位置度 Ø0.1 A B', '位置度'],
    ['位置度 Ø0.05 A B C', '位置度'],
    ['位置度 ⌀.075 ZB', '位置度'],
    ['位置度 φ 0,030 C AA B', '位置度'],
    ['平面度 0.02', '平面度'],
  ])('%s 只提示特性名', (text, name) => {
    expect(sourceInspectionHint(text)).toStrictEqual({ name })
  })

  it.each([
    ['位置度 ∅0.080 mm B A', '位置度', 'mm'],
    ['位置度 Ø25µm CA X', '位置度', 'μm'],
    ['平面度 0,015mm', '平面度', 'mm'],
    ['平面度 12 um', '平面度', 'μm'],
  ])('%s 只附带原文明确的长度单位', (text, name, unit) => {
    expect(sourceInspectionHint(text)).toStrictEqual({ name, unit })
  })

  it.each([
    '位置度 Ø0.1', '位置度 0.1 A B', '位置度 Ø0.1A B', '位置度 Ø0.1 a B',
    '位置度 Ø0.1 A B A', '位置度 Ø0.1 AA AA', '位置度 Ø0.1 A B C D',
    '位置度 Ø0.1 A1', '位置度 Ø0.1 ABC', '位置度 Ø0.1 A-B', '位置度 Ø0.1 A/B',
    '位置度 Ø0 A', '位置度 Ø-0.1 A', '位置度 Ø1,234 A', '位置度 Ø0.1° A',
    '位置度 Ø0.1±0.01 A', '位置度 Ø0.1 A Ø18', '4×Ø18 位置度 Ø0.1 A B',
    'Ø0.1 A B', '位置度 Ø0.1 A B 平面度 0.02', '位置度 Ø0.1 mm μm A',
    '平面度 0.02 A', '平面度 Ø0.02', '平面度 0.000', '平面度 +0.02', '平面度 0.02°',
    '平面度 ≤0.02 mm', '平面度 0.02±0.01', '平面度 0.01 0.02', '平面度 0.1,2',
  ])('%s 残缺、冲突或多项混排时留空', (text) => {
    expect(sourceInspectionHint(text)).toStrictEqual({})
  })
})

describe('图示偏差的十进制定点换算', () => {
  it.each([
    ['9.5±0.1', '长度', '9.4', '9.6'],
    ['Ø44.45 +0.05/−0.00', '直径', '44.45', '44.50'],
    ['Ø36 +0/−0.5', '直径', '35.5', '36.0'],
    ['41.1 +0.20/−0', '长度', '41.10', '41.30'],
    ['35 +1/-0', '长度', '35', '36'],
    ['Ø40 +0.020/+0.005', '直径', '40.005', '40.020'],
    ['Ø40 -0.005/-0.020', '直径', '39.980', '39.995'],
    ['D1 Ø40 -0.005/-0.020', '直径', '39.980', '39.995'],
    ['SR5±0.1', '球半径', '4.9', '5.1'],
    ['R 3 +0.02/-0.01', '半径', '2.99', '3.02'],
    ['Ø20 ＋ 0.015 ／ − 0.010', '直径', '19.990', '20.015'],
    ['20 +0.2\n-0.05', '长度', '19.95', '20.20'],
    ['Ø18±.02', '直径', '17.98', '18.02'],
    ['L 280.000 ± 0.2', '长度', '279.800', '280.200'],
    ['0.1±0.20', '长度', '-0.10', '0.30'],
    ['-0.05±0.05', '长度', '-0.10', '0.00'],
    ['999999999998.999999999999±0.000000000001', '长度', '999999999998.999999999998', '999999999999.000000000000'],
  ])('%s 保留标称值与两项偏差中的最大精度', (text, name, lowerLimit, upperLimit) => {
    expect(sourceInspectionHint(text)).toStrictEqual({ name, lowerLimit, upperLimit })
  })

  it.each([
    ['22.5°±0.5°', '角度', '°', '22.0', '23.0'],
    ['90° +0.2° / -0.10°', '角度', '°', '89.90', '90.20'],
    ['45±1°', '角度', '°', '44', '46'],
    ['Ø20 mm ± 0.05', '直径', 'mm', '19.95', '20.05'],
    ['长度 10.00 ± 0.1 mm', '长度', 'mm', '9.90', '10.10'],
    ['12 μm +2/-1', '长度', 'μm', '11', '14'],
    ['Ø40 mm +18 μm/+2 μm', '直径', 'mm', '40.002', '40.018'],
    ['Ø40.00 mm +18.0 µm/-2 µm', '直径', 'mm', '39.9980', '40.0180'],
  ])('%s 采用标注中的单位', (text, name, unit, lowerLimit, upperLimit) => {
    expect(sourceInspectionHint(text)).toStrictEqual({ name, unit, lowerLimit, upperLimit })
  })

  it.each([
    '8-18', 'M42×1.5-6g', '8-M14', 'M12×1.5±0.1', 'Ra 1.6', 'Rz 6.3 μm', 'Ra 3.2±0.1',
    'Ø20 H7', 'Ø40 h7', 'H7/g6', 'Ø40 H7±0.02', 'Ø20.0～20.13', '20+0.05', '20 -0.1',
    '20 +0.2/0', '20 0.2/-0.1', '20 -0.1/+0.2', '20 ±-0.1', '20 ± 0.1%', '20±0.1×2',
    '20±0.1±0.2', '20±0.1 / 20±0.1', '20±1e-2', '20 mm±0.1 μm', 'Ø20±1°', '30°+1°/-1 mm',
    '1000000000000±1', '999999999999±1', '-999999999999±1', '1±0.0000000000001',
  ])('%s 不生成无依据、方向颠倒或超范围的限值', (text) => {
    const hint = sourceInspectionHint(text)
    expect(hint).not.toHaveProperty('lowerLimit')
    expect(hint).not.toHaveProperty('upperLimit')
  })
})

describe('原图使用小数逗号', () => {
  it.each([
    ['40,00±0,10 mm', '长度', 'mm', '39.90', '40.10'],
    ['90,00° +0,2° / -0,10°', '角度', '°', '89.90', '90.20'],
    ['Ø40,00 mm +18,0 µm/-2 µm', '直径', 'mm', '39.9980', '40.0180'],
    ['12,00 μm ±0,10', '长度', 'μm', '11.90', '12.10'],
    ['Ø40 +0,020/−0,005 mm', '直径', 'mm', '39.995', '40.020'],
    ['999999999998,999999999999±0,000000000001 mm', '长度', 'mm', '999999999998.999999999998', '999999999999.000000000000'],
  ])('%s 以原始小数位数计算上下限', (text, name, unit, lowerLimit, upperLimit) => {
    expect(sourceInspectionHint(text)).toStrictEqual({ name, unit, lowerLimit, upperLimit })
  })

  it('单边限保留尾零和方向', () => {
    expect(sourceInspectionHint('≥22,50°')).toStrictEqual({ name: '角度', unit: '°', lowerLimit: '22.50' })
    expect(sourceInspectionHint('孔径 ≤18,0000 mm')).toStrictEqual({
      name: '孔径', point: '孔', unit: 'mm', upperLimit: '18.0000',
    })
    expect(sourceInspectionHint('Ø40 mm 下偏差 −5,0 μm')).toStrictEqual({
      name: '直径', unit: 'mm', lowerLimit: '39.9950',
    })
  })

  it('区分数字内部的逗号和上下偏差标签之间的逗号', () => {
    for (const text of ['8×Ø18 上偏差 +0,020,下偏差 0,00 mm', '8×Ø18 上偏差 +0.020,下偏差 0.00 mm']) {
      expect(sourceInspectionHint(text)).toStrictEqual({ ...holes, unit: 'mm', lowerLimit: '18.000', upperLimit: '18.020' })
    }
  })

  it.each([
    '1,234 mm', '≤12,345 mm', 'Ø100,000±0,10 mm', '1,234,567 mm', 'Ø40 mm 上偏差 +1,234 μm',
    '40±1,000 mm', '40 +0,02/-12,345 mm', '1,234.56 mm', '1.234,56 mm', '1 234,56 mm',
    '40.00±0,10 mm', '40,00±0.10 mm', '90° +0,2°/-0.10°', 'Ø40 mm 下偏差 -0,1,上偏差 +0.2',
    '40,0,1±0,10 mm', '40, 00±0,1 mm', '40±0,0000000000001 mm', '40,00±0,1° mm',
  ])('%s 分组有歧义、分隔符混用或标注无效时不建议限值', (text) => {
    expect(sourceInspectionHint(text)).toStrictEqual({})
  })
})

describe('原图明确标出的偏差方向和单边限', () => {
  it('按上下偏差标签取值，保留零偏差和标注精度', () => {
    expect(sourceInspectionHint('8×Ø18 上偏差 +0.020 下偏差 0 mm')).toStrictEqual({
      ...holes, unit: 'mm', lowerLimit: '18.000', upperLimit: '18.020',
    })
    expect(sourceInspectionHint('Ø40 mm 下偏差：−8 μm，上偏差：+2 μm')).toStrictEqual({
      name: '直径', unit: 'mm', lowerLimit: '39.992', upperLimit: '40.002',
    })
    expect(sourceInspectionHint('L 280.0 上偏差 0.00 / 下偏差 −0.15')).toStrictEqual({
      name: '长度', lowerLimit: '279.85', upperLimit: '280.00',
    })
  })

  it('仅给出图示一侧，另一侧和公差依据留给人工确认', () => {
    expect(sourceInspectionHint('Ø40 mm 上偏差 -0.005')).toStrictEqual({
      name: '直径', unit: 'mm', upperLimit: '39.995',
    })
    expect(sourceInspectionHint('D2 132 下偏差 +0.10 mm')).toStrictEqual({
      unit: 'mm', lowerLimit: '132.10',
    })
    expect(sourceInspectionHint('Ø40 mm 下偏差 −5 μm')).toStrictEqual({
      name: '直径', unit: 'mm', lowerLimit: '39.995',
    })
  })

  it('包含等号的单侧极限直接使用标注值', () => {
    expect(sourceInspectionHint('L ≤ 280.00 mm')).toStrictEqual({
      name: '长度', unit: 'mm', upperLimit: '280.00',
    })
    expect(sourceInspectionHint('L≤280 mm')).toStrictEqual({
      name: '长度', unit: 'mm', upperLimit: '280',
    })
    expect(sourceInspectionHint('D2≥132.00 mm')).toStrictEqual({ unit: 'mm', lowerLimit: '132.00' })
    expect(sourceInspectionHint('R≤.50 mm')).toStrictEqual({ name: '半径', unit: 'mm', upperLimit: '0.50' })
    expect(sourceInspectionHint('≥ 22.50°')).toStrictEqual({
      name: '角度', unit: '°', lowerLimit: '22.50',
    })
    expect(sourceInspectionHint('≤Ø18.0 mm')).toStrictEqual({
      name: '直径', unit: 'mm', upperLimit: '18.0',
    })
  })

  it.each([
    'Ø40 上偏差 +0.01 上偏差 +0.02', 'Ø40 下偏差 +0.02 上偏差 +0.01',
    'Ø40 上偏差 0.1 下偏差 -0.1', 'Ø40 上偏差 +0.1 下偏差', 'Ø40 下偏差 -0.2 /',
    'Ø40 mm +0.1', 'Ø40 +0.1 -0.2', '≤8×Ø18', '≤20±0.1 mm', '≥20 +0.2/-0.1',
    '<20 mm', '>20 mm', '1:2', '比例 1:4 Ø20±0.1', 'Ø20 2:1', '1:2 上偏差 +0.1',
    'R≤-1 mm', 'SR≤0 mm', 'Ø≤0 mm',
    'Ø999999999999 上偏差 +1', 'L 1 下偏差 -0.0000000000001',
  ])('%s 缺少可靠的限值依据', (text) => {
    const hint = sourceInspectionHint(text)
    expect(hint).not.toHaveProperty('upperLimit')
    expect(hint).not.toHaveProperty('lowerLimit')
  })

  it.each([
    'D2 132±0.2°', 'L2 140° +0.2°/-0.1°', '角度 30 下偏差 −0.2 mm', '角度 30±2 μm', 'R≤3°',
    'Ø40 mm 上偏差 +0.02 mm 下偏差 -5 μm', '90° 上偏差 +0.2° 下偏差 −0.1 mm',
  ])('%s 标注量纲冲突，留给人工核对', (text) => {
    expect(sourceInspectionHint(text)).toStrictEqual({})
  })

  it('未注明标称单位时，偏差的微米单位不能决定标称尺寸的量级', () => {
    expect(sourceInspectionHint('Ø40 +18μm/-2μm')).toStrictEqual({ name: '直径' })
    expect(sourceInspectionHint('8×Ø18±5 µm')).toStrictEqual(holes)
    expect(sourceInspectionHint('Ø40 μm +18μm/-2μm')).toStrictEqual({
      name: '直径', unit: 'μm', lowerLimit: '38', upperLimit: '58',
    })
  })
})
