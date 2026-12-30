import { expect, it } from 'vitest'
import { flangeManifest, type FlangeVersion } from '../src/cad-flange-manifest.ts'
import { flangeInspection } from '../src/cad-flange-inspection.ts'
import { validatedInspectionDrawing } from '../src/cad-inspection-read.ts'
import { parseLocalDrawing } from '../src/cad-local-drawing.ts'

const drawingId = '55b08e4f-8305-4ebc-a3af-e08945181154'
const base: FlangeVersion['recipe'] = {
  units: 'mm', outerDiameter: 200, boreDiameter: 60, pitchDiameter: 160, holeCount: 4, holeDiameter: 12,
  startAngleDegrees: 0, direction: 'clockwise',
}

function sample(changes: Partial<typeof base> = {}, withPitch = true) {
  const flange = { drawingId, recipe: { ...base, ...changes } }
  const drawing = parseLocalDrawing(JSON.stringify(flangeManifest(flange, true, withPitch)))
  const inspection = flangeInspection(drawingId, flange, drawing)
  const sheet = { versionId: drawingId, flange, drawing: { ...drawing, drawing_id: drawingId }, inspection }
  const read = () => validatedInspectionDrawing({ sheet, drawing, readback: undefined, bytes: Buffer.alloc(0) })
  return { inspection, drawing, read }
}

it.each([4, 8])('%i 孔端视主分度圆只作参考，孔径逐孔、分度圆按组检验', (holeCount) => {
  const { drawing, inspection, read } = sample({ holeCount })
  expect(drawing.entities.filter(row => row.type === 'circle')).toHaveLength(holeCount + 3)
  expect(drawing.entities.find(row => row.id === 'pitch-circle')).toMatchObject({
    layer: 'CENTER', center: [0, 0], radius: 80,
  })
  expect(inspection.instances).toHaveLength(holeCount + 2)
  const rows = read().sheet.characteristics
  expect(rows).toHaveLength(4)
  expect(rows.flatMap(row => row.positions)).toHaveLength(holeCount + 3)
  expect(sample({ holeCount }, false).read().sheet.characteristics).toHaveLength(4)
})

it('盲法兰和带剖面的法兰各保留一个主分度圆', () => {
  for (const changes of [{ kind: 'blind' as const, boreDiameter: 0 }, { thickness: 20 }]) {
    const { drawing } = sample(changes)
    expect(drawing.entities.filter(row => row.id === 'pitch-circle')).toHaveLength(1)
  }
})

it.each([110, 160])('附加孔组 Ø%i 按组关联各自的分度圆', (pitchDiameter) => {
  const { inspection } = sample({ additionalGroups: [{
    id: 'g2', holeCount: 4, pitchDiameter, holeDiameter: 8, startAngleDegrees: 45, direction: 'clockwise',
  }] })
  const links = inspection.characteristics.filter(row => row.dimensionId.endsWith('pitch-dimension'))
    .map(row => [row.dimensionId, row.entityIds?.filter(id => id.endsWith('pitch-circle'))])
  expect(links).toEqual([['pitch-dimension', ['pitch-circle']], ['g2-pitch-dimension', ['g2-pitch-circle']]])
})

it.each([{ radius: 81 }, { layer: 'HOLES' }, { center: [0, 1] }, { source: 'other' }])(
  '重开时拒绝被修改的主分度圆 %o', (change) => {
    const { drawing, read } = sample()
    const circle = drawing.entities.find(row => row.id === 'pitch-circle')
    if (!circle) throw new Error('缺少主分度圆')
    Object.assign(circle, change)
    expect(read).toThrow(/分度圆|端视圆/u)
  },
)

it('拒绝检验快照遗漏分度圆', () => {
  const { inspection, read } = sample()
  const pitch = inspection.characteristics.find(row => row.dimensionId === 'pitch-dimension')
  if (!pitch?.entityIds) throw new Error('缺少分度圆关联')
  pitch.entityIds = pitch.entityIds.filter(id => id !== 'pitch-circle')
  expect(read).toThrow('分度圆')
})

it.each([[1994, 0], [1990, 30]] as const)('%i 孔已用满图元额度时保留全部加工图元', (holeCount, startAngleDegrees) => {
  const recipe = { ...base, holeCount, startAngleDegrees, holeDiameter: 0.1 }
  const { entities } = flangeManifest({ drawingId, recipe })
  expect(entities).toHaveLength(2000)
  expect(entities.filter(item => item.layer === 'HOLES')).toHaveLength(holeCount)
  expect(entities.some(item => item.id === 'pitch-circle')).toBe(false)
})
