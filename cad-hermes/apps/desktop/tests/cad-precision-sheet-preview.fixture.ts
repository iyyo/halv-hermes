import { screen } from '@testing-library/react'
import { beforeEach, expect, vi } from 'vitest'
import type { PrecisionReview } from '../src/cad-precision-contract.ts'
import { workspaceApi } from './cad-flange-workspace.fixture.ts'

export const cadDrawing = workspaceApi()
export const sessionId = 'inspection-preview'
export const jobId = 'a'.repeat(64)
export const first = { id: '98/96', number: 7, x: 100, y: 80, r: 12, cx: 160, cy: 180, radius: 40, top: 40, bottom: 840 }
export const second = { id: 'FF/98/96', number: 3, x: 800, y: 2600, r: 16, cx: 400, cy: 2200, radius: 20, top: 2000, bottom: 2800 }
export const preview = {
  svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 3000"><text>定位孔</text></svg>',
  width: 1000, height: 3000, targets: [second, first],
}
export const review: PrecisionReview = {
  jobId, name: '法兰.dwg', revision: 4, units: 'mm', rows: [], decisions: [],
  inspectionNumbers: { [first.id]: first.number, [second.id]: second.number },
  inspectionItems: [first, second].map(({ id }) => ({ id, name: '定位孔', lower: -0.1, upper: 0, basis: '图纸' })),
}
export const props = { sessionId, review, zh: true, disabled: false, selected: first.id, onSelect: vi.fn<(id: string) => void>() }
export const createObjectURL = vi.fn(() => 'blob:inspection')
export const revokeObjectURL = vi.fn<(url: string) => void>()
export const firstLabel = '气泡 7 · 98/96'
export const secondLabel = '气泡 3 · FF/98/96'

// jsdom hides all <area> elements in its default stylesheet. Electron exercises the rendered image map.
export function hotspot(label: string) {
  const area = screen.getByAltText(label)
  expect(area.tagName).toBe('AREA')
  expect(area.getAttribute('role')).toBe('button')
  expect(area.getAttribute('aria-label')).toBe(label)
  return area
}

beforeEach(() => {
  props.onSelect.mockClear()
  createObjectURL.mockClear()
  revokeObjectURL.mockClear()
  vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL, revokeObjectURL }))
  vi.stubGlobal('dshDesktop', { cadDrawing })
})
