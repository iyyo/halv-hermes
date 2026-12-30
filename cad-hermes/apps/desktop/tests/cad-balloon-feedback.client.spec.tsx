// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BalloonCandidate, BalloonPlan } from '../src/cad-balloon-contract.ts'
import { BalloonFeedback } from '../src/client/cad-balloon-feedback.tsx'
import { button, click, jobId, ticketId, workspaceApi } from './cad-flange-workspace.fixture.ts'

const cadDrawing = workspaceApi()
const api = { cadDrawing }
const sessionId = '气泡纠错'
const itemId = jobId + '/segment-1-length'
const identity = { key: JSON.stringify([itemId, null]), signature: 'v1-demo', number: 7 }
const positions = [{ id: itemId + '/1', instanceId: 'segment-1', label: '轴段 1' }]
const candidate: BalloonCandidate = {
  ...identity, positions, change: 'same', anchor: [0, 0],
  item: {
    id: itemId, featureId: 'segment-1', name: '轴段 1 长度', statement: '长 50', nominal: 50,
    unit: 'mm', reference: false, designation: null, lowerLimit: null, upperLimit: null,
    source: { path: 'segments.0.length', original: '长 50', status: '已确认' },
    toleranceSource: null, review: '待复核', views: ['主视图'], dimensionId: 'segment-1-length',
    readback: null, positions,
  },
}
const plan: BalloonPlan = {
  jobId, revision: 3, mode: 'group', operation: '精车',
  rows: [{ ...identity, center: [10, 10], locked: false, retired: false }],
}
const props = { sessionId, jobId, api, plan, candidate, disabled: false }
const balloon = { ...identity, operation: '精车', revision: 3, mode: 'group', problem: '重复', itemId }

// jsdom 缺少 Animate UI 下拉选项高亮使用的 Web Animations API。
const needsAnimate = !('animate' in Element.prototype)
beforeEach(() => {
  if (needsAnimate) Object.defineProperty(Element.prototype, 'animate', { configurable: true, value: () => ({
    cancel: vi.fn(), finish: vi.fn(), finished: Promise.resolve(), playState: 'finished', onfinish: null,
  }) })
})
afterEach(() => {
  if (needsAnimate) Reflect.deleteProperty(Element.prototype, 'animate')
})

function describeProblem(text: string) {
  fireEvent.change(screen.getByLabelText('问题说明'), { target: { value: text } })
}

it('仅已保存且与当前气泡一致的活动项可以提交', () => {
  const view = render(<BalloonFeedback {...props} disabled />)
  expect(button('反馈')).toHaveProperty('disabled', true)
  for (const patch of [{ revision: 0, rows: [] }, { jobId: ticketId },
    ...[{ retired: true }, { key: '另一项' }, { number: 1 }, { signature: '旧签名' }]
      .map(change => ({ rows: plan.rows.map(row => ({ ...row, ...change })) })),
  ]) {
    view.rerender(<BalloonFeedback {...props} plan={{ ...plan, ...patch }} />)
    expect(button('反馈')).toHaveProperty('disabled', true)
  }
  expect(cadDrawing).not.toHaveBeenCalled()
})

it('断网重试复用请求号，收到工单后可在图版历史查看原工序、修订和特性', async () => {
  const row = { id: ticketId, drawingId: jobId, description: '与 08 重复', state: 'ACTIVE',
    category: '气泡', balloon, revision: 2, createdAt: '2026-12-27T12:00:00' }
  cadDrawing.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ ticket: ticketId })
    .mockResolvedValueOnce({ rows: [row], total: 1 }).mockResolvedValueOnce({ ticket: row, events: [] })
  render(<BalloonFeedback {...props} />)
  click('反馈')
  await screen.findByText('精车 · 按组 · 修订 3')
  expect(button('提交反馈')).toHaveProperty('disabled', true)
  describeProblem(' 与 08 重复 ')
  click('提交反馈')
  await screen.findByRole('alert')
  const request = cadDrawing.mock.calls[0]?.[0]
  const requestIdMatcher: unknown = expect.any(String)
  expect(request).toEqual({ action: 'drawing-feedback', category: '气泡', sessionId, jobId,
    description: '与 08 重复', requestId: requestIdMatcher, balloon })
  click('重试')
  await screen.findByText('已提交 · 工单号 ' + ticketId)
  expect(cadDrawing.mock.calls[1]?.[0]).toEqual(request)
  click('反馈记录')
  fireEvent.click(await screen.findByRole('button', { name: /精车.*按组.*修订 3.*气泡 07 重复/u }))
  await screen.findByText('与 08 重复')
  expect(screen.getByText('精车 · 按组 · 修订 3 · 气泡 07 重复 · 特性 ID ' + itemId)).toBeDefined()
  expect(cadDrawing.mock.calls.slice(2)).toEqual([
    [{ action: 'feedback-list', jobId, sessionId, page: 1 }],
    [{ action: 'feedback-detail', jobId, sessionId, id: ticketId }],
  ])
})

it('修改问题类别后重新分配请求号，阻止连点和迟到的跨工序回执', async () => {
  const pending = Promise.withResolvers<unknown>()
  cadDrawing.mockResolvedValueOnce({ ticket: '无效回执' }).mockReturnValueOnce(pending.promise)
  const view = render(<BalloonFeedback {...props} />)
  click('反馈')
  await screen.findByLabelText('问题说明')
  describeProblem('气泡位置需复核')
  click('提交反馈')
  await screen.findByRole('alert')
  fireEvent.click(screen.getByLabelText('问题类别'))
  const option = await screen.findByRole('option', { name: '气泡错误' })
  fireEvent.pointerDown(option, { pointerType: 'mouse', button: 0 })
  fireEvent.click(option, { detail: 1 })
  const submit = await screen.findByRole('button', { name: '提交反馈' })
  fireEvent.click(submit)
  fireEvent.click(submit)
  expect(cadDrawing).toHaveBeenCalledTimes(2)
  expect(cadDrawing.mock.calls[1]?.[0]).toMatchObject({ balloon: { ...balloon, problem: '错误' } })
  const ids = cadDrawing.mock.calls.map(([value]) => (value as { requestId: string }).requestId)
  expect(ids[0]).not.toBe(ids[1])
  view.rerender(<BalloonFeedback {...props} plan={{ ...plan, operation: '磨削' }} />)
  click('反馈')
  await act(async () => { pending.resolve({ ticket: ticketId }) })
  expect(screen.getByLabelText('问题说明')).toHaveProperty('value', '')
  expect(screen.queryByText(/已提交/u)).toBeNull()
})
