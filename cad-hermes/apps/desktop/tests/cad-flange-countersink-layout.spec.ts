/** 单组锥形沉孔原生角度避让前后的整版回读。 */
import { expect, it } from 'vitest'
import { flangeInspection } from '../src/cad-flange-inspection.ts'
import { flangeManifest } from '../src/cad-flange-manifest.ts'
import { parseLocalDrawing } from '../src/cad-local-drawing.ts'

const drawingId = 'c3dfc57e-48c2-46a3-ae53-7a645e99147e'
const angleId = 'countersink-angle-dimension'
const diameterId = 'countersink-diameter-dimension'
const noteId = 'countersink-note'
const even = { face: 'front', holeCount: 6, angleDegrees: 90, arcY: -233.14213562373095 } as const
const odd = { face: 'front', holeCount: 5, angleDegrees: 82.5, arcY: -232.76373348913057 } as const

function layouts({ face, holeCount, angleDegrees, arcY }: {
  face: 'front' | 'back'
  holeCount: number
  angleDegrees: number
  arcY: number
}) {
  const recipe = {
    units: 'mm', kind: 'blind', outerDiameter: 200, boreDiameter: 0, pitchDiameter: 150, holeDiameter: 12,
    holeCount, thickness: 22, startAngleDegrees: 17, direction: 'clockwise',
    countersink: { diameter: 20, angleDegrees, face },
  } as const
  const version = { drawingId, recipe }
  const current = parseLocalDrawing(JSON.stringify(flangeManifest(version)))
  const original = structuredClone(current)
  const angle = original.entities.find(item => item.id === angleId)
  const diameter = original.entities.find(item => item.id === diameterId)
  const note = original.entities.find(item => item.id === noteId)
  if (angle?.type !== 'angular_dimension' || diameter?.type !== 'linear_dimension' || note?.type !== 'text') {
    throw new Error('缺少锥形沉孔标注')
  }
  angle.base[1] = arcY
  diameter.base[1] = face === 'front' ? -239 : -183
  note.insert[1] = -263
  return { version, current, original, angle }
}

it.each([
  even,
  { face: 'back', holeCount: 4, angleDegrees: 60, arcY: -190.32050807568876 },
  odd,
  { ...odd, angleDegrees: 165, arcY: -237.76976462992758 },
] as const)('回读 $holeCount 孔 $face $angleDegrees° 的整套旧标注并保留逐孔测点', (layout) => {
  const { version, original, current } = layouts(layout)
  original.entities.reverse()
  const drawing = parseLocalDrawing(JSON.stringify(original))
  const inspection = flangeInspection(drawingId, version, drawing)
  expect(inspection).toEqual(flangeInspection(drawingId, version, current))
  const angle = inspection.characteristics.find(item => item.dimensionId === angleId)
  expect(angle?.nominal).toBe(layout.angleDegrees)
  expect(angle?.positions).toHaveLength(layout.holeCount)
  expect(drawing.entities).toEqual(original.entities)
})

it('跨运行时保留原文件的孔心末位，拒绝不同心的沉孔和实际位移', () => {
  const { version, original } = layouts(odd)
  const id = 'hole-3-of-5'
  const hole = original.entities.find(row => row.id === id)
  const mouth = original.entities.find(row => row.id === 'countersink-' + id)
  if (hole?.type !== 'circle' || mouth?.type !== 'circle') throw new Error('缺少同轴孔')
  const x = hole.center[0]
  const step = 2 ** (Math.floor(Math.log2(Math.abs(x))) - 52)
  hole.center[0] = x + step
  expect(() => flangeInspection(drawingId, version, original)).toThrow('锥形沉孔')
  mouth.center[0] = hole.center[0]
  const result = flangeInspection(drawingId, version, original)
  expect(result.instances.find(item => item.id === id)?.center[0]).toBe(x + step)
  hole.center[0] = x + 1e-8
  mouth.center[0] = hole.center[0]
  expect(() => flangeInspection(drawingId, version, original)).toThrow('锥形沉孔')
})

it('新出图使用避让布局，角度、大径和说明不能跨版拼接', () => {
  const { version, current, original } = layouts(odd)
  expect(current.entities.find(item => item.id === angleId)).toMatchObject({ base: [75, -236] })
  expect(current.entities.find(item => item.id === diameterId)).toMatchObject({ base: [75, -250] })
  expect(current.entities.find(item => item.id === noteId)).toMatchObject({ insert: [-40, -274] })
  for (const [source, target] of [[current, original], [original, current]] as const) {
    for (const id of [angleId, diameterId, noteId]) {
      const replacement = source.entities.find(item => item.id === id)
      if (!replacement) throw new Error('缺少图元 ' + id)
      const entities = target.entities.map(item => item.id === id ? replacement : item)
      expect(() => flangeInspection(drawingId, version, { ...target, entities })).toThrow('锥形沉孔')
    }
  }
})

it('旧版角度整体平移到对侧孔时拒绝，即使三点仍构成正确全角', () => {
  const { version, original, angle } = layouts(even)
  const shift = 2 * angle.center[0]
  for (const point of [angle.center, angle.start, angle.end, angle.base]) point[0] -= shift
  const drawing = parseLocalDrawing(JSON.stringify(original))
  expect(() => flangeInspection(drawingId, version, drawing)).toThrow('剖面锥口')
})

it.each([
  [angleId, { expected: 90 }],
  [angleId, { base: [75, odd.arcY + 1e-10] }],
  [diameterId, { expected: 19 }],
  ['hole-dimension', { base: [75, -180] }],
  ['countersink-hole-0-of-1', { center: [75, 0] }],
  ['cut-axis', { end: [0, 0] }],
] as const)('拒绝旧版图元 %s 的尺寸或几何替换', (id, changes) => {
  const { version, original } = layouts(odd)
  const item = original.entities.find(row => row.id === id)
  if (!item) throw new Error('缺少图元 ' + id)
  Object.assign(item, changes)
  expect(() => flangeInspection(drawingId, version, original)).toThrow('锥形沉孔')
})

it('旧版要求额外关联其他尺寸时拒绝', () => {
  const { version, original } = layouts(odd)
  const requirement = original.requirements?.find(item => item.id === 'countersink-angle')
  if (!requirement) throw new Error('缺少全角要求')
  requirement.entities.push(diameterId)
  expect(() => flangeInspection(drawingId, version, original)).toThrow('锥形沉孔')
})
