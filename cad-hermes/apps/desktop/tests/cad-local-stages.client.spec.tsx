// @vitest-environment jsdom
import { act, render, screen, within } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { LocalCadProgress, type LocalCadApi } from '../src/client/cad-local-progress.tsx'
import { trackLocalJobs } from '../src/client/cad-local-jobs.ts'
import { button, click, jobId, ticketId, workspaceApi } from './cad-flange-workspace.fixture.ts'

const cadDrawing = workspaceApi()
const sessionId = 'local-stages'
const progress = { sessionId, jobId, type: 'local-progress' }
const build = '正在构建图元并校验尺寸'
const readback = '正在转换并回读校验 DWG'
const exportPdf = '正在从回读图纸导出 PDF'
const title = '查看过程'

type Listener = Parameters<NonNullable<LocalCadApi['cadDrawingSubscribe']>>[0]

function mount(shared = false) {
  const listeners = new Set<Listener>()
  cadDrawing.mockResolvedValue(undefined)
  const api = {
    cadDrawing,
    cadDrawingSubscribe(listener: Listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  } satisfies LocalCadApi
  vi.stubGlobal('dshDesktop', api)
  const jobs = shared ? trackLocalJobs(api) : undefined
  const panel = (id: string) => <LocalCadProgress sessionId={id} {...(jobs && { jobs })} />
  const view = render(panel(sessionId))
  function publish(event: Parameters<Listener>[0]) {
    act(() => { for (const listener of listeners) listener(event) })
  }
  return { publish, rerender: view.rerender, switchTo: (id: string) => { view.rerender(panel(id)) }, jobs, listeners }
}

it('返回会话立即恢复后台阶段，后台完成后从图纸记录恢复，忽略迟到事件', async () => {
  const { publish, switchTo, jobs, listeners } = mount(true)
  publish({ ...progress, text: build })
  switchTo('other')
  publish({ ...progress, text: readback })
  expect(screen.queryByRole('status')).toBeNull()
  switchTo(sessionId)
  expect(screen.getByRole('status').textContent).toContain(readback)
  click(title)
  await expectStages([build, readback])
  switchTo('other')
  publish({ ...progress, type: 'local-completed', text: '完成' })
  publish({ ...progress, text: exportPdf })
  cadDrawing.mockResolvedValueOnce({ jobId, summary: '后台完成的图纸', hasPdf: true })
  switchTo(sessionId)
  await screen.findByText('后台完成的图纸')
  expect(screen.queryByText(title)).toBeNull()
  expect(listeners.size).toBe(1)
  jobs?.close()
  expect(listeners.size).toBe(0)
})

it('后台回读失败可回到原会话重绘，另一会话的等待独立保留', async () => {
  const { publish, switchTo, jobs } = mount(true)
  switchTo('other')
  publish({ ...progress, text: build })
  publish({ ...progress, sessionId: 'other', jobId: ticketId, text: exportPdf })
  publish({ ...progress, type: 'local-failed', text: '孔心偏移', canRedraw: true })
  expect(screen.queryByRole('alert')).toBeNull()
  switchTo(sessionId)
  expect(screen.getByRole('alert').textContent).toContain('孔心偏移')
  await act(async () => { click('重新绘制') })
  expect(cadDrawing).toHaveBeenLastCalledWith({ action: 'local-redraw', sessionId, jobId })
  publish({ ...progress, text: '' })
  expect(screen.queryByRole('alert')).toBeNull()
  switchTo('other')
  expect(screen.getByRole('status').textContent).toContain(exportPdf)
  switchTo(sessionId)
  expect(screen.getByRole('status').textContent).toContain('已提交，等待处理')
  jobs?.close()
})

async function expectStages(expected: string[]) {
  const list = await screen.findByRole('list')
  const rows = within(list).getAllByRole('listitem')
  expect(rows.map(row => row.textContent)).toEqual(expected.map((stage, i) =>
    i === expected.length - 1 ? stage : stage.replace(/^正在/u, ''),
  ))
  expect(rows.at(-1)?.getAttribute('aria-current')).toBe('step')
  expect(list.querySelectorAll('[data-state="done"]')).toHaveLength(expected.length - 1)
}

it('首个本地进度到达后播报当前动作，展开过程只列已收到的阶段并去重', async () => {
  const { publish } = mount()
  publish({ ...progress, type: 'progress', text: build })
  publish({ ...progress, sessionId: 'other', text: readback })
  expect(screen.queryByRole('status')).toBeNull()
  expect(screen.queryByText(title)).toBeNull()

  publish({ ...progress, text: build })
  expect(screen.getByRole('status').textContent).toContain(build)
  expect(button(title).getAttribute('aria-expanded')).toBe('false')
  expect(screen.queryByRole('list')).toBeNull()
  click(title)
  await expectStages([build])

  publish({ ...progress, text: readback })
  publish({ ...progress, text: readback })
  expect(screen.getByRole('status').textContent).toContain(readback)
  await expectStages([build, readback])
  expect(screen.queryByText(exportPdf)).toBeNull()
  click(title)
  expect(button(title).getAttribute('aria-expanded')).toBe('false')
  expect(screen.getByRole('status').textContent).toContain(readback)
})

it('首条进度为空时显示等待提示，收到具体动作后仅列真实阶段', async () => {
  const { publish } = mount()
  publish({ ...progress, text: '' })
  expect(screen.getByRole('status').textContent).toContain('已提交，等待处理')
  publish({ ...progress, text: readback })
  expect(screen.getByRole('status').textContent).toContain(readback)
  click(title)
  await expectStages([readback])
})

it('同一会话切换任务时收起旧过程，旧任务迟到的进度和终态均不覆盖新任务', async () => {
  const { publish } = mount()
  publish({ ...progress, text: build })
  click(title)
  await expectStages([build])
  publish({ ...progress, jobId: ticketId, text: readback })
  expect(button(title).getAttribute('aria-expanded')).toBe('false')
  publish({ ...progress, text: exportPdf })
  expect(screen.getByRole('status').textContent).toContain(readback)
  publish({ ...progress, type: 'local-failed', text: '旧任务失败' })
  publish({ ...progress, type: 'local-completed', text: '旧图已生成' })
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.getByRole('status').textContent).toContain(readback)
  click(title)
  await expectStages([readback])
})

it.each([
  { type: 'local-completed', text: '法兰图已生成', role: 'status' },
  { type: 'local-failed', text: '孔位不符', role: 'alert' },
])('$type 移除过程，迟到的同任务进度不能恢复等待状态', async ({ type, text, role }) => {
  const { publish } = mount()
  publish({ ...progress, text: build })
  click(title)
  await expectStages([build])
  publish({ ...progress, type, text })
  expect(screen.queryByText(title)).toBeNull()
  expect(screen.queryByText(build)).toBeNull()
  if (type === 'local-completed') click('图纸与附件')
  expect(screen.getByRole(role).textContent).toContain(text)
  publish({ ...progress, text: readback })
  expect(screen.queryByText(title)).toBeNull()
  expect(screen.queryByText(readback)).toBeNull()
  expect(screen.getByRole(role).textContent).toContain(text)
  publish({ ...progress, jobId: ticketId, text: exportPdf })
  click(title)
  await expectStages([exportPdf])
})

it('切换会话清空过程，原会话的迟到事件不进入当前会话', async () => {
  const { publish, rerender } = mount()
  publish({ ...progress, text: build })
  rerender(<LocalCadProgress sessionId="other" />)
  expect(screen.queryByRole('status')).toBeNull()
  expect(screen.queryByText(title)).toBeNull()
  publish({ ...progress, sessionId: 'other', jobId: ticketId, text: readback })
  publish({ ...progress, text: exportPdf })
  expect(screen.getByRole('status').textContent).toContain(readback)
  click(title)
  await expectStages([readback])
})

it('旧任务失败后可以明确重新提交，迟到的进度不替代新任务', async () => {
  const { publish } = mount()
  publish({ ...progress, text: build })
  publish({ ...progress, type: 'local-failed', text: '出图失败' })
  publish({ ...progress, jobId: ticketId, text: readback })
  publish({ ...progress, text: '' })
  expect(screen.getByRole('status').textContent).toContain(readback)
  publish({ ...progress, jobId: ticketId, type: 'local-completed', text: '已生成' })
  publish({ ...progress, text: '' })
  expect(screen.getByRole('status').textContent).toContain('已提交，等待处理')
  publish({ ...progress, text: build })
  click(title)
  await expectStages([build])
})
