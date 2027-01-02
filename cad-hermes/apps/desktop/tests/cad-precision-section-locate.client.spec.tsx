// @vitest-environment jsdom
import { act, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { connectionGeometry } from '../src/cad-precision-contract.ts'
import { PrecisionConnectionGeometry } from '../src/client/cad-precision-connection.tsx'
import { click, workspaceApi } from './cad-flange-workspace.fixture.ts'

const cadDrawing = workspaceApi()
const image = { data: 'AAAA', width: 842, height: 595, mediaType: 'image/png' }
const source = { sessionId: 'section', jobId: 'd'.repeat(64), page: 2 }
const line = { handle: '14AD', evidenceFingerprint: 'a'.repeat(64) }
const region = { regionId: 'section-region-14AD', evidenceFingerprint: 'b'.repeat(64) }
const matched = { status: 'matched', confidence: 0.99, needsConfirmation: true, candidateIndices: [0] }
const handles = ['14AD', '14AE', '14AF', '14B0', '14B1', '14B2', '14B3', '14B4']
const holes = Array.from({ length: 8 }, (_, i) => {
  const angleDegrees = 22.5 + i * 45
  const angle = angleDegrees * Math.PI / 180
  return { handle: (0x14a3 + i).toString(16), angleDegrees, radius: 9, center: [130 + 80 * Math.cos(angle), 145 + 80 * Math.sin(angle)] }
})
const holeHandles = holes.map(hole => hole.handle)

// Q944F 第 2 页的首条剖视线和所属闭合区域，保留各自的整页归一化范围。
const section = {
  page: 2, method: 'vector-section-binding', previewBounds: [0.482, 0.257, 0.89615, 0.75939],
  segmentCount: 1, segments: [{ start: [405.84, 349.92], end: [408.36, 349.92], length: 2.52, directionDegrees: 0 }],
  contourCount: 1, closedContours: [{ closed: true, bounds: [405.84, 143.16, 438.24, 392.28], area: 7857.9936,
    points: [[405.84, 349.92], [408.36, 349.92], [408.36, 392.28], [438.24, 392.28], [438.24, 143.16],
      [408.36, 143.16], [408.36, 185.52], [405.84, 185.52], [405.84, 349.92]] }],
  bindings: [{ ...matched, ...line, previewBounds: [0.47, 0.3999, 0.49699, 0.4239] }],
  regionBindings: [{ ...matched, ...region, previewBounds: [0.478, 0.33671, 0.52448, 0.76339] }],
}
const geometry = {
  version: 1, units: 'mm', sourceLayer: 'A', confidence: 1, tableChecks: [], projectionCandidates: [],
  connectionEnd: { id: 'end', view: 'end', center: [130, 145], bounds: [30, 45, 230, 245],
    outer: { handle: '14A0', diameter: 200 }, bore: { handle: '14A1', diameter: 132 },
    pitch: { handle: '14A2', diameter: 160, source: 'geometry' }, holeDiameter: 18, holeCount: 8,
    holes, entityHandles: ['14A0', '14A1', '14A2', ...holeHandles] },
  dimensions: [
    { name: 'D', value: 200, handles: ['14A0'] }, { name: 'D1', value: 160, handles: ['14A2'] },
    { name: 'D2', value: 132, handles: ['14A1'] }, { name: 'holeDiameter', value: 18, handles: holeHandles },
  ],
  sectionView: { id: 'section', view: 'section', layer: 'A', handles, bounds: [330, 45, 356, 245],
    regions: [{ id: region.regionId, handles, bounds: [330, 45, 356, 245], area: 5064, kind: 'material', needsConfirmation: true,
      points: [[330, 211], [332, 211], [332, 245], [356, 245], [356, 45], [332, 45], [332, 79], [330, 79], [330, 211]] }] },
}

function open() {
  vi.stubGlobal('dshDesktop', { cadDrawing })
  cadDrawing.mockResolvedValue(image)
  const save = vi.fn(async () => true)
  function panel({ sessionId, jobId, page }: typeof source) {
    const evidence = connectionGeometry.parse({ ...geometry, pdfSectionEvidence: { ...section, page } })
    return <PrecisionConnectionGeometry sessionId={sessionId} jobId={jobId} evidence={evidence} zh revision={3}
      sectionBindingDecisions={[{ ...line, status: 'accepted' }]} sectionRegionDecisions={[{ ...region, status: 'accepted' }]}
      canCreateRestore={false} disabled={false} save={save} />
  }
  const { rerender } = render(panel(source))
  click('阀门连接端几何证据')
  click('逐条核对剖视线')
  return { save, reopen: (next: typeof source) => { rerender(panel(next)) } }
}

async function checkMarker(label: string, percentages: number[]) {
  click('查看原图位置 · ' + label)
  const marker = await screen.findByRole('img', { name: /当前来源位置框/u })
  expect(marker.getAttribute('aria-label')).toContain(label)
  const { left, top, width, height } = marker.style
  const values = [left, top, width, height]
  expect(values.every(value => value.endsWith('%'))).toBe(true)
  percentages.forEach((value, index) => { expect(Number.parseFloat(values[index]!)).toBeCloseTo(value, 3) })
}

it('已确认的 14AD 线与所属区域可互切，单独定位且不重复保存', async () => {
  const { save } = open()
  await checkMarker('剖视线 14AD', [47, 39.99, 2.699, 2.4])
  expect(screen.getByText('250%')).toBeTruthy()
  click('适合宽度')
  expect(screen.getByText('100%')).toBeTruthy()
  click('逐个核对区域')
  await checkMarker('剖面区域 section-region-14AD', [47.8, 33.671, 4.648, 42.668])
  expect(screen.getByText('100%')).toBeTruthy()
  expect(screen.getByText('人工核对 2/2')).toBeTruthy()
  expect(save).not.toHaveBeenCalled()
})

it.each([{ sessionId: 'other' }, { jobId: 'e'.repeat(64) }, { page: 3 }])('切换 %o 后须重新定位，迟到的旧图不能覆盖新图', async (change) => {
  const { reopen, save } = open()
  const stale = Promise.withResolvers<unknown>()
  cadDrawing.mockReturnValueOnce(stale.promise)
  click('查看原图位置 · 剖视线 14AD')
  const next = { ...source, ...change }
  reopen(next)
  expect(cadDrawing).toHaveBeenCalledTimes(1)
  click('逐条核对剖视线')
  click('查看原图位置 · 剖视线 14AD')
  await screen.findByRole('img', { name: '当前来源位置框 · 剖视线 14AD' })
  await act(async () => { stale.resolve({ ...image, data: 'BBBB' }) })
  const preview = screen.getByRole('img', { name: `原图预览 · 第 ${next.page} 页` })
  expect(preview.getAttribute('src')).toBe('data:image/png;base64,AAAA')
  expect(cadDrawing.mock.calls).toEqual([source, next].map(({ sessionId, jobId, page }) =>
    [{ action: 'precision-image', sessionId, jobId, pageId: String(page) }]))
  expect(save).not.toHaveBeenCalled()
})
