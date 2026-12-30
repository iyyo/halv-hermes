// @vitest-environment jsdom
/** MY08 / MY10 自建密集法兰，从工序草稿到冻结排布和检验表测点。 */
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { strToU8, zipSync } from 'fflate'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { z } from 'zod'
import { drawingBalloons } from '../src/cad-balloon.ts'
import { balloonPlan, type BalloonMode, type BalloonPlan, type BalloonPoint } from '../src/cad-balloon-contract.ts'
import { angularDimensionGeometry } from '../src/cad-balloon-geometry.ts'
import { balloonRender } from '../src/cad-balloon-render.ts'
import { balloonScene } from '../src/cad-balloon-scene.ts'
import { saveCadDownload } from '../src/cad-file-open.ts'
import type { FlangeRecipe } from '../src/cad-flange.ts'
import { flangeInspection } from '../src/cad-flange-inspection.ts'
import { flangeManifest, flangeVersion } from '../src/cad-flange-manifest.ts'
import { inspectionSheet } from '../src/cad-inspection-contract.ts'
import { parseLocalDrawing } from '../src/cad-local-drawing.ts'
import { CadLocalResultStore } from '../src/cad-local-result-store.ts'
import { requestCadManagement } from '../src/cad-management.ts'
import type { CadMeasurementArchive } from '../src/cad-measurement-archive.ts'
import { measurementDesign } from '../src/cad-measurement-contract.ts'
import { drawingReport } from '../src/cad-report.ts'
import type { ReportMeta } from '../src/cad-report-contract.ts'
import { useBalloonDraft, type BalloonDraft, type BalloonSession } from '../src/client/cad-balloon-draft.ts'

vi.mock('../src/cad-management.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../src/cad-management.ts')>(), requestCadManagement: vi.fn(),
}))
vi.mock('../src/cad-file-open.ts', () => ({ saveCadDownload: vi.fn() }))

const sessionId = 'dense-flange'
const operation = '钻孔'
const origin = new URL('https://example.test')
const post = vi.mocked(requestCadManagement)
const download = vi.mocked(saveCadDownload)
const archive = { ensureArchive: vi.fn<CadMeasurementArchive['ensureArchive']>() }
const reports = '/cad/desktop/reports'
const saveBody = balloonPlan.extend({ requestId: z.uuid() })
const reportBody = z.object({ points: z.array(z.object({
  key: z.string(), number: z.int(), signature: z.string(), itemId: z.string(), positionId: z.string(),
  design: measurementDesign,
})) })
// Excel 由管理端生成。这里核对桌面提交的每个测点，以及下载时原样传递的工作簿。
const workbook = Buffer.from(zipSync({
  '[Content_Types].xml': strToU8('<Types/>'), 'xl/workbook.xml': strToU8('<workbook/>'),
}))

function recipe(holeCount: number, machining: Partial<FlangeRecipe>): FlangeRecipe {
  return {
    units: 'mm', outerDiameter: 240, boreDiameter: 100, thickness: 24, pitchDiameter: 190,
    holeCount, holeDiameter: 10, startAngleDegrees: 22.5, direction: 'clockwise', ...machining,
  }
}

function counterbore(holeCount: number) {
  return recipe(holeCount, {
    holeDiameter: 7, startAngleDegrees: 180 / holeCount, counterbore: { face: 'back', diameter: 12, depth: 6 },
  })
}

const cases = [
  { name: '12 孔背面沉孔按组', input: counterbore(12), mode: 'group', points: 40, lock: 'counterbore-depth' },
  { name: '32 孔通孔', input: recipe(32, {}), mode: 'hole', points: 36, lock: 'hole' },
  { name: '32 孔背面沉孔', input: counterbore(32), mode: 'hole', points: 100, lock: 'counterbore-depth' },
  {
    name: '16 孔锥形沉孔', mode: 'hole', points: 52, lock: 'countersink-angle',
    input: recipe(16, { countersink: { face: 'front', diameter: 16, angleDegrees: 90 } }),
  },
  {
    name: '24 孔带钻尖盲孔', mode: 'hole', points: 76, lock: 'blind-tip-depth',
    input: recipe(24, { blindHole: { face: 'front', depth: 12, tipDepth: 2 } }),
  },
  {
    name: '32 孔平底盲孔', mode: 'hole', points: 68, lock: 'blind-depth',
    input: recipe(32, { blindHole: { face: 'front', depth: 12, tipDepth: 0 } }),
  },
  {
    name: '24 孔锥销孔', mode: 'hole', points: 52, lock: 'taper-other',
    input: recipe(24, { taperPin: { face: 'front', datum: 'small', ratio: 50, specification: '按图' } }),
  },
] as const

async function deliver(root: string, jobId: string, input: FlangeRecipe) {
  const flange = flangeVersion.parse({ drawingId: randomUUID(), recipe: input })
  const drawing = parseLocalDrawing(JSON.stringify(flangeManifest(flange)))
  const inspection = flangeInspection(jobId, flange, drawing)
  // 用图面标注位置构造原生尺寸回读替身，实际测点由主进程从清单还原。
  const { anchors } = balloonScene(drawing, inspectionSheet.parse({
    ...inspection, part: 'flange', characteristics: inspection.characteristics.map(item => ({
      ...item, reference: false, designation: null, views: item.viewIds ?? [item.viewId],
      toleranceSource: null, readback: null, positions: [],
    })),
  }))
  const dimensions = drawing.entities.flatMap((row, i) => {
    if (row.type !== 'linear_dimension' && row.type !== 'angular_dimension') return []
    if (!row.id) throw new Error('缺少标注 ID')
    // 首孔角是图面参考标注，也要参加回读校验。
    const anchor = row.type === 'angular_dimension' ? angularDimensionGeometry(row, undefined).label.at : anchors[row.id]
    return [{ dimensionId: row.id, handle: (256 + i).toString(16), value: row.expected, anchor }]
  })
  const dwg = Buffer.from('AC1015'.padEnd(1200))
  const cadReadback = { schemaVersion: 1, dwgSha256: createHash('sha256').update(dwg).digest('hex'), dimensions }
  const sheet = JSON.stringify({ versionId: jobId, flange, drawing, inspection, cadReadback })
  const folder = await mkdtemp(join(root, 'HALV-CAD-'))
  const dwgPath = join(folder, '密集法兰.dwg')
  await writeFile(dwgPath, dwg)
  await writeFile(join(folder, '图纸特性.json'), sheet)
  const featureHash = createHash('sha256').update(sheet).digest('hex')
  const store = new CadLocalResultStore(join(root, 'records'), root)
  await store.save(sessionId, { jobId, flange, dwgPath, featureHash, summary: '密集法兰' })
  return store
}

function management(meta: ReportMeta) {
  const { jobId, mode } = meta
  let current: BalloonPlan = { jobId, operation, mode, revision: 0, rows: [] }
  let frozen: BalloonPlan | undefined
  post.mockReset().mockImplementation(async (_origin, path, options) => {
    if (!options) throw new Error('缺少请求体')
    const body: unknown = JSON.parse(options.body)
    if (path === '/cad/desktop/balloons/read') return Response.json({ code: 200, data: current })
    if (path === '/cad/desktop/balloons') {
      const { requestId: _requestId, ...submitted } = saveBody.parse(body)
      expect(submitted.revision).toBe(current.revision)
      current = { ...submitted, revision: current.revision + 1 }
      return Response.json({ code: 200, data: current })
    }
    if (path === reports) {
      frozen = current
      return Response.json({ code: 200, data: meta })
    }
    if (path !== reports + '/read' || !frozen) throw new Error('缺少已冻结的检验草稿')
    expect(body).toEqual({ jobId, operation, mode, id: meta.id })
    return Response.json({ code: 200, data: { meta, plan: frozen, xlsx: workbook.toString('base64') } })
  })
  download.mockReset().mockResolvedValue({ status: 'saved', path: 'downloads/report' })
}

async function openDraft(session: BalloonSession, mode: BalloonMode) {
  const { result, unmount } = renderHook(() => useBalloonDraft(session, true))
  await waitFor(() => { expect(result.current.busy).toBe('') })
  function draft() {
    expect(result.current.error).toBeUndefined()
    if (!result.current.draft) throw new Error('缺少气泡图')
    return result.current.draft
  }
  await act(async () => { await result.current.load(draft().source, mode, operation) })
  expect(draft().issues).toEqual([])
  expect(result.current.dirty).toBe(false)
  return { result, unmount, draft }
}

async function saveAndReopen(editor: Awaited<ReturnType<typeof openDraft>>, session: BalloonSession, revision: number) {
  const { marks, mode } = editor.draft()
  expect(editor.result.current.dirty).toBe(true)
  await act(async () => { await editor.result.current.save() })
  const saved = editor.draft().current
  expect(saved?.revision).toBe(revision)
  expect(editor.result.current.dirty).toBe(false)
  editor.unmount()
  const reopened = await openDraft(session, mode)
  expect(reopened.draft().current).toEqual(saved)
  expect(reopened.draft().marks).toEqual(marks)
  return reopened
}

function checkPoints({ source, current, mode }: BalloonDraft, meta: ReportMeta) {
  const calls = post.mock.calls.filter(([, path]) => path === reports)
  expect(calls).toHaveLength(1)
  const options = calls[0]?.[2]
  if (!options) throw new Error('未提交检验表')
  const body: unknown = JSON.parse(options.body)
  const { points } = reportBody.parse(body)
  expect(points).toHaveLength(meta.pointCount)
  const remaining = new Map(points.map(row => [row.positionId, row]))
  expect(remaining.size).toBe(points.length)
  const rows = new Map(current?.rows.map(row => [row.key, row]))
  for (const item of source.sheet.characteristics) {
    for (const position of item.positions) {
      const key = JSON.stringify([item.id, mode === 'hole' ? position.holeId : null])
      const row = rows.get(key)
      if (!row || !item.readback) throw new Error('缺少已保存的气泡或尺寸回读 ' + key)
      expect(remaining.get(position.id)).toMatchObject({
        key, number: row.number, signature: row.signature, itemId: item.id,
        design: {
          dimensionId: item.dimensionId, positionLabel: position.label, nominal: item.nominal, unit: item.unit,
          lowerLimit: item.lowerLimit, upperLimit: item.upperLimit, cadValue: item.readback.value, handle: item.readback.handle,
        },
      })
      remaining.delete(position.id)
    }
  }
  expect(remaining.size).toBe(0)
}

function checkSvg({ source, candidates, marks }: BalloonDraft, meta: ReportMeta) {
  const bytes = download.mock.calls[0]?.[1]
  if (!bytes || typeof bytes === 'string') throw new Error('未生成 SVG')
  const doc = new DOMParser().parseFromString(Buffer.from(bytes).toString('utf8'), 'image/svg+xml')
  expect(doc.documentElement.localName).toBe('svg')
  expect(doc.documentElement.textContent).toContain(meta.id)
  expect(doc.querySelectorAll('g[data-number]')).toHaveLength(marks.length)
  const render = balloonRender(source.scene, candidates)
  for (const mark of marks) {
    const candidate = render.byKey.get(mark.key)
    if (!candidate || !mark.center) throw new Error('缺少气泡或特性')
    const label = String(mark.number).padStart(2, '0')
    const group = doc.querySelector('g[data-number="' + label + '"]')
    expect(group?.getAttribute('data-item-id')).toBe(candidate.item.id)
    expect(group?.querySelector('text')?.textContent).toBe(label)
    const ring = group?.querySelector('circle[stroke="black"]')
    expect(ring?.getAttribute('cx')).toBe(String(mark.center[0]))
    expect(ring?.getAttribute('cy')).toBe(String(-mark.center[1]))
    expect(ring?.getAttribute('r')).toBe(String(render.radius))
    if (candidate.holeId) {
      const center = candidate.positions[0]?.center
      if (!center) throw new Error('缺少孔心')
      const line = group?.querySelector('line')
      expect(line?.getAttribute('x2')).toBe(String(center[0]))
      expect(line?.getAttribute('y2')).toBe(String(-center[1]))
    }
  }
}

afterEach(cleanup)

it.each(cases)('$name 保存锁定、重排、重开，按同一修订逐项核对测点和导出气泡', async ({
  input, mode, points, lock,
}) => {
  const root = await mkdtemp(join(tmpdir(), 'halv-dense-flange-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const jobId = randomUUID()
  const store = await deliver(root, jobId, input)
  const api = { cadDrawing: (request: unknown) => drawingBalloons(request, store, archive, origin) }
  const session = { sessionId, jobId, api }
  const target = { jobId, operation, mode }
  const selection = { ...target, requestId: randomUUID(), batch: 'B1', piece: '01', revision: 2 }
  const meta = { ...selection, id: randomUUID(), pointCount: points, measuredCount: 0, createdAt: '2026-12-29T08:00:00Z' }
  management(meta)
  const report = (request: unknown) => drawingReport(request, store, archive, origin)
  const create = { ...selection, sessionId, action: 'report-create' }
  const initial = await openDraft(session, mode)
  const { marks, candidates } = initial.draft()
  expect(marks).toHaveLength(mode === 'group' ? 7 : points)
  expect(marks.filter(row => row.issue || !row.center)).toEqual([])
  const chosen = candidates.findLast(row => row.item.dimensionId === lock + '-dimension')
  if (!chosen) throw new Error('缺少要锁定的气泡')
  const collide = mode === 'hole' && lock !== 'hole'
  const sibling = collide
    ? candidates.find(row => row.holeId === chosen.holeId && row.item.dimensionId === 'hole-dimension') : undefined
  if (collide && !sibling) throw new Error('缺少同孔的孔径气泡')
  const base = marks.find(row => row.key === (sibling ?? chosen).key)?.center
  if (!base) throw new Error('缺少原始圆心')
  const center: BalloonPoint = sibling ? base : [base[0] + 0.1, base[1]]
  act(() => { initial.result.current.place(chosen.key, center, true) })
  const saved = await saveAndReopen(initial, session, 1)
  if (sibling) {
    const conflicts = saved.draft().marks.filter(row => row.issue === '气泡相互重叠')
    expect(conflicts.map(row => row.key)).toEqual([sibling.key, chosen.key])
    await expect(report({ ...create, revision: 1 })).rejects.toThrow('气泡相互重叠')
    expect(post.mock.calls.some(([, path]) => path === reports)).toBe(false)
  }
  act(() => { saved.result.current.arrange() })
  const arranged = saved.draft().marks
  expect(arranged.filter(row => row.issue || !row.center)).toEqual([])
  expect(arranged.filter(row => row.locked)).toMatchObject([{ key: chosen.key, number: chosen.number, center }])
  if (sibling) expect(arranged.find(row => row.key === sibling.key)?.center).not.toEqual(center)
  const reopened = await saveAndReopen(saved, session, 2)
  await expect(report(create)).resolves.toEqual(meta)
  checkPoints(reopened.draft(), meta)
  const read = { ...target, action: 'report-download', sessionId, id: meta.id }
  await report({ ...read, format: 'svg' })
  checkSvg(reopened.draft(), meta)
  await report({ ...read, format: 'xlsx' })
  expect(download).toHaveBeenLastCalledWith('检验表草稿-' + meta.id + '.xlsx', workbook)
})
