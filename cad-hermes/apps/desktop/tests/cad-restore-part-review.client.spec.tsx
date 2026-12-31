// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { PartReview, type PartReviewPart } from '../src/client/cad-restore-part-review.tsx'

const part: PartReviewPart = {
  id: 'valve-body', name: '阀体', category: '基体', view: '主剖视', sectionStatus: '允许剖切',
  materialOrCavityStatus: '材料区 / 流道空腔', sourceCount: 4, confidence: 0.93, status: 'pending',
}

beforeEach(() => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    media: query, matches: query.includes('prefers-reduced-motion'), onchange: null,
    addListener: vi.fn(), removeListener: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }))
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('shows a loading-like disabled state and prevents part changes', () => {
  const onChange = vi.fn()
  render(<PartReview parts={[part]} zh disabled onChange={onChange} />)

  expect(screen.getByText('正在处理部件识别，操作暂不可用。')).toBeDefined()
  expect(screen.getByText('待确认')).toBeDefined()
  expect(screen.getByRole('button', { name: '接受 阀体' })).toHaveProperty('disabled', true)
  expect(document.querySelector('[data-state="ongoing"]')).toBeDefined()
  fireEvent.click(screen.getByRole('button', { name: '接受 阀体' }))
  expect(onChange).not.toHaveBeenCalled()
})

it('renders the empty state without producing an action', () => {
  render(<PartReview parts={[]} zh disabled={false} onChange={vi.fn()} />)

  expect(screen.getByText('暂无可审阅部件。')).toBeDefined()
  expect(screen.queryByRole('button', { name: /接受|标记待确认/u })).toBeNull()
})

it('returns an accepted status for a pending part', () => {
  const onChange = vi.fn()
  render(<PartReview parts={[part]} zh disabled={false} onChange={onChange} />)

  expect(screen.getByText('阀体')).toBeDefined()
  expect(screen.getByText(/类别 基体/u)).toBeDefined()
  expect(screen.getByText(/视图 主剖视/u)).toBeDefined()
  expect(screen.getByText(/剖切 允许剖切/u)).toBeDefined()
  expect(screen.getByText(/材料区 \/ 流道空腔/u)).toBeDefined()
  expect(screen.getByText(/来源 4/u)).toBeDefined()
  expect(screen.getByText(/置信度 93%/u)).toBeDefined()
  fireEvent.click(screen.getByRole('button', { name: '接受 阀体' }))
  expect(onChange).toHaveBeenCalledWith({ id: 'valve-body', status: 'accepted' })
})

it('returns a pending status for an accepted part', () => {
  const onChange = vi.fn()
  render(<PartReview parts={[{ ...part, status: 'accepted' }]} zh={false} disabled={false} onChange={onChange} />)

  expect(screen.getByText('Accepted')).toBeDefined()
  fireEvent.click(screen.getByRole('button', { name: 'Mark pending 阀体' }))
  expect(onChange).toHaveBeenCalledWith({ id: 'valve-body', status: 'pending' })
})
