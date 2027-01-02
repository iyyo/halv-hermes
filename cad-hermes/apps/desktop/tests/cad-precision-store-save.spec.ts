import { mkdtemp, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { precisionReview } from '../src/cad-precision-contract.ts'
import * as records from '../src/cad-precision-record.ts'
import { PrecisionStore } from '../src/cad-precision-store.ts'

const sessionId = 'section-review'
const pdf = '%PDF-1.7 section A'
const line = { handle: 'A1', evidenceFingerprint: records.digest('line') }
const region = { regionId: 'section-area', evidenceFingerprint: records.digest('area') }
const bounds = [0, 0, 10, 10]
const points = [[0, 0], [10, 0], [0, 10], [0, 0]] as const
const handles = ['A1', 'A2', 'A3']
const geometry = {
  version: 1, units: 'mm', sourceLayer: 'SECTION', confidence: .98,
  connectionEnd: {
    id: 'end', view: 'end', center: [0, 0], bounds: [-30, -30, 30, 30],
    outer: { handle: '10', diameter: 60 }, bore: { handle: '11', diameter: 20 },
    pitch: { handle: '12', diameter: 40, source: 'geometry' }, holeDiameter: 6, holeCount: 4,
    holes: [[20, 0], [0, 20], [-20, 0], [0, -20]].map((center, index) => ({
      handle: String(20 + index), center, radius: 3, angleDegrees: index * 90,
    })),
    entityHandles: ['10', '11', '12', '20', '21', '22', '23'],
  },
  dimensions: [
    { name: 'D', value: 60, handles: ['10'] }, { name: 'D2', value: 20, handles: ['11'] },
    { name: 'D1', value: 40, handles: ['12'] }, { name: 'holeDiameter', value: 6, handles: ['20'] },
  ],
  projectionCandidates: [], tableChecks: [],
  sectionView: {
    id: 'section', view: 'section', layer: 'SECTION', handles, bounds,
    segments: handles.map((handle, index) => ({ handle, start: points[index], end: points[index + 1] })),
    regions: [{ id: region.regionId, handles, points, bounds, area: 50, kind: 'unknown', needsConfirmation: true }],
  },
  pdfSectionEvidence: {
    page: 1, method: 'vector-section-binding', segmentCount: 1, contourCount: 2,
    segments: [{ start: [0, 0], end: [10, 0], length: 10, directionDegrees: 0 }],
    closedContours: [0, 1].map(offset => ({ points: points.map(([x, y]) => [x + offset, y]),
      bounds: [offset, 0, 10 + offset, 10], area: 50, closed: true })),
    bindings: [{ ...line, candidateIndices: [0], status: 'matched', confidence: .99, needsConfirmation: true }],
    regionBindings: [{ ...region, candidateIndices: [0, 1], status: 'ambiguous', confidence: .5, needsConfirmation: true }],
  },
}

async function setup(source: 'paired' | 'dwg' | 'digest-only' | 'path-only' = 'paired') {
  const folder = await mkdtemp(join(tmpdir(), 'cad-section-save-'))
  onTestFinished(() => rm(folder, { recursive: true, force: true }))
  const account = { owner: 'one' }
  const publish = vi.fn()
  const open = () => new PrecisionStore(folder, () => account.owner, publish)
  const store = open()
  const pdfPath = join(folder, 'section.pdf')
  const withPath = source === 'paired' || source === 'path-only'
  if (withPath) await writeFile(pdfPath, pdf)
  const report = {
    units: 4, dimensions: [], inserts: [], sourceSha256: records.digest('section.dwg'), connectionGeometry: geometry,
    ...((source === 'paired' || source === 'digest-only') && { pdfSha256: records.digest(pdf) }),
  }
  const review = precisionReview.parse(await store.capture(sessionId, account.owner, report,
    join(folder, 'section.dwg'), withPath ? pdfPath : undefined))
  publish.mockClear()
  const list = () => open().handle({ action: 'precision-list', sessionId })
  const request = { sessionId, jobId: review.jobId, revision: review.revision, status: 'accepted' }
  return { account, store, request, review, list, publish, pdfPath }
}

describe.each([
  { action: 'precision-section-binding-save', decision: line, key: 'sectionBindingDecisions' },
  { action: 'precision-section-region-save', decision: { ...region, category: 'shaft', candidateIndex: 1 },
    key: 'sectionRegionDecisions' },
] as const)('$action', ({ action, decision, key }) => {
  it('同名等长替换、移走均不能采纳，恢复原件后可按原修订重试', async () => {
    const { store, request, review, list, publish, pdfPath } = await setup()
    const accept = { ...request, action, ...decision }
    await writeFile(pdfPath, '%PDF-1.7 section B')
    await expect(store.handle(accept)).rejects.toThrow('原 PDF 已变化')
    await unlink(pdfPath)
    await expect(store.handle(accept)).rejects.toThrow('原 PDF 已移走')
    expect(publish).not.toHaveBeenCalled()
    expect(await list()).toEqual([review])
    await writeFile(pdfPath, pdf)
    const saved = precisionReview.parse(await store.handle(accept))
    expect(saved.revision).toBe(review.revision + 1)
    expect(saved[key]).toEqual([{ ...decision, status: 'accepted' }])
    expect(await list()).toEqual([saved])
  })

  it('重复确认复核原件且不增加修订，原件缺失仍可拒绝和撤销', async () => {
    const { store, request, pdfPath, list } = await setup()
    const accept = { ...request, action, ...decision }
    const saved = precisionReview.parse(await store.handle(accept))
    const repeat = { ...accept, revision: saved.revision }
    expect(await store.handle(repeat)).toEqual(saved)
    await unlink(pdfPath)
    await expect(store.handle(accept)).rejects.toThrow('尺寸依据已有更新')
    await expect(store.handle(repeat)).rejects.toThrow('原 PDF 已移走')
    expect(await list()).toEqual([saved])
    const rejected = precisionReview.parse(await store.handle({ ...repeat, status: 'rejected' }))
    expect(rejected[key]).toMatchObject([{ status: 'rejected' }])
    const pending = precisionReview.parse(await store.handle({ ...repeat, revision: rejected.revision, status: 'pending' }))
    expect(pending[key]).toBeUndefined()
    expect(await list()).toEqual([pending])
  })

  it('旧纯 DWG 保留确认能力，配套来源缺摘要或路径时拦截', async () => {
    const { store, request } = await setup('dwg')
    expect(await store.handle({ ...request, action, ...decision })).toMatchObject({ revision: request.revision + 1 })
    for (const mode of ['digest-only', 'path-only'] as const) {
      const partial = await setup(mode)
      await expect(partial.store.handle({ ...partial.request, action, ...decision })).rejects.toThrow('原 PDF 不可用')
      expect(await partial.list()).toEqual([partial.review])
    }
  })

  it('在读取原件期间切换账号，两个账号都不写入确认', async () => {
    const { account, store, request, review, publish, list } = await setup()
    const read = records.originalPdf
    const spy = vi.spyOn(records, 'originalPdf').mockImplementationOnce(async (data) => {
      const bytes = await read(data)
      account.owner = 'two'
      return bytes
    })
    onTestFinished(() => { spy.mockRestore() })
    await expect(store.handle({ ...request, action, ...decision })).rejects.toThrow('账号已变化')
    expect(publish).not.toHaveBeenCalled()
    expect(await list()).toEqual([])
    account.owner = 'one'
    expect(await list()).toEqual([review])
  })
})
