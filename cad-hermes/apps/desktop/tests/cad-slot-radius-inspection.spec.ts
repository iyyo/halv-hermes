/** 用两段不同槽宽的阀杆验证同一张图内的半径布局和关联。 */
import { expect, it } from 'vitest'
import { validatedInspectionDrawing } from '../src/cad-inspection-read.ts'
import { parseLocalDrawing } from '../src/cad-local-drawing.ts'
import { stemVersion } from '../src/cad-part-version.ts'
import { stemInspection, stemManifest } from '../src/cad-stem-manifest.ts'

const drawingId = '5ab76708-0b5e-47ea-a4ad-1b89578a1493'

function slotSheet() {
  const slot = { width: 6, totalLength: 30, offset: 16, depth: 4, face: 'front', original: '正面键槽' }
  const stem = stemVersion.parse({ drawingId, recipe: { units: 'mm', segments: [
    { length: 72, diameter: 48, slot }, { length: 86, diameter: 36, slot: { ...slot, width: 7.001 } },
  ] } })
  const drawing = parseLocalDrawing(JSON.stringify(stemManifest(stem.recipe, drawingId)))
  const inspection = stemInspection(stem.recipe, drawingId)
  const sheet = { stem, inspection, versionId: drawingId, drawing: { ...drawing, drawing_id: drawingId } }
  return { sheet, drawing, readback: undefined, bytes: Buffer.alloc(0) }
}

function oldRadius({ sheet, drawing }: ReturnType<typeof slotSheet>, segment: 1 | 2) {
  const id = `stem-detail-${segment}-slot`
  const radius = drawing.entities.find(row => row.id === id + '-radius-dimension')
  const requirement = drawing.requirements?.find(row => row.id === 'req-' + id + '-radius')
  const item = sheet.inspection.characteristics.find(row => row.dimensionId === radius?.id)
  if (radius?.type !== 'radius_dimension' || !requirement || !item) throw new Error('缺少键槽参考半径')
  const current = { base: radius.base, point: radius.point, statement: requirement.statement }
  const [x, y] = radius.center
  const dx = segment === 1 ? 9.8 : 10.1003
  const dy = segment === 1 ? 30.5 : 24.5
  const ratio = radius.expected / Math.hypot(dx, dy)
  radius.base = [x + dx, y - dy]
  radius.point = [x + dx * ratio, y - dy * ratio]
  requirement.statement = `轴段 ${segment} · 轴向长圆键槽 正面  槽长按两端外缘计 · 槽端半径 ${radius.expected} mm`
  item.statement = requirement.statement
  return { radius, requirement, item, current }
}

it('双槽旧版按固定间距回读整数和小数半径，新出图仍按文字长度留空', () => {
  const source = slotSheet()
  const first = oldRadius(source, 1)
  const second = oldRadius(source, 2)
  expect(first.current.base[1]).toBe(55.5)
  expect(second.current.base[1]).toBe(62.5)
  expect(second.current.statement).toBe('轴段 2 · 槽端半径由槽宽 7.001 mm 折半得出')
  const { sheet } = validatedInspectionDrawing(source)
  expect(sheet.characteristics.filter(row => row.name === '槽端半径')).toMatchObject([
    { nominal: 3, reference: true, positions: [], statement: first.requirement.statement },
    { nominal: 3.5005, reference: true, positions: [], statement: second.requirement.statement },
  ])
})

it('旧版有回读时，文字定位点必须与同一槽的引线一致', () => {
  const source = slotSheet()
  const slots = [oldRadius(source, 1), oldRadius(source, 2)]
  const dimensions = slots.map(({ radius }, index) => ({
    dimensionId: radius.id, value: radius.expected, handle: String(101 + index), anchor: structuredClone(radius.base),
  }))
  const files = { ...source, readback: { schemaVersion: 1 as const, dwgSha256: 'a'.repeat(64), dimensions } }
  const result = validatedInspectionDrawing(files)
  expect(result.sheet.characteristics.find(row => row.name === '槽端半径')?.readback?.handle).toBe('101')
  const first = dimensions[0]
  if (!first) throw new Error('缺少首槽回读')
  first.anchor[1] += 1
  expect(() => validatedInspectionDrawing(files)).toThrow('槽端半径回读位置')
})

it.each(['两槽异版', '新版引线', '新版原始要求', '新版检验项', '移动引线', '错槽实例', '错槽图元', '伪造测点'])(
  '拒绝旧版键槽中的%s', (change) => {
    const source = slotSheet()
    const { radius, item, requirement, current } = oldRadius(source, 1)
    if (change !== '两槽异版') oldRadius(source, 2)
    if (change === '新版引线') Object.assign(radius, { base: current.base, point: current.point })
    if (change === '新版原始要求') requirement.statement = current.statement
    if (change === '新版检验项') item.statement = current.statement
    if (change === '移动引线') {
      const [x, y] = radius.center
      radius.base = [x + (radius.base[0] - x) * 1.1, y + (radius.base[1] - y) * 1.1]
    }
    if (change === '错槽实例') item.instanceIds = ['stem-detail-2-slot']
    if (change === '错槽图元') {
      requirement.entities[0] = 'stem-detail-2-slot-right-arc-plan'
      Object.assign(item, { entityIds: requirement.entities })
    }
    if (change === '伪造测点') item.positions.push({ id: item.id + '/1', instanceId: item.featureId })
    expect(() => validatedInspectionDrawing(source)).toThrow('槽端半径')
  },
)
