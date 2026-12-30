import { expect, it } from 'vitest'
import { flangeInspection } from '../src/cad-flange-inspection.ts'
import { flangeManifest, flangeVersion } from '../src/cad-flange-manifest.ts'
import { parseLocalDrawing } from '../src/cad-local-drawing.ts'

const drawingId = '6de31263-2a85-4d41-affc-2618259e944d'
const angleId = 'pattern-g1-angle-dimension'
const extra = { id: 'g7', holeCount: 4, holeDiameter: 10, pitchDiameter: 118,
  startAngleDegrees: -290, direction: 'counterclockwise' }

function fixture(startAngleDegrees: number, grouped = false) {
  const version = flangeVersion.parse({ drawingId, recipe: {
    units: 'mm', outerDiameter: 220, boreDiameter: 64, holeCount: 6, holeDiameter: 14,
    pitchDiameter: 176, startAngleDegrees, direction: 'clockwise',
    ...(grouped && { thickness: 24, additionalGroups: [extra] }),
  } })
  const read = (patterns: boolean) => parseLocalDrawing(JSON.stringify(flangeManifest(version, patterns)))
  const drawing = read(true)
  const inspect = () => flangeInspection(drawingId, version, drawing)
  const legacy = flangeInspection(drawingId, version, read(false))
  return { drawing, inspect, legacy }
}

it.each([30, -30, 330, -330, 0.01, -179.99])('首孔 %s° 按有符号短弧标注，检验位置与旧版一致', (angle) => {
  const { drawing, inspect, legacy } = fixture(angle)
  drawing.entities.reverse()
  drawing.requirements?.reverse()
  const item = drawing.entities.find(row => row.id === angleId)
  if (item?.type !== 'angular_dimension') throw new Error('缺少首孔角')
  const signed = Math.abs(angle) > 180 ? angle - Math.sign(angle) * 360 : angle
  const [axis, first] = signed > 0 ? [item.start, item.end] : [item.end, item.start]
  expect(axis[1]).toBe(item.center[1])
  expect(axis[0]).toBeGreaterThan(item.center[0])
  expect(Math.atan2(first[1] - item.center[1], first[0] - item.center[0]) * 180 / Math.PI).toBeCloseTo(signed, 8)
  expect(item.expected).toBe(Math.abs(signed))
  expect(inspect()).toEqual(legacy)
  for (const point of [item.start, item.end, item.base, item.center]) point[0] += 1
  expect(inspect).toThrow('首孔角')
})

it.each([0, -360, 360, 180, -180, 0.009, 179.999, 12.123456789])('首孔 %s° 无原生读数，拒绝伪造说明', (angle) => {
  const { drawing, inspect, legacy } = fixture(angle)
  const rows = drawing.entities.filter(item => item.id?.startsWith('pattern-'))
  expect(rows.map(row => row.type)).toEqual(angle % 360 === 0 ? [] : ['text'])
  expect(inspect()).toEqual(legacy)
  const note = rows[0]
  if (note?.type === 'text') note.text += '错误'
  else drawing.entities.push({ id: 'pattern-g1-note', type: 'text', text: '错误', insert: [1, 1], height: 2 })
  expect(inspect).toThrow('首孔角')
})

it('附加组沿用原组号，缺一整组示意也拒绝', () => {
  const { drawing, inspect, legacy } = fixture(-20, true)
  expect(inspect()).toEqual(legacy)
  expect(drawing.entities.find(item => item.id === 'pattern-g7-angle-dimension')).toMatchObject({ expected: 70 })
  drawing.entities = drawing.entities.filter(item => !item.id?.startsWith('pattern-g7-'))
  drawing.requirements = drawing.requirements?.filter(item => item.id !== 'pattern-g7-angle')
  expect(inspect).toThrow('首孔角')
})

it('方向示意逐项校验线、图层、说明、参考范围、来源和首孔关联', () => {
  const { drawing, inspect } = fixture(40)
  const note = drawing.entities.find(item => item.id === 'pattern-g1-note')
  const line = drawing.entities.find(item => item.id === 'pattern-g1-first')
  const reference = drawing.requirements?.find(item => item.id === 'pattern-g1-angle')
  const pitch = drawing.requirements?.find(item => item.id === 'pitch')
  if (line?.type !== 'line' || note?.type !== 'text' || !reference || !pitch) throw new Error('示意缺失')
  for (const item of [line, note, reference]) {
    const original = item.source
    item.source = 'flange.recipe.direction'
    expect(inspect).toThrow('首孔角')
    item.source = original
  }
  for (const change of [{ scope: 'required' }, { statement: '错误' }, { entities: ['hole-1-of-6', angleId] }]) {
    const original = { ...reference }
    Object.assign(reference, change)
    expect(inspect).toThrow('首孔角')
    Object.assign(reference, original)
  }
  pitch.entities.push(angleId)
  expect(inspect).toThrow('首孔角')
  pitch.entities.pop()
  line.layer = 'NOTES'
  expect(inspect).toThrow('首孔角')
  line.layer = 'DIMENSIONS'
  line.end[0] += 1
  expect(inspect).toThrow('首孔角')
})
