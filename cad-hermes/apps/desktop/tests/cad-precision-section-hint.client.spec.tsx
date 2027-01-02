// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { precisionReview } from '../src/cad-precision-contract.ts'
import { connectionPdfMatches } from '../src/cad-precision-pair.ts'
import { PrecisionTitles } from '../src/client/cad-precision-titles.tsx'
import { click, recipe, workspaceApi } from './cad-flange-workspace.fixture.ts'

const cadDrawing = workspaceApi()
const sessionId = 'section-preview'
const jobId = 'd'.repeat(64)
const { outerDiameter, boreDiameter, pitchDiameter, holeCount, holeDiameter } = recipe
const holes = Array.from({ length: holeCount }, (_, index) => {
  const angle = index * 2 * Math.PI / holeCount
  return {
    handle: String(index + 4), radius: holeDiameter / 2, angleDegrees: index * 360 / holeCount,
    center: [pitchDiameter / 2 * Math.cos(angle), pitchDiameter / 2 * Math.sin(angle)],
  }
})
const handles = holes.map(hole => hole.handle)
const dwg = [{ field: 'number', value: 'V01', handle: '11' }, { field: 'revision', value: 'A', handle: '12' }]

function pairedReview(sectionPage?: number) {
  return precisionReview.parse({
    jobId, name: 'valve.dwg · valve.pdf', units: 'mm', revision: 1, rows: [], decisions: [],
    titleEvidence: { dwg, pdfPageText: [true, true],
      pdf: [1, 2].flatMap(page => dwg.map(({ field, value }) => ({ page, field, value }))) },
    connectionGeometry: {
      version: 1, units: 'mm', sourceLayer: 'A', confidence: 1,
      connectionEnd: {
        id: 'end', view: 'end', center: [0, 0], bounds: [-100, -100, 100, 100],
        outer: { handle: '1', diameter: outerDiameter }, bore: { handle: '2', diameter: boreDiameter },
        pitch: { handle: '3', diameter: pitchDiameter, source: 'geometry' },
        holeDiameter, holeCount, holes, entityHandles: ['1', '2', '3', ...handles],
      },
      dimensions: [
        { name: 'D', value: outerDiameter, handles: ['1'] }, { name: 'D1', value: pitchDiameter, handles: ['3'] },
        { name: 'D2', value: boreDiameter, handles: ['2'] }, { name: 'holeCount', value: holeCount, handles },
        { name: 'holeDiameter', value: holeDiameter, handles },
      ],
      tableChecks: [], projectionCandidates: [],
      sectionView: { id: 'section', view: 'section', layer: 'A', handles: ['A'], bounds: [0, 0, 10, 10] },
      pageAnchor: { method: 'vector-hole-pattern', page: 2, boundsRatio: [0.125, 0.2, 0.375, 0.7],
        modelCenter: [0, 0], pdfCenter: [200, 180], pointsPerUnit: 1, confidence: 1 },
      sectionHint: { page: 1, boundsRatio: [0.4, 0.1, 0.8, 0.6], strokeCount: 206 },
      pdfSectionEvidence: sectionPage && {
        page: sectionPage, method: 'vector-section-binding', segmentCount: 1, contourCount: 0, closedContours: [],
        segments: [{ start: [0, 0], end: [10, 0], length: 10, directionDegrees: 0 }],
        bindings: [{ handle: 'A', candidateIndices: [0], status: 'matched', confidence: 1,
          needsConfirmation: true, evidenceFingerprint: 'a'.repeat(64) }],
      },
    },
  })
}

async function expectPreview(page: number, description: string) {
  expect(screen.getByRole('combobox', { name: 'PDF 页码' }).textContent).toBe(`PDF 第 ${page} 页`)
  await screen.findByRole('img', { name: `原图预览 · 第 ${page} 页` })
  expect(cadDrawing).toHaveBeenLastCalledWith({ action: 'precision-image', sessionId, jobId, pageId: String(page) })
  const name = '当前来源位置框 · ' + description
  expect(screen.getByRole('region', { name })).toBeTruthy()
  return screen.getByRole('img', { name }).style
}

it('从第 2 页连接端查看第 1 页只读剖面候选，再返回连接端时恢复原位置框', async () => {
  vi.stubGlobal('dshDesktop', { cadDrawing })
  cadDrawing.mockResolvedValue({ data: 'AAAA', width: 800, height: 400, mediaType: 'image/png' })
  render(<PrecisionTitles review={pairedReview()} sessionId={sessionId} zh />)
  expect(screen.getByRole('combobox', { name: 'PDF 页码' }).textContent).toBe('PDF 第 2 页')
  click('查看剖面候选')
  expect(await expectPreview(1, '剖面候选')).toMatchObject({ left: '40%', top: '10%', width: '40%', height: '50%' })
  const hint = '框内检测到 206 条斜线，剖面归属待核对。'
  expect(screen.getByText(hint)).toBeTruthy()
  click('查看连接端')
  expect(await expectPreview(2, '连接端')).toMatchObject({ left: '12.5%', top: '20%', width: '25%', height: '50%' })
  expect(screen.queryByText(hint)).toBeNull()
  expect(screen.getByRole('button', { name: '查看剖面候选' })).toBeTruthy()
  expect(cadDrawing).toHaveBeenCalledTimes(2)
})

it('两页图签均相符时，独立剖面提示不影响建稿，实际剖视绑定必须与连接端同页', () => {
  expect(connectionPdfMatches(pairedReview())).toBe(true)
  expect(connectionPdfMatches(pairedReview(1))).toBe(false)
  expect(connectionPdfMatches(pairedReview(2))).toBe(true)
})
