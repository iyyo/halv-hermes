// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { expect, it } from 'vitest'
import type { FeedbackAttachment } from '../src/cad-feedback-contract.ts'
import { flangeInstanceId } from '../src/cad-flange.ts'
import { FlangeHistory } from '../src/client/cad-flange-history.tsx'
import { FlangeWorkspace } from '../src/client/cad-flange-workspace.tsx'
import type { LocalCadResult } from '../src/client/cad-local-progress.tsx'
import { button, click, first, jobId, recipe, ticketId, workspaceApi } from './cad-flange-workspace.fixture.ts'

const second = {
  ...first, jobId: 'c8252fc0-8145-4977-966e-f4f599ccfc0e',
  flange: { drawingId: jobId, parentId: jobId, recipe: { ...recipe, holeCount: 8 } },
}
const sibling = {
  ...first, jobId: '9964f6c8-1836-41a6-b48a-92006a95fa28',
  flange: { drawingId: jobId, parentId: jobId, recipe: { ...recipe, holeCount: 6 } },
}
const ticket = {
  id: ticketId, drawingId: jobId, featureId: flangeInstanceId(1, 4), category: '孔位',
  region: { viewId: 'end-view', page: 1, x: .25, y: .1, width: .5, height: .3 },
  state: 'REVIEW', description: '首版第 2 孔偏移', createdAt: '2026-12-27T08:00:00', revision: 5,
}
const repair = {
  jobId: second.jobId, createdAt: '2026-12-27T10:30:00', regression: '逐孔复测通过',
  changes: [{ name: '均布孔数量', before: '4 个', after: '8 个' }, { name: '孔间角', before: '90°', after: '45°' }],
}
const submission = { revision: 5, action: 'SUBMIT', createdAt: '2026-12-27T11:00:00', note: '补齐法兰孔', repair }
const earlier = { ...submission, revision: 3 }
const returned = { revision: 4, action: 'RETURN', note: '请核对依据', createdAt: submission.createdAt }
const accepted = { revision: 6, action: 'ACCEPT', note: '复核完成', createdAt: submission.createdAt }
const history = workspaceApi()
const api = {
  async cadDrawing(request: unknown) {
    if (request && typeof request === 'object' && 'action' in request && request.action === 'rating-read' && 'jobId' in request) {
      return { drawingId: request.jobId, rating: null }
    }
    return history(request)
  },
}
const props = { api, sessionId: 'demo', initial: first, versions: [first, second, sibling] }

async function open(versions: LocalCadResult[] = props.versions) {
  const view = render(<FlangeWorkspace {...props} versions={versions} />)
  click('查看图纸')
  await screen.findByRole('button', { name: '反馈记录' })
  return view
}

async function showTicket(entry = '反馈记录', events: object[] = [submission], row = ticket, attachment?: FeedbackAttachment) {
  history.mockResolvedValueOnce({ rows: [row], total: 1 }).mockResolvedValueOnce({ ticket: row, events, attachment })
  click(entry)
  fireEvent.click(await screen.findByText(ticket.description))
  await screen.findByText('工单号 ' + ticketId)
}

it('从工单直达指定修复版，联动原孔并将选区留在原图，切回后恢复各类草稿', async () => {
  await open()
  click('通孔 2')
  click('反馈此孔')
  fireEvent.change(await screen.findByLabelText('问题说明'), { target: { value: '未提交的原图反馈' } })
  click('暂存并返回')
  fireEvent.click(await screen.findByRole('button', { name: '修改孔组' }))
  fireEvent.change(screen.getByLabelText('新孔数'), { target: { value: '10' } })
  await showTicket()
  expect(screen.getByText('补齐法兰孔')).toBeDefined()
  expect(screen.getByText('修复版 · 第 2 版 · 8 孔')).toBeDefined()
  expect(screen.getByText('2026-12-27 10:30 · ' + second.jobId)).toBeDefined()
  expect(screen.getByText(/均布孔数量 4 个 → 8 个.*孔间角 90° → 45°/u)).toBeDefined()
  expect(screen.getByText('逐孔复测通过')).toBeDefined()
  fireEvent.change(screen.getByLabelText('验证未通过的原因'), { target: { value: '仍需复核' } })
  click('对比修复版')
  await screen.findByRole('button', { name: '退出对比' })
  expect(button('原版通孔 2').getAttribute('aria-pressed')).toBe('true')
  expect(button('通孔 3').getAttribute('aria-pressed')).toBe('true')
  expect(screen.getByText('间隔 90° → 45°')).toBeDefined()
  expect(screen.queryByText('继续反馈')).toBeNull()
  click('放大')
  const marker = screen.getByLabelText('反馈选区')
  expect(marker.style.left).toBe('25%')
  expect(marker.closest('.halv-flange-view')).toBe(button('原版通孔 2').closest('.halv-flange-view'))
  click('通孔 5')
  expect(button('原版通孔 3').getAttribute('aria-pressed')).toBe('true')
  await showTicket('原版反馈')
  expect(screen.getByDisplayValue('仍需复核')).toBeDefined()
  click('定位通孔 2及选区')
  await screen.findByDisplayValue('10')
  expect(screen.queryByText('退出对比')).toBeNull()
  click('继续反馈')
  await screen.findByDisplayValue('未提交的原图反馈')
  expect(screen.queryByText('移除选区')).toBeNull()
  for (const [request] of history.mock.calls) expect(request).toMatchObject({ jobId })
})

it('逐次展示修复记录和旧备注，原版反馈可切到另一修复版并定位已移除的原孔', async () => {
  await open()
  const events = [
    { ...submission, revision: 2, note: '仅有备注', repair: null },
    { ...submission, revision: 3, repair: { ...repair, jobId: sibling.jobId, changes: [], regression: '待复查' } },
    { revision: 4, action: 'RETURN', note: '退回原单', createdAt: submission.createdAt },
    submission,
  ]
  await showTicket('反馈记录', events)
  expect(screen.getByText('仅有备注')).toBeDefined()
  expect(screen.getByText('退回原单')).toBeDefined()
  expect(screen.getAllByText('回归结论')).toHaveLength(2)
  expect(screen.getAllByRole('button', { name: '对比修复版' }).map(button => button.getAttribute('value')))
    .toEqual([second.jobId, sibling.jobId])
  const record = screen.getByText('逐孔复测通过').closest('li')
  if (!record) throw new Error('缺少工单处理记录')
  fireEvent.click(within(record).getByRole('button', { name: '对比修复版' }))
  await screen.findByText('通孔 3 / 8')
  await showTicket('原版反馈', events)
  const other = screen.getByText('未检测到检验项变化').closest('li')
  if (!other) throw new Error('缺少空差异记录')
  fireEvent.click(within(other).getByRole('button', { name: '对比修复版' }))
  await waitFor(() => { expect(screen.queryByText('返回记录')).toBeNull() })
  expect(screen.getByRole('combobox', { name: '图纸版本' }).textContent).toBe('第 3 版 · 6 孔')
  expect(button('原版通孔 2').getAttribute('aria-pressed')).toBe('true')
  expect(button('通孔 1').getAttribute('aria-pressed')).toBe('false')
  click('退出对比')
  expect(screen.queryByLabelText('反馈选区')).toBeNull()
  click('对比原版')
  expect(screen.queryByLabelText('反馈选区')).toBeNull()
})

it.each(['REVIEW', 'RESOLVED'])('仅说明重提后处于 %s 时，仍可从原处理记录主动对比已退回的版本', async (state) => {
  await open()
  const note = { ...submission, repair: null, note: '已核对原图，无需改图' }
  const events = [earlier, returned, note, ...(state === 'RESOLVED' ? [accepted] : [])]
  await showTicket('反馈记录', events, { ...ticket, state, revision: state === 'RESOLVED' ? 6 : 5 })
  const record = screen.getByText('补齐法兰孔').closest('li')
  expect(record).toBe(screen.getByText('逐孔复测通过').closest('li'))
  expect(record?.contains(button('对比修复版'))).toBe(true)
  click('对比修复版')
  await screen.findByText('通孔 3 / 8')
})

it.each([
  { reason: '退回处理中', state: 'ACTIVE', revision: 4, events: [earlier, returned] },
  { reason: '待复核缺本次提交', state: 'REVIEW', revision: 5, events: [earlier, returned] },
  { reason: '缺通过事件', state: 'RESOLVED', revision: 6, events: [submission] },
  { reason: '末次处理为退回', state: 'RESOLVED', revision: 6, events: [submission, { ...returned, revision: 6 }] },
  { reason: '通过前是退回', state: 'RESOLVED', revision: 6, events: [earlier, returned, accepted] },
  { reason: '相邻事件修订断档', state: 'RESOLVED', revision: 6, events: [earlier, accepted] },
  { reason: '通过记录已过期', state: 'RESOLVED', revision: 8, events: [submission, accepted] },
])('$reason 时修复版只在原提交下展示', async ({ state, revision, events }) => {
  render(<FlangeHistory api={api} sessionId="demo" jobId={jobId} />)
  await showTicket('反馈记录', events, { ...ticket, state, revision })
  const record = screen.getByText('逐孔复测通过').closest('li')
  expect(record?.contains(screen.getByText('补齐法兰孔'))).toBe(true)
})

it.each([
  { state: 'RESOLVED', revision: 6, events: [submission, accepted], change: 'REOPEN', label: '重新打开工单' },
  {
    state: 'NEED_INFO', revision: 5, change: 'SUPPLY', label: '提交补充',
    events: [earlier, returned, { revision: 5, action: 'REQUEST_INFO', note: '请补件', createdAt: submission.createdAt }],
  },
])('附件预览失效后仍可$label，刷新后修复版归入历史', async ({ state, revision, events, change, label }) => {
  const attachment: FeedbackAttachment = { name: '孔位.png', mime: 'image/png', base64: 'iVBORw0KGgoA' }
  const row = { ...ticket, state, revision, attachmentName: attachment.name }
  render(<FlangeHistory api={api} sessionId="demo" jobId={jobId} />)
  await showTicket('反馈记录', events, row, attachment)
  fireEvent.error(screen.getByAltText(attachment.name))
  expect(screen.getByText('预览失败')).toBeDefined()
  expect(screen.queryByAltText(attachment.name)).toBeNull()
  expect(screen.getByText('逐孔复测通过').closest('ul') !== null).toBe(state === 'RESOLVED')
  const note = '现场复测仍有偏差'
  const updated = { ...row, state: 'ACTIVE', revision: revision + 1 }
  const reply = { revision: updated.revision, action: change, note, createdAt: submission.createdAt }
  history.mockResolvedValueOnce(updated).mockResolvedValueOnce({ ticket: updated, events: [...events, reply], attachment })
  fireEvent.change(screen.getByRole('textbox'), { target: { value: note } })
  click(label)
  await screen.findByText('处理中')
  expect(history).toHaveBeenCalledWith(expect.objectContaining({
    action: 'feedback-reply', id: ticketId, sessionId: 'demo', jobId, revision, change, note,
  }))
  expect(screen.getByText(note)).toBeDefined()
  expect(screen.getByText('逐孔复测通过').closest('li')).toBe(screen.getByText('补齐法兰孔').closest('li'))
})

it('只允许同一图纸的本地直接子版对比，缺失、跨图和错误父版仍可查阅修复结论', async () => {
  const view = await open([first])
  await showTicket()
  expect(screen.getByText(/本机找不到/u)).toBeDefined()
  expect(screen.getByText('逐孔复测通过')).toBeDefined()
  expect(screen.queryByText('对比修复版')).toBeNull()
  const unrelated = { ...second, flange: { ...second.flange, drawingId: sibling.jobId } }
  view.rerender(<FlangeWorkspace {...props} versions={[first, unrelated]} />)
  expect(screen.queryByText('对比修复版')).toBeNull()
  const grandchild = { ...second, flange: { ...second.flange, parentId: sibling.jobId } }
  view.rerender(<FlangeWorkspace {...props} versions={[first, sibling, grandchild]} />)
  expect(screen.getByText(/父版与工单原图不一致/u)).toBeDefined()
  expect(screen.queryByText('对比修复版')).toBeNull()
  view.rerender(<FlangeWorkspace {...props} status="正在出图" />)
  expect(button('对比修复版')).toHaveProperty('disabled', true)
  view.rerender(<FlangeWorkspace {...props} />)
  expect(button('对比修复版')).toHaveProperty('disabled', false)
})
