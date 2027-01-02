// @vitest-environment jsdom
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { precisionReview, type PrecisionReview } from '../src/cad-precision-contract.ts'
import { PrecisionStore } from '../src/cad-precision-store.ts'
import { CadPrecisionReview } from '../src/client/cad-precision-review.tsx'
import { choose } from './cad-flange-group-controls.fixture.ts'
import { button, click, workspaceApi } from './cad-flange-workspace.fixture.ts'

const cadDrawing = workspaceApi()
const sessionId = 'connection'
const projection = { id: 'end-section', evidenceFingerprint: 'a'.repeat(64) }
const line = { handle: '14ad', evidenceFingerprint: 'b'.repeat(64) }
const region = { regionId: 'section-region', evidenceFingerprint: 'c'.repeat(64) }
const geometry: NonNullable<PrecisionReview['connectionGeometry']> = {
  version: 1, units: 'mm', sourceLayer: 'A', confidence: 0.99,
  connectionEnd: {
    id: 'end', view: 'end', center: [0, 0], bounds: [-100, -100, 100, 100],
    outer: { handle: '1', diameter: 200 }, bore: { handle: '2', diameter: 132 },
    pitch: { handle: '3', diameter: 160, source: 'geometry' }, holeDiameter: 18, holeCount: 4,
    holes: Array.from({ length: 4 }, (_, index) => ({
      handle: String(4 + index), center: [80 * Math.cos(index * Math.PI / 2), 80 * Math.sin(index * Math.PI / 2)],
      radius: 9, angleDegrees: 90 * index,
    })),
    entityHandles: ['1', '2', '3', '4', '5', '6', '7'],
  },
  dimensions: [
    { name: 'D', value: 200, handles: ['1'] }, { name: 'D1', value: 160, handles: ['3'] },
    { name: 'D2', value: 132, handles: ['2'] }, { name: 'holeDiameter', value: 18, handles: ['4'] },
  ],
  tableChecks: [],
  projectionCandidates: [{ ...projection, sourceView: 'end', targetView: 'section', relation: 'orthographic',
    axis: 'x', evidence: { sourceHandles: ['1'], targetHandles: ['14ad'] }, needsConfirmation: true, reason: '待核' }],
  sectionView: { id: 'section', view: 'section', layer: 'A', handles: ['14ad', '14ae', '14af'], bounds: [0, 0, 10, 10],
    regions: [{ id: region.regionId, handles: ['14ad', '14ae', '14af'], points: [[0, 0], [10, 0], [0, 10], [0, 0]],
      bounds: [0, 0, 10, 10], area: 50, kind: 'material', needsConfirmation: true }] },
  pdfSectionEvidence: {
    page: 1, method: 'vector-section-binding', segmentCount: 2, contourCount: 1,
    segments: [{ start: [0, 0], end: [10, 0], length: 10, directionDegrees: 0 },
      { start: [0, 1], end: [10, 1], length: 10, directionDegrees: 0 }],
    closedContours: [{ points: [[0, 0], [10, 0], [0, 10], [0, 0]], bounds: [0, 0, 10, 10], area: 50, closed: true }],
    bindings: [{ ...line, candidateIndices: [0, 1], status: 'ambiguous', confidence: 0.5, needsConfirmation: true }],
    regionBindings: [{ ...region, candidateIndices: [0], status: 'matched', confidence: 0.99, needsConfirmation: true }],
  },
}

async function open() {
  vi.stubGlobal('dshDesktop', { cadDrawing })
  const view = render(<CadPrecisionReview sessionId={sessionId} />)
  fireEvent.click(await screen.findByRole('button', { name: '阀门连接端几何证据' }))
  return view
}

function pageReview(method: NonNullable<typeof geometry.pageAnchor>['method'], page: number,
  secondHasText = true, boundsRatio?: [number, number, number, number]): PrecisionReview {
  const dwg = [
    { field: 'number' as const, value: 'V01', handle: '11' },
    { field: 'revision' as const, value: 'A', handle: '12' },
  ]
  return {
    name: 'valve.dwg · valve.pdf', jobId: 'd'.repeat(64), units: 'mm', revision: 1, decisions: [], rows: [],
    connectionGeometry: { ...geometry, pdfSectionEvidence: undefined, pageAnchor: {
      method, page, boundsRatio, modelCenter: [0, 0], pdfCenter: [300, 400], pointsPerUnit: 1, confidence: 0.8,
    } },
    titleEvidence: {
      dwg, pdfPageText: [true, secondHasText],
      pdf: [1, 2].flatMap(number => dwg.map(({ field, value }) => ({ field, value, page: number }))),
    },
  }
}

const image = { data: 'AAAA', width: 20, height: 10, mediaType: 'image/png' }

async function expectPage(jobId: string, page: number) {
  expect(screen.getByRole('combobox', { name: 'PDF 页码' }).textContent).toBe(`PDF 第 ${page} 页`)
  await screen.findByRole('img', { name: `原图预览 · 第 ${page} 页` })
  expect(cadDrawing).toHaveBeenLastCalledWith({ action: 'precision-image', sessionId, jobId, pageId: String(page) })
}

it('孔阵列在第 2 页高亮连接端外圆，切回第 1 页清除选区并在刷新后保留页码', async () => {
  const review = pageReview('vector-hole-pattern', 2, true, [0.125, 0.2, 0.375, 0.7])
  cadDrawing.mockResolvedValueOnce([review]).mockResolvedValueOnce(image).mockResolvedValueOnce(image)
  await open()
  expect(button('建立连接端识别稿')).toHaveProperty('disabled', false)
  expect(cadDrawing).toHaveBeenCalledTimes(1)
  click('对照 PDF')
  await expectPage(review.jobId, 2)
  const marker = screen.getByRole('img', { name: /当前来源位置框.*连接端/u })
  expect(marker.style).toMatchObject({ left: '12.5%', top: '20%', width: '25%', height: '50%' })
  await choose('PDF 页码', 'PDF 第 1 页')
  await expectPage(review.jobId, 1)
  expect(screen.queryByRole('img', { name: /当前来源位置框/u })).toBeNull()
  expect(screen.queryByRole('region', { name: /当前来源位置框/u })).toBeNull()
  cadDrawing.mockResolvedValueOnce([{ ...review, revision: 2 }])
  await act(async () => { click('刷新') })
  expect(cadDrawing).toHaveBeenLastCalledWith({ action: 'precision-list', sessionId })
  expect(screen.getByRole('combobox', { name: 'PDF 页码' }).textContent).toBe('PDF 第 1 页')
  expect(screen.getByRole('img', { name: '原图预览 · 第 1 页' })).toBeTruthy()
  expect(screen.queryByRole('img', { name: /当前来源位置框/u })).toBeNull()
})

it.each([
  ['vector-concentric-circles', 2],
  ['vector-hole-pattern', 3],
] as const)('旧锚或越界页 %s 第 %i 页回退到第 1 页', async (method, page) => {
  const review = pageReview(method, page)
  cadDrawing.mockResolvedValueOnce([review]).mockResolvedValueOnce(image)
  await open()
  click('对照 PDF')
  await expectPage(review.jobId, 1)
})

it('第 2 页无文字层仍可定位，即使两页图签相符且切回第 1 页也禁止按同版建稿', async () => {
  const review = pageReview('vector-hole-pattern', 2, false)
  cadDrawing.mockResolvedValueOnce([review]).mockResolvedValue(image)
  await open()
  expect(screen.getByText(/本页未提取到文字/u)).toBeTruthy()
  expect(button('建立连接端识别稿')).toHaveProperty('disabled', true)
  click('对照 PDF')
  await expectPage(review.jobId, 2)
  expect(screen.queryByRole('img', { name: /当前来源位置框/u })).toBeNull()
  await choose('PDF 页码', 'PDF 第 1 页')
  await expectPage(review.jobId, 1)
  expect(button('建立连接端识别稿')).toHaveProperty('disabled', true)
})

it('连接端按投影 ID、线句柄和区域 ID 保存，重新打开后可单独撤销剖视线', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'precision-buttons-'))
  try {
    const store = new PrecisionStore(folder, () => 'owner', vi.fn())
    await store.capture(sessionId, 'owner', {
      sourceSha256: 'd'.repeat(64), units: 4, dimensions: [], inserts: [], connectionGeometry: geometry,
    }, join(folder, 'valve.dwg'))
    cadDrawing.mockImplementation(request => store.handle(request))
    const view = await open()
    click('确认投影')
    await screen.findByText('已确认')
    await choose('剖视线 14ad 候选', 'PDF 候选 1')
    click('确认绑定')
    await screen.findByText('已确认 1')
    click('确认区域')
    await screen.findByText('已核对')
    view.unmount()

    await open()
    expect(screen.getAllByRole('button', { name: '恢复待核' })).toHaveLength(3)
    const binding = within(screen.getByRole('group', { name: '剖视线 14ad' }))
    expect(binding.getByRole('combobox').textContent).toContain('PDF 候选 1')
    fireEvent.click(binding.getByRole('button', { name: '恢复待核' }))
    await binding.findByText('待核对')
    const [saved] = precisionReview.array().parse(await store.handle({ action: 'precision-list', sessionId }))
    expect(saved?.revision).toBe(5)
    expect(saved?.sectionBindingDecisions).toBeUndefined()
    expect(saved?.projectionDecisions).toEqual([{ ...projection, status: 'accepted' }])
    expect(saved?.sectionRegionDecisions).toEqual([{ ...region, status: 'accepted', category: 'material' }])
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})

it('投影保存期间保留待核状态，回执中目标重复时允许重试', async () => {
  const review: PrecisionReview = {
    name: 'valve.dwg', jobId: 'd'.repeat(64), units: 'mm', revision: 1, connectionGeometry: geometry, decisions: [],
    rows: [{ id: 'B', handle: 'B', view: '剖视图', unit: 'mm', status: '待核', options: [] }],
  }
  const request = Promise.withResolvers<unknown>()
  cadDrawing.mockResolvedValueOnce([review]).mockReturnValueOnce(request.promise)
  await open()
  click('确认投影')
  expect(button('保存中')).toHaveProperty('disabled', true)
  expect(button('保存确认')).toHaveProperty('disabled', true)
  expect(screen.queryByText('已确认')).toBeNull()
  const decision = { ...projection, status: 'accepted' }
  await act(async () => { request.resolve({ ...review, revision: 2, projectionDecisions: [decision, decision] }) })
  expect(await screen.findByText('投影确认保存失败，请重试。')).toBeTruthy()
  cadDrawing.mockResolvedValueOnce({ ...review, revision: 2, projectionDecisions: [decision] })
  click('确认投影')
  await screen.findByText('已确认')
  expect(cadDrawing).toHaveBeenLastCalledWith({
    action: 'precision-projection-save', sessionId, jobId: review.jobId, revision: 1, ...decision,
  })
})

it('剖视线和区域回执须匹配目标、候选序号、指纹与类别，失败后保留选择', async () => {
  const review: PrecisionReview = {
    name: 'valve.dwg', jobId: 'd'.repeat(64), units: 'mm', revision: 1, connectionGeometry: geometry, decisions: [], rows: [],
  }
  cadDrawing.mockResolvedValueOnce([review])
  await open()
  await choose('剖视线 14ad 候选', 'PDF 候选 2')
  const binding = within(screen.getByRole('group', { name: '剖视线 14ad' }))
  for (const mismatch of [{ handle: '14ae' }, { candidateIndex: 0 }, { evidenceFingerprint: 'f'.repeat(64) }]) {
    cadDrawing.mockResolvedValueOnce({ ...review, revision: 2,
      sectionBindingDecisions: [{ ...line, status: 'accepted', candidateIndex: 1, ...mismatch }] })
    fireEvent.click(binding.getByRole('button', { name: '确认绑定' }))
    expect(await binding.findByRole('alert')).toBeTruthy()
    expect(binding.getByRole('combobox').textContent).toContain('PDF 候选 2')
  }
  await choose('工程类别', '轴 / 杆件')
  cadDrawing.mockResolvedValueOnce({ ...review, revision: 2,
    sectionRegionDecisions: [{ ...region, status: 'accepted', category: 'material' }] })
  click('确认区域')
  expect(await screen.findByText('剖面区域保存失败，请重试。')).toBeTruthy()
  expect(screen.getByRole('combobox', { name: '工程类别' }).textContent).toContain('轴 / 杆件')
  expect(cadDrawing).toHaveBeenLastCalledWith({
    action: 'precision-section-region-save', sessionId, jobId: review.jobId, revision: 1, ...region, status: 'accepted', category: 'shaft',
  })
})
