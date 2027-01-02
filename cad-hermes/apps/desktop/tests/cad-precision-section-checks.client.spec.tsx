// @vitest-environment jsdom
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { precisionReview } from '../src/cad-precision-contract.ts'
import { CadPrecisionReview } from '../src/client/cad-precision-review.tsx'
import { button, click, recipe, workspaceApi } from './cad-flange-workspace.fixture.ts'

const cadDrawing = workspaceApi()
const sessionId = 'section'
const jobId = 'd'.repeat(64)
const { outerDiameter, boreDiameter, pitchDiameter, holeCount, holeDiameter } = recipe
const holes = Array.from({ length: holeCount }, (_, index) => {
  const angle = 2 * Math.PI * index / holeCount
  return { handle: String(index + 4), center: [pitchDiameter / 2 * Math.cos(angle), pitchDiameter / 2 * Math.sin(angle)],
    angleDegrees: 360 * index / holeCount, radius: holeDiameter / 2 }
})
const handles = holes.map(hole => hole.handle)
const matched = { status: 'matched', confidence: 0.99, needsConfirmation: true }
const bindings = Array.from({ length: 17 }, (_, i) => ({
  ...matched, handle: (160 + i).toString(16), candidateIndices: [i], evidenceFingerprint: i.toString(16).padStart(64, '0'),
}))
const regionBindings = ['upper', 'lower'].map((regionId, i) => ({
  ...matched, regionId, candidateIndices: [i], evidenceFingerprint: (i + 20).toString(16).padStart(64, '0'),
}))
const contours = regionBindings.map((_, i) => {
  const y = 10 * i
  return { points: [[0, y], [10, y], [0, y + 10], [0, y]], bounds: [0, y, 10, y + 10], area: 50, closed: true }
})
const section = {
  page: 2, method: 'vector-section-binding', previewBounds: [0.4, 0.1, 0.7, 0.8],
  segmentCount: 18, contourCount: 2, closedContours: contours, bindings, regionBindings,
  segments: Array.from({ length: 18 }, (_, i) => ({ start: [0, i], end: [10, i], length: 10, directionDegrees: 0 })),
}
const geometry = {
  version: 1, units: 'mm', sourceLayer: 'A', confidence: 1,
  connectionEnd: {
    id: 'end', view: 'end', center: [0, 0], bounds: [-100, -100, 100, 100],
    outer: { handle: '1', diameter: outerDiameter }, bore: { handle: '2', diameter: boreDiameter },
    pitch: { handle: '3', diameter: pitchDiameter, source: 'geometry' },
    holeDiameter, holeCount, holes, entityHandles: ['1', '2', '3', ...handles],
  },
  dimensions: [
    { name: 'D', value: outerDiameter, handles: ['1'] }, { name: 'D1', value: pitchDiameter, handles: ['3'] },
    { name: 'D2', value: boreDiameter, handles: ['2'] }, { name: 'holeDiameter', value: holeDiameter, handles },
  ],
  tableChecks: [], projectionCandidates: [], pdfSectionEvidence: section,
  sectionView: { id: 'section', view: 'section', layer: 'A', handles: bindings.map(item => item.handle), bounds: [0, 0, 10, 20],
    regions: contours.map(({ bounds, area, points }, index) => ({
      id: regionBindings[index]?.regionId, handles: bindings.slice(index * 3, index * 3 + 3).map(item => item.handle),
      bounds, area, points, kind: 'material', needsConfirmation: true,
    })) },
}
const review = precisionReview.parse({
  name: 'valve.dwg · valve.pdf', jobId, units: 'mm', revision: 1, decisions: [], rows: [], connectionGeometry: geometry,
})
const line = { handle: 'a0', evidenceFingerprint: '0'.repeat(64) }
const region = { regionId: 'upper', evidenceFingerprint: '14'.padStart(64, '0'), category: 'material' }
const linesTitle = '逐条核对剖视线'
const regionsTitle = '逐个核对区域'

async function open(source = review) {
  vi.stubGlobal('dshDesktop', { cadDrawing })
  cadDrawing.mockResolvedValueOnce([source])
  render(<CadPrecisionReview sessionId={sessionId} />)
  fireEvent.click(await screen.findByRole('button', { name: '阀门连接端几何证据' }))
}

function rowAction(name: string, action: string) {
  const row = within(screen.getByRole('group', { name }))
  fireEvent.click(row.getByRole('button', { name: action }))
}

it('第 2 页 17 条线和 2 个区域全部匹配时人工核对仍为 0，按需单独展开', async () => {
  await open()
  expect(screen.getByText('PDF 第 2 页 · 剖面')).toBeTruthy()
  expect(screen.getByText('剖视线匹配 17/17')).toBeTruthy()
  expect(screen.getByText('区域匹配 2/2')).toBeTruthy()
  expect(screen.getByText('人工核对 0/19')).toBeTruthy()
  expect(screen.getByText('待核对 19')).toBeTruthy()
  expect(button(linesTitle).getAttribute('aria-expanded')).toBe('false')
  expect(button(regionsTitle).getAttribute('aria-expanded')).toBe('false')
  expect(screen.queryByRole('group', { name: /^(剖视线|剖面区域) /u })).toBeNull()
  click(regionsTitle)
  expect(screen.getAllByRole('group', { name: /^剖面区域 /u })).toHaveLength(2)
  expect(screen.queryByRole('group', { name: /^剖视线 /u })).toBeNull()
  click(regionsTitle)
  click(linesTitle)
  expect(screen.getAllByRole('group', { name: /^剖视线 /u })).toHaveLength(17)
  expect(screen.queryByRole('button', { name: /查看原图位置/u })).toBeNull()
  expect(cadDrawing).toHaveBeenCalledTimes(1)
})

it('第 2 页只给精确匹配且带单项范围的行提供定位，线和区域共用一个行下预览', async () => {
  const lineBounds = [0.45, 0.2, 0.65, 0.21]
  const regionBounds = [0.5, 0.25, 0.625, 0.75]
  await open(precisionReview.parse({
    ...review, connectionGeometry: { ...geometry, pdfSectionEvidence: {
      ...section,
      bindings: [
        { ...bindings[0], previewBounds: lineBounds },
        { ...bindings[1], previewBounds: lineBounds, status: 'ambiguous', candidateIndices: [1, 17] },
        ...bindings.slice(2),
      ],
      regionBindings: [
        { ...regionBindings[0], previewBounds: regionBounds },
        { ...regionBindings[1], previewBounds: regionBounds, status: 'unmatched', candidateIndices: [] },
      ],
    } },
  }))
  click(linesTitle)
  click(regionsTitle)
  expect(screen.getAllByRole('button', { name: /查看原图位置/u })).toHaveLength(2)
  expect(cadDrawing).toHaveBeenCalledTimes(1)
  const image = { data: 'AAAA', width: 800, height: 400, mediaType: 'image/png' }
  const request = { action: 'precision-image', sessionId, jobId, pageId: '2' }
  cadDrawing.mockResolvedValueOnce(image).mockResolvedValueOnce(image)
  click('查看原图位置 · 剖视线 a0')
  const lineMarker = await screen.findByRole('img', { name: '当前来源位置框 · 剖视线 a0' })
  expect(lineMarker.style).toMatchObject({ left: '45%', top: '20%', width: '20%', height: '1%' })
  expect(cadDrawing).toHaveBeenLastCalledWith(request)
  const lineButton = button('收起原图位置 · 剖视线 a0')
  expect(lineButton.getAttribute('aria-expanded')).toBe('true')
  expect(lineButton.parentElement?.nextElementSibling?.contains(lineMarker)).toBe(true)
  click('查看原图位置 · 剖面区域 upper')
  const regionMarker = await screen.findByRole('img', { name: '当前来源位置框 · 剖面区域 upper' })
  expect(regionMarker.style).toMatchObject({ left: '50%', top: '25%', width: '12.5%', height: '50%' })
  expect(cadDrawing).toHaveBeenLastCalledWith(request)
  expect(lineMarker.isConnected).toBe(false)
  expect(button('查看原图位置 · 剖视线 a0').getAttribute('aria-expanded')).toBe('false')
  const regionButton = button('收起原图位置 · 剖面区域 upper')
  expect(regionButton.parentElement?.nextElementSibling?.contains(regionMarker)).toBe(true)
  fireEvent.click(regionButton)
  expect(screen.queryByRole('img', { name: /当前来源位置框/u })).toBeNull()
  expect(screen.getByText('人工核对 0/19')).toBeTruthy()
  expect(cadDrawing).toHaveBeenCalledTimes(3)
})

it('保存回执后才更新进度，折叠重开可单独撤销线和区域', async () => {
  await open()
  click(linesTitle)
  const response = Promise.withResolvers<unknown>()
  cadDrawing.mockReturnValueOnce(response.promise)
  rowAction('剖视线 a0', '确认绑定')
  expect(screen.getByText('人工核对 0/19')).toBeTruthy()
  const saved = { ...review, revision: 2, sectionBindingDecisions: [{ ...line, status: 'accepted' }] }
  await act(async () => { response.resolve(saved) })
  expect(screen.getByText('人工核对 1/19')).toBeTruthy()
  expect(button(linesTitle).getAttribute('aria-expanded')).toBe('true')
  click(linesTitle)
  click(regionsTitle)
  const savedRegion = { ...region, status: 'accepted' }
  cadDrawing.mockResolvedValueOnce({ ...saved, revision: 3, sectionRegionDecisions: [savedRegion] })
  rowAction('剖面区域 upper', '确认区域')
  await screen.findByText('人工核对 2/19')
  click(linesTitle)
  cadDrawing.mockResolvedValueOnce({ ...review, revision: 4, sectionRegionDecisions: [savedRegion] })
  rowAction('剖视线 a0', '恢复待核')
  await screen.findByText('人工核对 1/19')
  expect(cadDrawing).toHaveBeenLastCalledWith({
    action: 'precision-section-binding-save', sessionId, jobId, revision: 3, ...line, status: 'pending',
  })
  cadDrawing.mockResolvedValueOnce({ ...review, revision: 5 })
  rowAction('剖面区域 upper', '恢复待核')
  await screen.findByText('人工核对 0/19')
  expect(cadDrawing).toHaveBeenLastCalledWith({
    action: 'precision-section-region-save', sessionId, jobId, revision: 4, ...region, status: 'pending',
  })
})

it('歧义和未匹配不计入匹配数，拒绝计入人工进度，失效指纹不计入确认', async () => {
  await open(precisionReview.parse({
    ...review, connectionGeometry: { ...geometry, pdfSectionEvidence: {
      ...section,
      bindings: [{ ...bindings[0], status: 'ambiguous', candidateIndices: [0, 17] }, ...bindings.slice(1)],
      regionBindings: [{ ...regionBindings[0], status: 'unmatched', candidateIndices: [] }, regionBindings[1]],
    } },
    sectionBindingDecisions: [{ ...line, status: 'accepted', evidenceFingerprint: 'f'.repeat(64) }],
    sectionRegionDecisions: [{ ...region, status: 'rejected' }],
  }))
  expect(screen.getByText('剖视线匹配 16/17')).toBeTruthy()
  expect(screen.getByText('区域匹配 1/2')).toBeTruthy()
  expect(screen.getByText('人工核对 1/19')).toBeTruthy()
  expect(screen.getByText('已确认 0')).toBeTruthy()
  expect(screen.getByText('已拒绝 1')).toBeTruthy()
  expect(screen.getByText('待核对 18')).toBeTruthy()
})

