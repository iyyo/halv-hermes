// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { precisionReview } from '../src/cad-precision-contract.ts'
import { PrecisionTitles } from '../src/client/cad-precision-titles.tsx'
import { click, recipe, workspaceApi } from './cad-flange-workspace.fixture.ts'

const cadDrawing = workspaceApi()
const sessionId = 'profile-preview'
const jobId = 'c'.repeat(64)
const { outerDiameter, boreDiameter, pitchDiameter, holeDiameter, holeCount } = recipe
const holes = Array.from({ length: holeCount }, (_, index) => {
  const angle = index * 2 * Math.PI / holeCount
  return {
    handle: String(index + 4), angleDegrees: index * 360 / holeCount, radius: holeDiameter / 2,
    center: [pitchDiameter / 2 * Math.cos(angle), pitchDiameter / 2 * Math.sin(angle)],
  }
})
const handles = holes.map(hole => hole.handle)
const profileBounds = [0.1, 0.25, 0.9, 0.65] as const
const profileBox = { left: '10%', top: '25%', width: '80%', height: '40%' }
const endBox = { left: '62.5%', top: '20%', width: '25%', height: '50%' }

function openPdf(previewBounds?: readonly [number, number, number, number]) {
  const review = precisionReview.parse({
    jobId, name: 'valve.dwg · valve.pdf', units: 'mm', revision: 1, rows: [], decisions: [],
    titleEvidence: { dwg: [], pdf: [], pdfPageText: [true, false] },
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
      sectionView: { id: 'section', view: 'section', layer: 'A', handles: ['A', 'B'], bounds: [0, 0, 320, 80] },
      pageAnchor: { method: 'vector-hole-pattern', page: 2, boundsRatio: [0.625, 0.2, 0.875, 0.7],
        modelCenter: [0, 0], pdfCenter: [600, 180], pointsPerUnit: 1, confidence: 1 },
      sectionHint: { page: 1, boundsRatio: [0.2, 0.1, 0.5, 0.7], strokeCount: 206 },
      pdfSectionEvidence: {
        page: 2, method: 'vector-section-binding', segmentCount: 2, contourCount: 0, closedContours: [], bindings: [],
        segments: [80, 720].map(x => ({ start: [x, 100], end: [x, 260], length: 160, directionDegrees: 90 })),
        ...previewBounds && { previewBounds },
      },
    },
  })
  vi.stubGlobal('dshDesktop', { cadDrawing })
  cadDrawing.mockResolvedValue({ data: 'AAAA', width: 800, height: 400, mediaType: 'image/png' })
  render(<PrecisionTitles review={review} sessionId={sessionId} zh />)
  click('对照 PDF')
}

async function expectBox(page: number, description: string) {
  expect(screen.getByRole('combobox', { name: 'PDF 页码' }).textContent).toBe(`PDF 第 ${page} 页`)
  await screen.findByRole('img', { name: `原图预览 · 第 ${page} 页` })
  expect(cadDrawing).toHaveBeenLastCalledWith({ action: 'precision-image', sessionId, jobId, pageId: String(page) })
  const marker = screen.getByRole('img', { name: /当前来源位置框/u })
  expect(marker.getAttribute('aria-label')).toContain(description)
  expect(screen.getByRole('region', { name: /当前来源位置框/u }).getAttribute('aria-label')).toContain(description)
  return marker.style
}

it('第 2 页无文字层时切换两端侧视轮廓，返回连接端后恢复外圆位置框', async () => {
  openPdf(profileBounds)
  expect(await expectBox(2, '连接端')).toMatchObject(endBox)
  click('查看侧视轮廓')
  expect(await expectBox(2, '侧视轮廓')).toMatchObject(profileBox)
  click('查看连接端')
  expect(await expectBox(2, '连接端')).toMatchObject(endBox)
})

it('第 2 页侧视轮廓与第 1 页剖面候选可直接双向切换', async () => {
  openPdf(profileBounds)
  click('查看侧视轮廓')
  await expectBox(2, '侧视轮廓')
  click('查看剖面候选')
  expect(await expectBox(1, '剖面候选')).toMatchObject({ left: '20%', top: '10%', width: '30%', height: '60%' })
  expect(screen.getByText(/206 条斜线/u)).toBeTruthy()
  click('查看侧视轮廓')
  expect(await expectBox(2, '侧视轮廓')).toMatchObject(profileBox)
  expect(screen.queryByText(/206 条斜线/u)).toBeNull()
})

it('旧记录缺少侧视框时仍可独立查看剖面候选', async () => {
  openPdf()
  await expectBox(2, '连接端')
  expect(screen.queryByRole('button', { name: '查看侧视轮廓' })).toBeNull()
  click('查看剖面候选')
  await expectBox(1, '剖面候选')
})
