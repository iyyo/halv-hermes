// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { PrecisionReview } from '../src/cad-precision-contract.ts'
import { CadPrecisionReview } from '../src/client/cad-precision-review.tsx'
import { button, recipe, workspaceApi } from './cad-flange-workspace.fixture.ts'

const cadDrawing = workspaceApi()
const { outerDiameter, boreDiameter, pitchDiameter, holeCount, holeDiameter } = recipe
const holes = Array.from({ length: holeCount }, (_, index) => {
  const angle = 2 * Math.PI * index / holeCount
  return {
    handle: String(index + 4), angleDegrees: 360 * index / holeCount, radius: holeDiameter / 2,
    center: [pitchDiameter / 2 * Math.cos(angle), pitchDiameter / 2 * Math.sin(angle)] as [number, number],
  }
})
const projectionId = 'end-section'
const geometry: NonNullable<PrecisionReview['connectionGeometry']> = {
  version: 1, units: 'mm', sourceLayer: 'A', confidence: 1, tableChecks: [],
  connectionEnd: {
    id: 'end', view: 'end', center: [0, 0], bounds: [-100, -100, 100, 100],
    outer: { handle: '1', diameter: outerDiameter }, bore: { handle: '2', diameter: boreDiameter },
    pitch: { handle: '3', diameter: pitchDiameter, source: 'geometry' },
    holeDiameter, holeCount, holes, entityHandles: ['1', '2', '3', ...holes.map(hole => hole.handle)],
  },
  dimensions: [
    { name: 'D', value: outerDiameter, handles: ['1'] }, { name: 'D1', value: pitchDiameter, handles: ['3'] },
    { name: 'D2', value: boreDiameter, handles: ['2'] }, { name: 'holeDiameter', value: holeDiameter, handles: ['4'] },
  ],
  sectionView: { id: 'section', view: 'section', layer: 'A', handles: ['14ad'], bounds: [0, 0, 10, 10] },
  projectionCandidates: [{
    id: projectionId, evidenceFingerprint: 'a'.repeat(64), sourceView: 'end', targetView: 'section',
    relation: 'orthographic', axis: 'x', evidence: { sourceHandles: ['1'], targetHandles: ['14ad'] },
    needsConfirmation: true, reason: '待核对投影',
  }],
}

it('连接端投影 ID 相同但证据指纹已变化时，投影与连接端汇总均保留待核状态', async () => {
  const review: PrecisionReview = {
    jobId: 'd'.repeat(64), revision: 2, name: '连接端.dwg', units: 'mm', rows: [], decisions: [],
    connectionGeometry: geometry,
    projectionDecisions: [{ id: projectionId, evidenceFingerprint: 'b'.repeat(64), status: 'accepted' }],
  }
  vi.stubGlobal('dshDesktop', { cadDrawing })
  cadDrawing.mockResolvedValueOnce([review])
  render(<CadPrecisionReview sessionId="connection" />)
  fireEvent.click(await screen.findByRole('button', { name: '阀门连接端几何证据' }))
  expect(screen.queryByText('已确认')).toBeNull()
  expect(screen.getByText('待核对')).toBeTruthy()
  expect(button('确认投影')).toHaveProperty('disabled', false)
  const summary = screen.getByText('连接端候选已建立').closest('[role="status"]')
  expect(summary?.querySelector('[data-state="warning"]')).toBeTruthy()
})
