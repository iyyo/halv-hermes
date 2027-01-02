/** Cross-version retries through the desktop channel, using session-owned synthetic deliveries. */
import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { flangeManifest, flangeVersion, type FlangeVersion } from '../src/cad-flange-manifest.ts'
import * as delivery from '../src/cad-local-delivery.ts'
import { createLocalCadChannel, parseLocalDrawing } from '../src/cad-local-drawing.ts'
import { stemManifest, stemRecipe } from '../src/cad-stem-manifest.ts'

const sessionId = 'drawing-replay'
const requestId = '33121f0a-e7c7-425d-8e42-793053f1c740'
const parentId = '6de31263-2a85-4d41-affc-2618259e944d'
const otherId = '58e8edd4-fd3a-4fa0-9138-05c2dab7104f'
const angleId = 'countersink-angle-dimension'
const noteId = 'countersink-note'
const recipe = {
  units: 'mm', outerDiameter: 100, boreDiameter: 40, pitchDiameter: 75, holeDiameter: 8,
  holeCount: 4, startAngleDegrees: 0, direction: 'counterclockwise', thickness: 12,
  countersink: { diameter: 12.8, angleDegrees: 90, face: 'front', original: '正面锥形沉孔Ø12.8×90°' },
  raisedFace: { diameter: 50, height: 1, face: 'front' },
} as const
const first = flangeVersion.parse({ drawingId: requestId, recipe })
const revision = flangeVersion.parse({ drawingId: parentId, parentId, recipe })
const parent = { drawingId: parentId, recipe: { ...recipe, holeDiameter: 7 } }
const edit = { parentId, holeCount: 4, holeDiameter: 8 }
const dwg = 'AC1032 synthetic legacy drawing'
const conflict = '该请求已关联其他图纸'
let folder: string

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'halv-replay-'))
  vi.spyOn(delivery, 'deliverLocalDrawing').mockRejectedValue(new Error('Unexpected redraw'))
})

afterEach(async () => {
  vi.restoreAllMocks()
  await rm(folder, { recursive: true, force: true })
})

function digest(value: string) {
  return createHash('sha256').update(value).digest('hex')
}

function drawingFor(flange: FlangeVersion, legacy: boolean, patterns = false, endPitch = false) {
  const manifest = flangeManifest(flange, patterns, endPitch)
  if (legacy) {
    manifest.entities = manifest.entities.filter(item => item.id !== angleId)
    const note = manifest.entities.find(item => item.id === noteId)
    const angle = manifest.requirements.find(item => item.id === 'countersink-angle')
    if (note?.type !== 'text' || !angle) throw new Error('Missing countersink callout')
    manifest.entities = manifest.entities.map(item => item === note ? { ...note, id: angleId } : item)
    angle.entities = angle.entities.filter(id => id !== noteId)
  }
  return parseLocalDrawing(JSON.stringify(manifest))
}

function archive(flange = first, legacy = true, patterns = false, endPitch = false) {
  const { entities, ...fields } = drawingFor(flange, legacy, patterns, endPitch)
  // Historical field order participates in the hash and may differ from the current parser's order.
  const drawing = { entities, ...fields }
  const dimensions = entities.filter(item => item.type === 'linear_dimension' || item.type === 'angular_dimension')
    .map((item, index) => ({
      dimensionId: item.id, handle: (index + 1).toString(16), value: item.expected, anchor: item.base,
    }))
  const report = { schemaVersion: 1, dwgSha256: digest(dwg), dimensions }
  const sheet = { versionId: requestId, flange, drawing, cadReadback: report }
  const path = join(folder, '图纸特性.json')
  const dwgPath = join(folder, '法兰.dwg')
  async function save(cadReadback: typeof report | null = report) {
    const bytes = JSON.stringify({ ...sheet, cadReadback }, null, 2)
    await writeFile(path, bytes)
    await writeFile(dwgPath, dwg)
    return {
      jobId: requestId, dwgPath, flange, featureHash: digest(bytes),
      inputHash: digest(JSON.stringify({ drawing, flange })),
    }
  }
  return { drawing, sheet, report, path, save }
}

function replay(prior: delivery.LocalDrawingFiles, input: object = recipe, selected = parent) {
  const channel = createLocalCadChannel(folder, 'test.py', vi.fn(), vi.fn(),
    undefined, undefined, undefined, undefined, undefined, undefined,
    async (session, id) => {
      if (session !== sessionId) return undefined
      if (id === requestId) return prior
      return { jobId: id, dwgPath: join(folder, 'parent.dwg'), flange: selected }
    })
  return channel.draw(JSON.stringify({ flange: input }), sessionId, requestId)
}

it('reuses the original authenticated text-only drawing for an initial request and a revision', async () => {
  const original = await archive().save()
  await expect(replay(original)).resolves.toBe(original)
  const revised = await archive(revision).save()
  await expect(replay(revised, edit)).resolves.toBe(revised)
  expect(delivery.deliverLocalDrawing).not.toHaveBeenCalled()
})

it.each([false, true])('首孔角示意上线前的锥孔图按原请求重放，文字版=%s', async (legacy) => {
  const input = { ...recipe, startAngleDegrees: -315 }
  const version = flangeVersion.parse({ drawingId: requestId, recipe: input })
  const prior = await archive(version, legacy).save()
  await expect(replay(prior, input)).resolves.toBe(prior)
  await expect(replay(prior, { ...input, startAngleDegrees: 45 })).rejects.toThrow(conflict)
  expect(delivery.deliverLocalDrawing).not.toHaveBeenCalled()
})

it('底部首孔标注排在外圆与分度圆尺寸之间', () => {
  const input = { ...end, boreDiameter: 100, pitchDiameter: 150, holeDiameter: 20, startAngleDegrees: 270 }
  const view = flangeManifest(flangeVersion.parse({ drawingId: requestId, recipe: input }))
  const hole = view.entities.find(item => item.id === 'hole-dimension')
  expect(hole?.type === 'linear_dimension' && hole.base[1]).toBeCloseTo(-110)
})

it('顶部孔径标注避开外圆，旧版仅接受原标注位置', async () => {
  const input = { ...end, boreDiameter: 100, pitchDiameter: 150, holeDiameter: 20, startAngleDegrees: 90 }
  const version = flangeVersion.parse({ drawingId: requestId, recipe: input })
  const saved = archive(version, false, true, true)
  const hole = saved.drawing.entities.find(item => item.id === 'hole-dimension')
  if (hole?.type !== 'linear_dimension') throw new Error('Missing hole dimension')
  expect(hole.base[1]).toBe(107)
  hole.base[1] = 95
  const prior = await saved.save()
  await expect(replay(prior, input)).resolves.toBe(prior)
  hole.base[1] = 96
  await expect(replay(await saved.save(), input)).rejects.toThrow(conflict)
  expect(delivery.deliverLocalDrawing).not.toHaveBeenCalled()
})

it.each([2, 180])('仅附加组有首孔角 %s° 时按实际组号重放旧图', async (startAngleDegrees) => {
  const group = { id: 'g7', holeCount: 6, holeDiameter: 8, pitchDiameter: 110, startAngleDegrees, direction: 'clockwise' }
  const input = { units: 'mm', outerDiameter: 200, boreDiameter: 60, thickness: 20, holeCount: 4, holeDiameter: 12,
    pitchDiameter: 160, startAngleDegrees: 0, direction: 'counterclockwise', additionalGroups: [group] }
  const version = flangeVersion.parse({ drawingId: requestId, recipe: input })
  const saved = archive(version, false)
  saved.drawing.entities.reverse()
  const prior = await saved.save()
  await expect(replay(prior, input)).resolves.toBe(prior)
  group.id = 'g2'
  await expect(replay(prior, input)).rejects.toThrow(conflict)
  expect(delivery.deliverLocalDrawing).not.toHaveBeenCalled()
})

const end = { units: 'mm', outerDiameter: 200, boreDiameter: 60, pitchDiameter: 160, holeDiameter: 12,
  holeCount: 4, startAngleDegrees: 0, direction: 'clockwise' }
const extra = { id: 'g7', holeCount: 6, holeDiameter: 8, pitchDiameter: 110, startAngleDegrees: 30, direction: 'clockwise' }

it.each([
  { input: end, patterns: false },
  { input: { ...end, startAngleDegrees: -25 }, patterns: true },
  { input: { ...end, kind: 'blind', boreDiameter: 0, startAngleDegrees: 180 }, patterns: true },
  { input: { ...end, additionalGroups: [extra] }, patterns: false },
  { input: { ...end, additionalGroups: [extra] }, patterns: true },
  { input: { ...end, startAngleDegrees: 15, additionalGroups: [extra] }, patterns: true },
])('旧端视缺主分度圆时复用原交付 %#', async ({ input, patterns }) => {
  const version = flangeVersion.parse({ drawingId: requestId, recipe: input })
  const saved = archive(version, false, patterns)
  expect(flangeManifest(version).entities.some(item => item.id === 'pitch-circle')).toBe(true)
  expect(saved.drawing.entities.some(item => item.id === 'pitch-circle')).toBe(false)
  expect(saved.drawing.entities.some(item => item.id?.startsWith('pattern-'))).toBe(patterns)
  saved.drawing.entities.reverse()
  saved.drawing.requirements?.reverse()
  const prior = await saved.save()
  await expect(replay(prior, input)).resolves.toBe(prior)
  await expect(replay({ ...prior, inputHash: digest('其他输入') }, input)).rejects.toThrow(conflict)
  await expect(replay({ ...prior, featureHash: digest('其他清单') }, input)).rejects.toThrow('清单已变化')
  expect(delivery.deliverLocalDrawing).not.toHaveBeenCalled()
})

it('旧端视重算摘要后仍须逐项匹配附加组圆和主组关联，拒绝拼接新版主分度圆', async () => {
  const input = { ...end, additionalGroups: [extra] }
  const version = flangeVersion.parse({ drawingId: requestId, recipe: input })
  const saved = archive(version, false, true)
  const circle = saved.drawing.entities.find(item => item.id === 'g7-pitch-circle')
  const pitch = saved.drawing.requirements?.find(item => item.id === 'pitch')
  if (circle?.type !== 'circle' || !pitch) throw new Error('缺少附加组圆或主组要求')
  circle.radius += 1
  await expect(replay(await saved.save(), input)).rejects.toThrow(conflict)
  circle.radius -= 1
  pitch.entities.push('g7-pitch-circle')
  await expect(replay(await saved.save(), input)).rejects.toThrow(conflict)
  const mixed = archive(version, false, false, true)
  await expect(replay(await mixed.save(), input)).rejects.toThrow(conflict)
  expect(delivery.deliverLocalDrawing).not.toHaveBeenCalled()
})

it('1994 孔端视用满 2000 个图元时沿用原清单及摘要', async () => {
  const input = { ...end, holeCount: 1994, holeDiameter: 0.1 }
  const version = flangeVersion.parse({ drawingId: requestId, recipe: input })
  const old = drawingFor(version, false)
  expect(old.entities).toHaveLength(2000)
  expect(flangeManifest(version).entities.some(item => item.id === 'pitch-circle')).toBe(false)
  const prior = { flange: version, dwgPath: join(folder, 'full.dwg'), inputHash: digest(JSON.stringify({ drawing: old, flange: version })) }
  await expect(replay(prior, input)).resolves.toBe(prior)
  expect(delivery.deliverLocalDrawing).not.toHaveBeenCalled()
})

it('普通端视旧图同号重放核对整张图和回读，拒绝篡改方向示意', async () => {
  const input = { ...end, startAngleDegrees: 30 }
  const version = flangeVersion.parse({ drawingId: requestId, recipe: input })
  const saved = archive(version, false)
  const prior = await saved.save()
  await expect(replay(prior, input)).resolves.toBe(prior)
  await expect(replay(await saved.save(null), input)).rejects.toThrow(conflict)
  saved.drawing.title = '其他图纸'
  await expect(replay(await saved.save(), input)).rejects.toThrow(conflict)
  const mixed = archive(version, false, true)
  const note = mixed.drawing.entities.find(item => item.id === 'pattern-g1-note')
  if (note?.type !== 'text') throw new Error('缺少方向说明')
  note.text = '首孔 60°'
  await expect(replay(await mixed.save(), input)).rejects.toThrow(conflict)
  expect(delivery.deliverLocalDrawing).not.toHaveBeenCalled()
})

it.each([true, false])('recognizes a legacy slot only for the exact recipe and matching geometry, report=%s', async (report) => {
  const slot = { width: 8, totalLength: 36, depth: 4, offset: 20, face: 'front' }
  const segments = [{ length: 90, diameter: 40, slot }, { length: 40, diameter: 24 }]
  const stem = { drawingId: requestId, recipe: stemRecipe.parse({ units: 'mm', segments }) }
  const drawing = parseLocalDrawing(JSON.stringify(stemManifest(stem.recipe, requestId)))
  drawing.entities = drawing.entities.filter(item => item.type !== 'radius_dimension')
  drawing.requirements = drawing.requirements?.filter(item => !item.id.endsWith('-slot-radius'))
  const hatch = drawing.entities.find(item => item.type === 'hatch')
  const vertex = hatch?.points[101]
  if (!vertex) throw new Error('Missing slot section hatch')
  vertex[1] += 1e-13
  const dimensions = drawing.entities.filter(item => item.type === 'linear_dimension').map((item, n) => ({
    dimensionId: item.id, handle: (n + 1).toString(16), value: item.expected, anchor: item.base,
  }))
  const cadReadback = report ? { schemaVersion: 1, dwgSha256: digest(dwg), dimensions } : undefined
  const dwgPath = join(folder, 'stem.dwg')
  await writeFile(dwgPath, dwg)
  const save = async () => {
    const bytes = JSON.stringify({ versionId: requestId, stem, drawing, cadReadback })
    await writeFile(join(folder, '图纸特性.json'), bytes)
    return { jobId: requestId, dwgPath, stem, featureHash: digest(bytes), inputHash: digest(JSON.stringify({ drawing, stem })) }
  }
  let prior = await save()
  const channel = createLocalCadChannel(folder, '', vi.fn(), vi.fn(),
    undefined, undefined, undefined, undefined, undefined, undefined, async () => prior)
  const retry = () => channel.draw(JSON.stringify({ stem: { units: 'mm', segments } }), sessionId, requestId)
  await expect(retry()).resolves.toBe(prior)
  slot.width = 9
  await expect(retry()).rejects.toThrow(conflict)
  slot.width = 8
  vertex[1] += 0.01
  prior = await save()
  await expect(retry()).rejects.toThrow(conflict)
  vertex[1] -= 0.01
  drawing.entities = drawing.entities.filter(item => item.id !== 'stem-detail-1-slot-right-arc-plan')
  drawing.requirements = []
  prior = await save()
  await expect(retry()).rejects.toThrow(conflict)
  expect(delivery.deliverLocalDrawing).not.toHaveBeenCalled()
})

it('keeps exact hash retries on the existing path without a feature sheet lookup', async () => {
  const drawing = drawingFor(first, false)
  const prior = {
    flange: first, dwgPath: join(folder, 'current.dwg'), featureHash: '0'.repeat(64),
    inputHash: digest(JSON.stringify({ drawing, flange: first })),
  }
  await expect(replay(prior)).resolves.toBe(prior)
})

it('rejects a different hole diameter, original notation, parent or drawing identity', async () => {
  const prior = await archive(revision).save()
  await expect(replay(prior, { ...edit, holeDiameter: 9 })).rejects.toThrow(conflict)
  await expect(replay(prior, { ...edit, parentId: otherId })).rejects.toThrow(conflict)
  await expect(replay(prior, edit, { ...parent, drawingId: otherId })).rejects.toThrow(conflict)
  const original = await archive().save()
  const countersink = { ...recipe.countersink, original: '另一份原图注法' }
  await expect(replay(original, { ...recipe, countersink })).rejects.toThrow(conflict)
  expect(delivery.deliverLocalDrawing).not.toHaveBeenCalled()
})

it('rejects a mismatched stored version or sidecar version', async () => {
  const saved = archive()
  const other = { ...await saved.save(), jobId: otherId }
  await expect(replay(other)).rejects.toThrow(conflict)
  saved.sheet.versionId = otherId
  await expect(replay(await saved.save())).rejects.toThrow('图版不匹配')
})

it('requires both stored hashes and a verified readback', async () => {
  const saved = archive()
  const prior = await saved.save()
  const { dwgPath, flange, inputHash, featureHash } = prior
  await expect(replay({ dwgPath, flange, inputHash })).rejects.toThrow(conflict)
  await expect(replay({ dwgPath, flange, featureHash })).rejects.toThrow(conflict)
  await expect(replay(await saved.save(null))).rejects.toThrow(conflict)
})

it('rejects changes to the original drawing even with a freshly hashed feature sheet', async () => {
  const saved = archive()
  const prior = await saved.save()
  saved.drawing.title = '另一张图纸'
  const changed = await saved.save()
  await expect(replay(prior)).rejects.toThrow('清单已变化')
  await expect(replay({ ...changed, inputHash: prior.inputHash })).rejects.toThrow(conflict)
})

it('rejects a changed DWG and invalid linear readings', async () => {
  const saved = archive()
  const prior = await saved.save()
  await writeFile(prior.dwgPath, 'AC1032 different drawing')
  await expect(replay(prior)).rejects.toThrow('DWG 文件摘要')
  const hole = saved.report.dimensions.find(item => item.dimensionId === 'hole-dimension')
  if (!hole) throw new Error('Missing hole reading')
  hole.value = 9
  await expect(replay(await saved.save())).rejects.toThrow('回读值')
})

it('rejects native and mixed manifests even if their stored hashes match the archived input', async () => {
  await expect(replay(await archive(first, false).save())).rejects.toThrow(conflict)
  const saved = archive()
  const label = saved.drawing.entities.find(item => item.id === angleId)
  if (label?.type !== 'text') throw new Error('Missing legacy text')
  saved.drawing.entities.push({ ...label, id: noteId })
  await expect(replay(await saved.save())).rejects.toThrow(conflict)
  saved.drawing.entities.pop()
  label.text = '4×正面锥形沉孔 Ø12.8×45°'
  await expect(replay(await saved.save())).rejects.toThrow('锥形沉孔')
})
