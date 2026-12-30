/** D03 / D04 同一阀杆的改版判定、工序编号和检验表测点。 */
import { randomUUID } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { z } from 'zod'
import { verifiedBalloonCandidates } from '../src/cad-balloon.ts'
import { balloonCandidates } from '../src/cad-balloon-candidates.ts'
import { balloonPlan, type BalloonPlan, type BalloonPoint } from '../src/cad-balloon-contract.ts'
import { layoutBalloons } from '../src/cad-balloon-layout.ts'
import { balloonScene } from '../src/cad-balloon-scene.ts'
import { inspectionDrawing, validatedInspectionDrawing } from '../src/cad-inspection-read.ts'
import { parseLocalDrawing } from '../src/cad-local-drawing.ts'
import { requestCadManagement } from '../src/cad-management.ts'
import { measurementDesign } from '../src/cad-measurement-contract.ts'
import { resolvePart, stemVersion, type StemVersion } from '../src/cad-part-version.ts'
import { readbackSchema } from '../src/cad-readback.ts'
import { drawingReport } from '../src/cad-report.ts'
import { stemInspection, stemManifest } from '../src/cad-stem-manifest.ts'
import { surfaceGeometry } from '../src/cad-surface-geometry.ts'

vi.mock('../src/cad-inspection-read.ts', { spy: true })
vi.mock('../src/cad-management.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../src/cad-management.ts')>(), requestCadManagement: vi.fn(),
}))

const sessionId = 'stem-revision'
const left = { length: 50, diameter: 30 }
const guide = { length: 90, diameter: 40 }
const right = { length: 40, diameter: 24 }
const chamfer = { size: 1, angleDegrees: 45 }
const roughness = { parameter: 'Ra', value: 1.6, unit: 'μm', removal: 'unspecified' }
const diameterId = 'segment-2-diameter'
const finishId = 'segment-2-roughness'
const sizeId = 'stem-detail-1-chamfer-size-dimension'
const angleId = 'stem-detail-1-chamfer-note-1'

function draft(stem: StemVersion, versionId: string, previous?: BalloonPlan) {
  const { drawingId, recipe } = stem
  const drawing = parseLocalDrawing(JSON.stringify(stemManifest(recipe, drawingId)))
  const snapshot = { ...stemInspection(recipe, drawingId), versionId, parentId: stem.parentId ?? null }
  const inspection: unknown = JSON.parse(JSON.stringify(snapshot))
  const sheet = { versionId, stem, inspection, drawing: { ...drawing, drawing_id: drawingId } }
  // 模拟转换器回读。倒角角度仅有详图文字，只有线性尺寸和粗糙度有句柄。
  const dimensions = drawing.entities.flatMap((row, index) => {
    if (row.type !== 'linear_dimension' && row.type !== 'surface_finish') return []
    if (!row.id) throw new Error('缺少标注 ID')
    const id = { dimensionId: row.id, handle: (256 + index).toString(16) }
    if (row.type === 'surface_finish') return [{ ...id, value: row.value, anchor: surfaceGeometry(row).anchor }]
    if (row.expected === undefined) throw new Error('缺少线性尺寸标注值')
    const anchor: BalloonPoint = [...row.base]
    if (row.angle === 0) anchor[0] = (row.start[0] + row.end[0]) / 2
    return [{ ...id, value: row.expected, anchor }]
  })
  const readback = readbackSchema.parse({ schemaVersion: 1, dwgSha256: '0'.repeat(64), dimensions })
  const file = validatedInspectionDrawing({ sheet, drawing, readback, bytes: Buffer.alloc(0) })
  const source = { ...file, scene: balloonScene(file.drawing, file.sheet) }
  const { candidates, retired, issues } = balloonCandidates(source, 'group', previous)
  expect(issues).toEqual([])
  const marks = layoutBalloons(source.scene, candidates, previous?.rows ?? [], true)
  expect(marks.filter(row => !row.center || row.issue)).toEqual([])
  const rows = marks.map(({ key, number, signature, locked, center }) =>
    ({ key, number, signature, locked, center, retired: false }))
  const plan = balloonPlan.parse({
    jobId: versionId, mode: 'group', operation: '精加工', revision: 1, rows: [...rows, ...retired],
  })
  expect(verifiedBalloonCandidates(source, plan, previous)).toEqual(candidates)
  return { stem, file, source, plan, candidates, retired }
}

type Revision = ReturnType<typeof draft>

function original() {
  const drawingId = randomUUID()
  const segments = [{ ...left, chamfer }, { ...guide, designation: 'k6', roughness }, right]
  return draft(stemVersion.parse({ drawingId, recipe: { units: 'mm', segments } }), drawingId)
}

async function revise(parent: Revision, segments: object[], datums?: StemVersion['recipe']['datums']) {
  const jobId = randomUUID()
  const request = { stem: { units: 'mm', parentId: parent.plan.jobId, segments, datums } }
  const { stem } = await resolvePart(request, sessionId, jobId, async () => ({ stem: parent.stem }))
  if (!stem) throw new Error('缺少改版阀杆')
  return draft(stem, jobId, parent.plan)
}

function changes({ candidates }: Revision) {
  return candidates.filter(row => row.change !== 'same').map(row => [row.number, row.item.dimensionId, row.change])
}

it('新增装配基准注记使倒角详图平移、句柄变化，沿用旧草稿的 v1 签名和非连续编号', async () => {
  const first = original()
  const fit = first.plan.rows.find(row => row.number === 4)
  if (!fit) throw new Error('缺少轴径气泡')
  fit.number = 24
  expect(fit.signature).toBe('v1-e8aab8c15b480a90')
  expect(first.plan.rows.find(row => row.number === 7)?.signature).toBe('v1-21f9c1465e99e798')
  const next = await revise(first, [left, guide, right], { assembly: 'right' })
  expect(changes(next)).toEqual([])
  expect(next.retired).toEqual([])
  for (const row of next.candidates) {
    const old = first.candidates.find(candidate => candidate.key === row.key)
    if (row.item.featureId === 'stem-detail-1-chamfer') expect(row.anchor).not.toEqual(old?.anchor)
    if (row.item.readback) expect(row.item.readback.handle).not.toBe(old?.item.readback?.handle)
    expect(first.plan.rows.find(line => line.key === row.key)).toMatchObject({ number: row.number, signature: row.signature })
  }
})

it('首段改长并改 C2，仅长度和倒角尺寸复验，后续轴段、粗糙度及 45° 角度沿用原号', async () => {
  const first = original()
  expect(first.candidates).toHaveLength(9)
  expect(first.candidates.every(row => row.change === 'initial')).toBe(true)
  const longer = { ...left, length: 55.001, chamfer: { ...chamfer, size: 2 } }
  const next = await revise(first, [longer, guide, right])
  expect(changes(next)).toEqual([[1, 'segment-1-length', 'recheck'], [8, sizeId, 'recheck']])
  expect(next.retired).toEqual([])
  expect(next.candidates.map(row => [row.key, row.number])).toEqual(first.candidates.map(row => [row.key, row.number]))
  for (const id of [diameterId, finishId, angleId, 'segment-3-length']) {
    const before = first.candidates.find(row => row.item.dimensionId === id)
    const after = next.candidates.find(row => row.item.dimensionId === id)
    expect(after?.anchor).not.toEqual(before?.anchor)
    expect(after?.signature).toBe(before?.signature)
  }
  expect(next.candidates.find(row => row.item.dimensionId === angleId)?.item).toMatchObject({
    textOnly: true, nominal: 45, unit: '°', readback: null,
  })
})

it('轴径、公差切换、清除和恢复都只复验原 4 号，粗糙度数值和去料方式单独复验', async () => {
  const first = original()
  const wider = { ...guide, diameter: 42 }
  const resized = await revise(first, [left, wider, right])
  const pending = await revise(resized, [left, { ...wider, designation: 'h7' }, right])
  const cleared = await revise(pending, [left, { ...wider, designation: null }, right])
  const restored = await revise(cleared, [left, { ...wider, designation: 'k6' }, right])
  for (const version of [resized, pending, cleared, restored]) {
    expect(changes(version)).toEqual([[4, diameterId, 'recheck']])
    expect(version.retired).toEqual([])
  }
  const fit = (version: Revision) => version.candidates.find(row => row.item.dimensionId === diameterId)?.item
  expect(fit(pending)).toMatchObject({ designation: 'h7', lowerLimit: null, upperLimit: null })
  expect(fit(cleared)?.designation).toBeNull()
  expect(fit(restored)).toMatchObject({ nominal: 42, designation: 'k6', lowerLimit: 42.002, upperLimit: 42.018 })
  const finer = { ...roughness, value: 0.8 }
  const polished = await revise(restored, [left, { ...wider, roughness: finer }, right])
  const required = await revise(polished, [left, { ...wider, roughness: { ...finer, removal: 'required' } }, right])
  for (const version of [polished, required]) expect(changes(version)).toEqual([[7, finishId, 'recheck']])
})

const reportBody = z.object({ points: z.array(z.object({
  key: z.string(), number: z.int(), signature: z.string(), itemId: z.string(), positionId: z.string(),
  change: z.string(), design: measurementDesign,
})) })

async function report(current: Revision, parent: Revision) {
  const { jobId, operation, mode, revision } = current.plan
  const target = { jobId, operation, mode, revision, requestId: randomUUID(), batch: 'B1', piece: '01' }
  const expected = current.file.sheet.characteristics.filter(item => !item.reference).flatMap(item => item.positions)
  const meta = { ...target, id: randomUUID(), createdAt: '2026-12-29T08:00:00Z', pointCount: expected.length, measuredCount: 0 }
  vi.mocked(inspectionDrawing).mockResolvedValueOnce(current.file).mockResolvedValueOnce(parent.file)
  const post = vi.mocked(requestCadManagement)
  for (const data of [current.plan, parent.plan, meta]) post.mockResolvedValueOnce(Response.json({ code: 200, data }))
  const request = { ...target, sessionId, action: 'report-create', hasParentPlan: true }
  await drawingReport(request, { read: vi.fn() }, { ensureArchive: vi.fn() }, new URL('https://example.test'))
  const call = post.mock.lastCall
  if (call?.[1] !== '/cad/desktop/reports' || !call[2]) throw new Error('缺少检验表请求')
  expect(JSON.parse(call[2].body)).not.toHaveProperty('hasParentPlan')
  const { points } = reportBody.parse(JSON.parse(call[2].body))
  expect(points.map(point => point.positionId).sort()).toEqual(expected.map(point => point.id).sort())
  expect(points).toMatchObject(current.candidates.map(({ key, number, signature, change, item, positions }) => ({
    key, number, signature, change, itemId: item.id, positionId: positions[0]?.id,
  })))
  return points
}

it('预览后上版首次标泡，重新核对差异后才能按本版编号出表', async () => {
  const first = original()
  const next = await revise(first, [left, { ...guide, diameter: 42 }, right])
  const { jobId, operation, mode, revision } = next.plan
  const request = {
    jobId, operation, mode, revision, sessionId, action: 'report-create', hasParentPlan: false,
    requestId: randomUUID(), batch: 'B1', piece: '01',
  }
  vi.mocked(inspectionDrawing).mockResolvedValueOnce(next.file).mockResolvedValueOnce(first.file)
  const post = vi.mocked(requestCadManagement).mockClear()
  for (const data of [next.plan, first.plan]) post.mockResolvedValueOnce(Response.json({ code: 200, data }))
  const attempt = drawingReport(request, { read: vi.fn() }, { ensureArchive: vi.fn() }, new URL('https://example.test'))
  await expect(attempt).rejects.toThrow('重新读取工序')
  expect(post).toHaveBeenCalledTimes(2)
  await report(next, first)
})

it('停用左端倒角和粗糙度，右端同值倒角用新号，跨版恢复后原号复验并回到检验表', async () => {
  const first = original()
  const locked = first.plan.rows.find(row => row.number === 7)
  if (!locked) throw new Error('缺少粗糙度气泡')
  locked.locked = true
  const end = { ...right, chamfer }
  const removed = await revise(first, [{ ...left, chamfer: null }, { ...guide, roughness: null }, end])
  expect(changes(removed)).toEqual([
    [10, 'stem-detail-3-chamfer-size-dimension', 'new'], [11, 'stem-detail-3-chamfer-note-1', 'new'],
  ])
  expect(removed.retired).toEqual(first.plan.rows.slice(6).map(row => ({ ...row, retired: true })))
  expect((await report(removed, first)).map(point => point.number)).toEqual([1, 2, 3, 4, 5, 6, 10, 11])
  const later = await revise(removed, [left, { ...guide, diameter: 42 }, right])
  expect(later.retired).toEqual(removed.retired)
  const restored = await revise(later, [{ ...left, chamfer }, { ...guide, diameter: 42, roughness }, right])
  expect(changes(restored)).toEqual([[7, finishId, 'recheck'], [8, sizeId, 'recheck'], [9, angleId, 'recheck']])
  expect(restored.retired).toEqual([])
  expect(restored.plan.rows.find(row => row.number === 7)).toEqual(locked)
  const points = await report(restored, later)
  expect(points.map(point => point.number)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11])
  expect(points.filter(point => point.change === 'recheck').map(point => point.number)).toEqual([7, 8, 9])
  expect(points.find(point => point.number === 4)?.design).toMatchObject({ nominal: 42, lowerLimit: 42.002, upperLimit: 42.018 })
  expect(verifiedBalloonCandidates(first.source, first.plan, first.plan).every(row => row.change === 'same')).toBe(true)
})
