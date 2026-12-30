/** MY06 · 阀杆主视轴肩、旧图对照与同号重放。 */
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { drawingInputHash, matchesStemDrawing } from '../src/cad-drawing-replay.ts'
import { readInspection } from '../src/cad-inspection-read.ts'
import { createLocalCadChannel, parseLocalDrawing } from '../src/cad-local-drawing.ts'
import { entityBounds } from '../src/cad-sheet-bounds.ts'
import { stemInspection, stemManifest, stemRecipe } from '../src/cad-stem-manifest.ts'

const drawingId = randomUUID()
const left = { id: 'left', length: 55.001, diameter: 30 }
const guide = { id: 'guide', length: 90, diameter: 40, designation: 'k6' }
const right = { id: 'right', length: 40, diameter: 24 }
const chamfer = { size: 2, angleDegrees: 45, original: 'C1' } as const
const ends = [{ ...left, chamfer }, guide, { ...right, chamfer: { size: 1.25, angleDegrees: 45 } }]
const slot = { face: 'front', offset: 0.001, totalLength: 89.998, width: 8, depth: 4 }
const shoulders = [
  { id: 'stem-shoulder-1', type: 'line', layer: 'OUTLINE', start: [55.001, -15], end: [55.001, 15] },
  { id: 'stem-shoulder-2', type: 'line', layer: 'OUTLINE', start: [145.001, -12], end: [145.001, 12] },
]

function draw(segments: object[]) {
  const recipe = stemRecipe.parse({ units: 'mm', segments })
  const drawing = parseLocalDrawing(JSON.stringify(stemManifest(recipe, drawingId)))
  const lines = drawing.entities.filter(row => row.id?.startsWith('stem-shoulder-'))
  return { recipe, drawing, lines }
}

it('实心轴和双端倒角轴只补两段小径，轴肩线随轴段改长、改径移动', () => {
  for (const segments of [[left, guide, right], ends]) {
    const { drawing, lines } = draw(segments)
    expect(lines).toMatchObject(shoulders)
    const profile = drawing.entities.find(item => item.id === 'stem-profile')
    if (profile?.type !== 'polyline') throw new Error('缺少主视外轮廓')
    for (const line of shoulders) {
      expect(profile.points).toContainEqual(line.start)
      expect(profile.points).toContainEqual(line.end)
    }
  }
  const revised = draw([{ ...left, length: 60, diameter: 42 }, guide, { ...right, diameter: 22.001 }])
  expect(revised.lines).toMatchObject([
    { id: shoulders[0]?.id, start: [60, -20], end: [60, 20] },
    { id: shoulders[1]?.id, start: [150, -11.0005], end: [150, 11.0005] },
  ])
})

it('键槽、方头和底孔离轴肩仅 1 μm 时，分界线仍落在实心区间', () => {
  const square = { length: 55, side: 14, angleDegrees: 45 }
  const thread = {
    kind: 'internal', diameter: 8, pitch: 1.25, hand: 'right', grade: '6H', length: 12,
    drillDiameter: 6.8, drillDepth: 39, tipDepth: 0.999,
  }
  const { drawing, lines } = draw([{ ...left, square }, { ...guide, slot }, { ...right, thread }])
  expect(lines).toMatchObject(shoulders)
  const cuts = drawing.entities.filter(row => row.id?.includes('-main-'))
  expect(cuts.some(row => row.type === 'arc')).toBe(true)
  expect(cuts.some(row => row.layer === 'HIDDEN')).toBe(true)
  for (const cut of cuts) {
    const bounds = entityBounds(cut)
    if (!bounds) throw new Error('缺少主视加工轮廓范围')
    for (const x of [55.001, 145.001]) expect(bounds[2] < x || bounds[0] > x).toBe(true)
  }
  expect(() => draw([left, { ...guide, slot: { ...slot, totalLength: 89.999 } }, right])).toThrow('槽左边距')
  expect(() => draw([left, guide, { ...right, thread: { ...thread, tipDepth: 1 } }])).toThrow('钻尖')
  expect(() => draw([{ ...left, square: { ...square, length: left.length } }, guide, right])).toThrow('方头长度')
})

it('大轴径与分界线围成的矩形不作为图框，显式图框仍拦截越界', () => {
  const { drawing, lines } = draw([{ length: 160, diameter: 120 }, { length: 70, diameter: 150 }])
  expect(lines).toMatchObject([{ start: [160, -60], end: [160, 60] }])
  expect(drawing.sheet).toBeUndefined()
  expect(() => parseLocalDrawing(JSON.stringify({ ...drawing, sheet: { bounds: [-20, -140, 229, 140] } })))
    .toThrow('超出图框')
})

it('带倒角旧图只允许整组分界线缺失，拒绝缺一条、错位、重复和原轮廓变化', () => {
  const { drawing, lines } = draw(ends)
  const entities = drawing.entities.filter(row => !lines.includes(row))
  const first = lines[0]
  if (first?.type !== 'line') throw new Error('缺少首个轴肩')
  expect(matchesStemDrawing(structuredClone(drawing), drawing)).toBe(true)
  expect(matchesStemDrawing({ ...drawing, entities }, drawing)).toBe(true)
  expect(matchesStemDrawing({ ...drawing, entities: [...entities, first] }, drawing)).toBe(false)
  expect(matchesStemDrawing({ ...drawing, entities: [...drawing.entities, first] }, drawing)).toBe(false)
  const moved = structuredClone(drawing.entities)
  const edge = moved.find(row => row.id === first.id)
  if (edge?.type !== 'line') throw new Error('缺少轴肩线')
  edge.start[0] = 55
  expect(matchesStemDrawing({ ...drawing, entities: moved }, drawing)).toBe(false)
  expect(matchesStemDrawing({ ...drawing, entities: entities.slice(1) }, drawing)).toBe(false)
})

it.each([
  { name: '实心轴', segments: [left, guide, right] },
  { name: '双端倒角', segments: ends },
  { name: '含原生半径的键槽', segments: [left, { ...guide, slot }, right] },
])('$name 的旧版可读检验历史并按原请求复用，尺寸或存档被改动时拒绝', async ({ segments }) => {
  const { recipe, drawing, lines } = draw(segments)
  drawing.entities = drawing.entities.filter(row => !lines.includes(row))
  const stem = { drawingId, recipe }
  const folder = await mkdtemp(join(tmpdir(), 'halv-stem-replay-'))
  const dwgPath = join(folder, 'stem.dwg')
  const dwg = 'AC1032 stem'
  const digest = (text: string) => createHash('sha256').update(text).digest('hex')
  const dimensions = drawing.entities.filter(row => row.type === 'linear_dimension' || row.type === 'radius_dimension')
    .map((row, i) => ({ dimensionId: row.id, handle: (i + 1).toString(16), value: row.expected, anchor: row.base }))
  const cadReadback = { schemaVersion: 1, dwgSha256: digest(dwg), dimensions }
  const inspection = { ...stemInspection(recipe, drawingId), parentId: null }
  const bytes = JSON.stringify({ versionId: drawingId, stem, drawing, cadReadback, inspection })
  const prior = {
    jobId: drawingId, summary: '阀杆', dwgPath, stem, featureHash: digest(bytes), inputHash: drawingInputHash(drawing, { stem }),
  }
  const read = async () => prior
  const publish = vi.fn()
  const channel = createLocalCadChannel(folder, '', vi.fn(), publish,
    undefined, undefined, undefined, undefined, undefined, undefined, read)
  const replay = (input = recipe) => channel.draw(JSON.stringify({ stem: input }), 'my06', drawingId)
  try {
    await writeFile(dwgPath, dwg)
    await writeFile(join(folder, '图纸特性.json'), bytes)
    const history = await readInspection({ action: 'inspection-read', sessionId: 'my06', jobId: drawingId }, { read })
    expect(history.characteristics.map(row => row.id)).toEqual(inspection.characteristics.map(row => row.id))
    await expect(replay()).resolves.toBe(prior)
    await expect(replay({ ...recipe, segments: [{ ...left, length: 56 }, ...recipe.segments.slice(1)] }))
      .rejects.toThrow('已关联其他图纸')
    await writeFile(dwgPath, dwg + ' altered')
    await expect(replay()).rejects.toThrow('DWG 文件摘要')
    expect(publish).not.toHaveBeenCalled()
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})
