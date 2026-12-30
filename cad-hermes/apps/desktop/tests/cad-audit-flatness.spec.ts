/** MY05 法兰基体平面度按图版配方复核。 */
import { expect, it } from 'vitest'
import { auditAnnotations } from '../src/cad-audit-annotations.ts'
import { flatnessAnnotation } from '../src/cad-balloon-geometry.ts'
import { flangeInspection } from '../src/cad-flange-inspection.ts'
import { flangeManifest, flangeVersion } from '../src/cad-flange-manifest.ts'
import { parseLocalDrawing } from '../src/cad-local-drawing.ts'
import { readbackSchema } from '../src/cad-readback.ts'

const drawingId = '637d462d-3061-40ec-a69b-a439544eb092'
const versionId = '55b08e4f-8305-4ebc-a3af-e08945181154'
const dimensionId = 'flatness-dimension'
const base = {
  units: 'mm', outerDiameter: 200, boreDiameter: 100, pitchDiameter: 150, holeDiameter: 18,
  holeCount: 4, startAngleDegrees: 30, direction: 'counterclockwise', thickness: 24,
}

function snapshot(recipe: object) {
  const flange = flangeVersion.parse({ drawingId, recipe })
  const drawing = parseLocalDrawing(JSON.stringify(flangeManifest(flange)))
  const inspection = structuredClone(flangeInspection(versionId, flange, drawing))
  const dimensions = drawing.entities.flatMap((row, index) => {
    const id = row.id
    if (row.type === 'feature_control_frame') {
      return [{ dimensionId: id, handle: 'F5', value: Number(row.cells[1].value), anchor: flatnessAnnotation(row).label.at }]
    }
    if (row.type !== 'linear_dimension' && row.type !== 'angular_dimension') return []
    return [{ dimensionId: id, handle: (256 + index).toString(16), value: row.expected, anchor: row.base }]
  })
  const readback = readbackSchema.parse({ schemaVersion: 1, dwgSha256: 'a'.repeat(64), dimensions })
  const sheet = { versionId, flange, inspection, drawing: { ...drawing, drawing_id: drawingId } }
  return { bytes: Buffer.alloc(0), sheet, drawing, readback }
}

function fixture(face = 'front') {
  const data = snapshot({ ...base, raisedFace: { face: 'front', height: 2, diameter: 120 },
    flatness: { face, tolerance: 0.02, original: '基体正面平面度 0.020 mm' } })
  const { entities, requirements } = data.drawing
  const item = data.sheet.inspection.characteristics.find(row => row.dimensionId === dimensionId)!
  const requirement = requirements!.find(row => row.id === 'flatness')!
  const leader = entities.find(row => row.type === 'leader')!
  const frame = entities.find(row => row.type === 'feature_control_frame')!
  const profile = entities.find(row => row.id === leader.targetId)
  const label = entities.find(row => row.id === 'section-' + face)
  const reading = data.readback.dimensions.find(row => row.dimensionId === dimensionId)!
  if (profile?.type !== 'polyline' || label?.type !== 'text') throw new Error('缺少 A-A 基体受控面')
  return { data, item, requirement, leader, frame, profile, label, reading }
}

it.each(['front', 'back'])('RF 法兰按 %s 面控制，保留原注法，图元和读数乱序也可核对', (face) => {
  const { data } = fixture(face)
  data.drawing.entities.reverse()
  data.readback.dimensions.reverse()
  data.sheet.inspection.characteristics.reverse()
  expect(auditAnnotations(data)).toEqual([])
})

it('清单、图面与回读一起改为 0.2 时仍按原配方 0.02 定位公差框和句柄', () => {
  const { data, item, requirement, frame, reading } = fixture()
  item.nominal = reading.value = 0.2
  frame.cells[1].value = '0.2'
  requirement.statement = item.statement = '基体正面平面度 0.2 mm'
  const issues = auditAnnotations(data)
  expect(issues).toMatchObject([{ category: 'review', title: '基体平面度待核' }])
  const [issue] = issues
  expect(issue?.location).toContain('A-A 全剖')
  expect(issue?.location).toContain(dimensionId)
  expect(issue?.location).toContain('句柄 F5')
  for (const text of ['基体正面平面度 0.02 mm', '图面要求', '检验特性', '公差框', '回读值 0.2 mm']) {
    expect(issue?.detail).toContain(text)
  }
})

it('同值换面不能沿用旧面的特性、测点和引线', () => {
  const { data } = fixture()
  data.sheet.flange.recipe.flatness!.face = 'back'
  const [issue] = auditAnnotations(data)
  for (const text of ['基体背面平面度 0.02 mm', '检验特性', '引线', '图面要求']) expect(issue?.detail).toContain(text)
})

it.each<[string, (sample: ReturnType<typeof fixture>) => void]>([
  ['图版', ({ data }) => { data.sheet.inspection.versionId = drawingId }],
  ['检验特性', ({ item }) => { item.source.original = null }],
  ['测点', ({ item }) => { item.positions.length = 0 }],
  ['检验特性', ({ item }) => { item.entityIds = ['section-back'] }],
  ['基体', ({ data }) => { data.sheet.inspection.features = data.sheet.inspection.features.filter(f => f.id !== 'body') }],
  ['图面要求', ({ requirement }) => { requirement.scope = 'reference' }],
  ['受控面', ({ label }) => { label.text = '背面' }],
  ['受控面', ({ profile, leader }) => { profile.points[leader.edgeIndex!]![1] -= 2 }],
  ['引线', ({ leader }) => { leader.point[0] += 0.1 }],
  ['引线', ({ leader }) => { leader.annotationId = 'thickness-dimension' }],
  ['公差框', ({ frame }) => { frame.cells[0].symbol = 'straightness' }],
  ['公差框', ({ frame }) => { frame.insert[0] += 1 }],
  ['回读位置', ({ reading }) => { reading.anchor[1] += 1 }],
  ['回读值', ({ reading }) => { reading.value = 0.2 }],
])('单独篡改 %s 时可定位异常', (detail, change) => {
  const sample = fixture()
  change(sample)
  const findings = auditAnnotations(sample.data)
  expect(findings).toHaveLength(1)
  expect(findings[0]?.detail).toContain(detail)
})

it('检验特性重复、要求和引线缺失、框重复及读数缺漏逐项提示', () => {
  const { data, item, leader, frame, reading } = fixture()
  data.sheet.inspection.characteristics.push(item)
  data.drawing.requirements = data.drawing.requirements?.filter(row => row.id !== 'flatness')
  data.drawing.entities = data.drawing.entities.filter(row => row !== leader)
  data.drawing.entities.push(frame)
  data.readback.dimensions = data.readback.dimensions.filter(row => row !== reading)
  const [issue] = auditAnnotations(data)
  for (const text of ['检验特性', '图面要求', '引线', '公差框', '回读']) expect(issue?.detail).toContain(text)
  expect(issue?.location).not.toContain('句柄')
})

it('整份回读缺失时仍核对清单，单独缺少检验特性可定位，不推断读数或句柄', () => {
  const { data, item } = fixture()
  const history = { ...data, readback: undefined }
  expect(auditAnnotations(history)).toEqual([])
  data.sheet.inspection.characteristics = data.sheet.inspection.characteristics.filter(row => row !== item)
  const [issue] = auditAnnotations(history)
  expect(issue?.detail).toContain('检验特性缺失')
  expect(issue?.detail).not.toContain('回读')
  expect(issue?.location).not.toContain('句柄')
})

it('无平面度的旧端视图和全剖图不提示', () => {
  const legacy = snapshot({ ...base, thickness: undefined })
  expect(auditAnnotations({ ...legacy, readback: undefined })).toEqual([])
  expect(auditAnnotations(snapshot(base))).toEqual([])
})

it.each(['引线', '公差框', '图面要求', '检验特性', '回读'])('移除平面度后单独残留%s可定位', (label) => {
  const { item, requirement, leader, frame, reading } = fixture()
  const data = snapshot(base)
  if (label === '引线') data.drawing.entities.push(leader)
  if (label === '公差框') data.drawing.entities.push(frame)
  if (label === '图面要求') data.drawing.requirements!.push(requirement)
  if (label === '检验特性') data.sheet.inspection.characteristics.push({ ...item, dimensionId: 'old-frame' })
  if (label === '回读') data.readback.dimensions.push(reading)
  const [issue] = auditAnnotations(data)
  expect(issue?.detail).toContain('未指定')
  expect(issue?.detail).toContain(label)
  if (label === '回读') expect(issue?.location).toContain('句柄 F5')
})
