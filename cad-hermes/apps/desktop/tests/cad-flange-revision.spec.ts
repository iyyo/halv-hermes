/** End-view through-hole revisions from the desktop request through the feature sheet. */
import { afterEach, expect, it, vi } from 'vitest'
import { flangeGeometryIssue, type FlangeRecipe } from '../src/cad-flange.ts'
import { flangeInspection } from '../src/cad-flange-inspection.ts'
import { projectionIndex } from '../src/cad-flange-projections.ts'
import { reviseFlange } from '../src/cad-flange-revision.ts'
import * as delivery from '../src/cad-local-delivery.ts'
import { createLocalCadChannel, parseLocalDrawing } from '../src/cad-local-drawing.ts'
import { partManifest, resolvePart } from '../src/cad-part-version.ts'

const sessionId = 'flange-revision'
const jobId = '6de31263-2a85-4d41-affc-2618259e944d'
const requestId = '58e8edd4-fd3a-4fa0-9138-05c2dab7104f'
const nextId = 'c8252fc0-8145-4977-966e-f4f599ccfc0e'
const recipe: FlangeRecipe = {
  units: 'mm', outerDiameter: 200, boreDiameter: 100, holeCount: 4, holeDiameter: 18,
  pitchDiameter: 150, startAngleDegrees: 0, direction: 'counterclockwise',
}
const parent = { drawingId: jobId, recipe }
const read = async () => ({ jobId, flange: parent })
const skills = [{ skillId: 'omnicad-drafting', name: '制图', description: '', enabled: true }]
const edit = { action: 'flange-revise', sessionId, jobId, requestId, holeCount: 4 }
const input = { parentId: jobId, holeCount: 4 }

afterEach(() => { vi.restoreAllMocks() })

it.each([undefined, 22.5])('tracks retained, removed and new holes through 4 → 8 → 12 with thickness %s', async (thickness) => {
  const first = await resolvePart({ flange: { ...recipe, thickness } }, sessionId, jobId)
  const second = await resolvePart({ flange: { parentId: jobId, holeCount: 8 } }, sessionId, requestId, async () => first)
  const third = await resolvePart({ flange: { parentId: requestId, holeCount: 12 } }, sessionId, nextId, async () => second)

  function inspect(parts: typeof first, versionId: string, parentId: string | null, count: number) {
    if (!parts.flange) throw new Error('Missing flange version')
    const drawing = parseLocalDrawing(partManifest(parts, ''))
    const sheet = flangeInspection(versionId, parts.flange, drawing)
    expect(sheet).toMatchObject({ drawingId: jobId, versionId, parentId })
    const holes = sheet.instances.filter(item => item.featureId === 'holes')
    const ids = holes.map(item => item.id)
    expect(new Set(ids).size).toBe(count)
    expect(holes).toHaveLength(count)
    expect(sheet.features.find(item => item.id === 'holes')).toMatchObject({ count, intervalDegrees: 360 / count })
    const diameter = sheet.characteristics.find(item => item.requirementId === 'hole')
    const pitch = sheet.characteristics.find(item => item.requirementId === 'pitch')
    expect(diameter?.positions.map(item => item.instanceId)).toEqual(ids)
    expect(pitch).toMatchObject({ nominal: 150, instanceIds: ids, positions: [{ instanceId: null }] })
    holes.forEach((hole, index) => {
      const radians = index * 2 * Math.PI / count
      expect(hole.center[0]).toBeCloseTo(75 * Math.cos(radians), 9)
      expect(hole.center[1]).toBeCloseTo(75 * Math.sin(radians), 9)
      expect(hole.radius).toBe(9)
    })
    const views = projectionIndex(parts.flange.recipe, sheet, new Set(drawing.entities.map(item => item.id)))
    const cut = Object.values(views).flatMap(item => item.projections).filter(item => item.viewId === 'section-aa')
    const axes = cut.flatMap(item => item.entityIds).filter(id => id.startsWith('section-axis-'))
    expect(axes).toEqual(thickness ? ['section-axis-hole-0-of-1', 'section-axis-hole-1-of-2'] : [])
    expect(drawing.entities.filter(item => item.type === 'hatch')).toHaveLength(thickness ? 4 : 0)
    if (!diameter) throw new Error('Missing hole measurement')
    return diameter.positions
  }

  const four = inspect(first, jobId, null, 4)
  const eight = inspect(second, requestId, jobId, 8)
  const twelve = inspect(third, nextId, requestId, 12)
  expect(eight.filter((_, index) => index % 2 === 0)).toEqual(four)
  expect(twelve.filter((_, index) => index % 3 === 0)).toEqual(four)
  const previousIds = new Set(eight.map(item => item.id))
  expect(twelve.filter(item => previousIds.has(item.id))).toEqual(four)
})

it.each([
  { holeCount: 8 },
  { holeDiameter: 20.5 },
  { pitchDiameter: 162.5 },
  { startAngleDegrees: 30 },
  { direction: 'counterclockwise' },
  { holeCount: 8, holeDiameter: 20, pitchDiameter: 160 },
])('forwards only the selected hole fields and inherits all others from the parent for %o', async (change) => {
  const channel = { draw: vi.fn(), attach: vi.fn() }
  await reviseFlange({ ...edit, ...change }, channel, skills)
  const request = { flange: { ...input, ...change } }
  expect(channel.draw).toHaveBeenCalledExactlyOnceWith(JSON.stringify(request), sessionId, requestId)
  const original = { ...recipe, startAngleDegrees: -30, direction: 'clockwise' as const }
  const selected = { jobId, flange: { drawingId: jobId, recipe: Object.freeze(original) } }
  const lookup = vi.fn(async () => selected)
  const result = await resolvePart(request, sessionId, requestId, lookup)
  expect(lookup).toHaveBeenCalledExactlyOnceWith(sessionId, jobId)
  expect(result.flange).toEqual({ drawingId: jobId, parentId: jobId, recipe: { ...original, ...change } })
})

it('keeps instance and measurement IDs as the pitch circle moves and the hole diameters change', async () => {
  const changes = { ...input, holeCount: 8, pitchDiameter: 160, holeDiameter: 20 }
  const parts = await resolvePart({ flange: changes }, sessionId, requestId, read)
  const original = flangeInspection(jobId, parent, parseLocalDrawing(partManifest({ flange: parent }, '')))
  const drawing = parseLocalDrawing(partManifest(parts, ''))
  const revision = flangeInspection(requestId, parts.flange!, drawing)
  const holes = revision.instances.filter(item => item.featureId === 'holes')
  expect(holes).toHaveLength(8)
  holes.forEach((hole, index) => {
    const radians = index * Math.PI / 4
    expect(hole.center[0]).toBeCloseTo(80 * Math.cos(radians))
    expect(hole.center[1]).toBeCloseTo(80 * Math.sin(radians))
    expect(hole.radius).toBe(10)
  })
  expect(holes.filter((_, i) => i % 2 === 0).map(hole => hole.id))
    .toEqual(original.instances.filter(item => item.featureId === 'holes').map(hole => hole.id))
  expect(revision.characteristics.map(item => item.id)).toEqual(original.characteristics.map(item => item.id))
  expect(revision.characteristics[2]!.positions.filter((_, i) => i % 2 === 0)).toEqual(original.characteristics[2]!.positions)
  expect(revision.characteristics[3]!.positions).toEqual(original.characteristics[3]!.positions)
  expect(revision.characteristics.map(item => item.nominal)).toEqual([200, 100, 20, 160])
  expect(drawing.entities.filter(item => item.type === 'linear_dimension').map(item => item.expected)).toEqual([200, 100, 160, 20])
  const restored = await resolvePart({ flange: { parentId: requestId, holeCount: 4, pitchDiameter: 150, holeDiameter: 18 } },
    sessionId, nextId, async () => parts)
  expect(restored.flange).toEqual({ ...parent, parentId: requestId })
  expect(parseLocalDrawing(partManifest(restored, ''))).toEqual(parseLocalDrawing(partManifest({ flange: parent }, '')))
})

it('rejects invalid fields at both the IPC and direct drawing entry points', async () => {
  const channel = { draw: vi.fn(), attach: vi.fn() }
  const lookup = vi.fn(read)
  for (const invalid of [
    { holeCount: undefined }, { holeCount: 3.5 }, { holeCount: 0 }, { holeCount: 1995 },
    { holeDiameter: null }, { holeDiameter: '20' }, { holeDiameter: 0 }, { holeDiameter: Number.NaN },
    { pitchDiameter: -1 }, { pitchDiameter: Infinity }, { pitchDiameter: 1_000_001 },
    { startAngleDegrees: 361 }, { startAngleDegrees: -361 }, { startAngleDegrees: '30' }, { direction: 'up' },
    { outerDiameter: 220 }, { drawingId: nextId }, { thread: 'M8' }, { depth: 12 },
  ]) {
    await expect(reviseFlange({ ...edit, ...invalid }, channel, skills)).rejects.toThrow()
    await expect(resolvePart({ flange: { ...input, ...invalid } }, sessionId, requestId, lookup)).rejects.toThrow()
  }
  expect(channel.draw).not.toHaveBeenCalled()
  expect(lookup).not.toHaveBeenCalled()
})

it('rejects the same version, mismatched parent records and unchanged groups', async () => {
  const channel = { draw: vi.fn(), attach: vi.fn() }
  await expect(reviseFlange({ ...edit, requestId: jobId }, channel, skills)).rejects.toThrow('独立')
  expect(channel.draw).not.toHaveBeenCalled()
  await expect(resolvePart({ flange: input }, sessionId, jobId.toUpperCase(), read)).rejects.toThrow('独立')
  await expect(resolvePart({ flange: input }, sessionId, requestId,
    async () => ({ jobId: nextId, flange: parent }))).rejects.toThrow('原法兰版本')
  for (const unchanged of [input, { ...input, holeDiameter: 18, pitchDiameter: 150 }]) {
    await expect(resolvePart({ flange: unchanged }, sessionId, requestId, read)).rejects.toThrow('与原图相同')
  }
})

it.each([
  { change: { pitchDiameter: 118 }, location: /内孔/u },
  { change: { pitchDiameter: 117.9 }, location: /内孔/u },
  { change: { pitchDiameter: 182 }, location: /外缘/u },
  { change: { pitchDiameter: 182.1 }, location: /外缘/u },
  { change: { holeDiameter: 50 }, location: /内孔.*外缘/u },
  { change: { holeCount: 50 }, location: /相邻孔.*第 1 孔与第 2 孔/u },
  { change: { holeCount: 12, holeDiameter: 150 * Math.sin(Math.PI / 12) }, location: /相邻孔/u },
])('locates the same conflict before preview and delivery for $change', async ({ change, location }) => {
  const issue = flangeGeometryIssue({ ...recipe, ...change })
  expect(issue).toMatch(location)
  await expect(resolvePart({ flange: { ...input, ...change } }, sessionId, requestId, read)).rejects.toThrow(issue)
})

it('distinguishes decimal tangency from a positive clearance and allows a single hole', () => {
  const small = { ...recipe, holeCount: 1, boreDiameter: 0.1, holeDiameter: 0.3, pitchDiameter: 0.6, outerDiameter: 0.9 }
  expect(flangeGeometryIssue(small)).toContain('外缘')
  expect(flangeGeometryIssue({ ...small, outerDiameter: 0.901 })).toBeUndefined()
  expect(flangeGeometryIssue({ ...recipe, holeCount: 0 })).toContain('孔数')
  expect(flangeGeometryIssue({ ...recipe, holeDiameter: Number.NaN })).toContain('孔径')
  expect(flangeGeometryIssue({ ...recipe, pitchDiameter: Infinity })).toContain('分度圆直径')
})

it('replays the same resolved group and rejects reuse of its request ID for other dimensions or a different parent', async () => {
  const publish = vi.spyOn(delivery, 'deliverLocalDrawing').mockImplementation(async () => ({ dwgPath: 'test.dwg' }))
  const records = new Map<string, delivery.LocalDrawingFiles>()
  const channel = () => createLocalCadChannel('test', 'test.py', vi.fn(),
    (_session, id, files) => { records.set(id, files) },
    undefined, undefined, undefined, undefined, undefined, undefined,
    async (session, id) => session === sessionId ? records.get(id) : undefined)
  const first = channel()
  await first.draw(JSON.stringify({ flange: recipe }), sessionId, jobId)
  const resize = { ...edit, holeDiameter: 20 }
  await expect(reviseFlange({ ...resize, sessionId: 'other' }, first, skills)).rejects.toThrow('原法兰版本')
  await Promise.all([reviseFlange(resize, first, skills), reviseFlange(resize, first, skills)])
  await reviseFlange({ ...resize, pitchDiameter: 150 }, channel(), skills)
  for (const change of [{ holeDiameter: 22 }, { pitchDiameter: 160 }]) {
    await expect(reviseFlange({ ...resize, ...change }, channel(), skills)).rejects.toThrow('其他图纸')
  }
  const move = { ...edit, jobId: requestId, requestId: nextId, pitchDiameter: 160 }
  await reviseFlange(move, channel(), skills)
  await expect(reviseFlange({ ...move, jobId, holeDiameter: 20 }, channel(), skills)).rejects.toThrow('其他图纸')
  expect(publish).toHaveBeenCalledTimes(3)
  expect(records.get(jobId)?.flange).toEqual(parent)
  expect(records.get(requestId)?.flange?.recipe).toEqual({ ...recipe, holeDiameter: 20 })
  const revised = { drawingId: jobId, parentId: requestId, recipe: { ...recipe, holeDiameter: 20, pitchDiameter: 160 } }
  expect(records.get(nextId)?.flange).toEqual(revised)
  const sheet: unknown = JSON.parse(publish.mock.calls[2]![0].featureSheet!)
  expect(sheet).toMatchObject({
    versionId: nextId, flange: revised, inspection: { drawingId: jobId, versionId: nextId, parentId: requestId },
  })
  expect(sheet).toHaveProperty('inspection.instances.2', { id: 'hole-0-of-1', featureId: 'holes',
    center: [80, 0], radius: 10, viewId: 'end-view', entityId: 'hole-0-of-1' })
})
