// @vitest-environment jsdom
import { act, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { FlangeWorkspace } from '../src/client/cad-flange-workspace.tsx'
import { LocalCadProgress, type LocalCadApi, type LocalCadResult } from '../src/client/cad-local-progress.tsx'
import { choose, fill } from './cad-flange-group-controls.fixture.ts'
import { button, click, first, jobId, openDrawingAttachments, recipe, ticketId, workspaceApi } from './cad-flange-workspace.fixture.ts'

const cadDrawing = workspaceApi()
const sessionId = 'focus'
const api = { cadDrawing }
const g2 = {
  id: 'g2', holeCount: 3, holeDiameter: 10, pitchDiameter: 220, startAngleDegrees: 120, direction: 'clockwise' as const,
}
const g7 = { ...g2, id: 'g7', pitchDiameter: 110, startAngleDegrees: 30 }
const multi = { ...recipe, outerDiameter: 260, boreDiameter: 60, pitchDiameter: 180, additionalGroups: [g2, g7] }
const original = { ...first, flange: { drawingId: jobId, recipe: multi } }
const focused = { ...original, focusGroupId: 'g2' }
const child = { ...original, jobId: ticketId, flange: { ...original.flange, parentId: jobId }, focusGroupId: 'g7' }

async function open(name: string) {
  await screen.findByRole('button', { name: '查看图纸' })
  click('查看图纸')
  const hole = await screen.findByRole('button', { name })
  expect(hole.getAttribute('aria-pressed')).toBe('true')
}

function selected(name: string) {
  expect(button(name).getAttribute('aria-pressed')).toBe('true')
}

it('完成事件按组号定位反序分度圆的首孔，修改孔组沿用目标角度和方向', async () => {
  type Listener = Parameters<NonNullable<LocalCadApi['cadDrawingSubscribe']>>[0]
  const subscribe = vi.fn<(listener: Listener) => () => void>(() => vi.fn())
  vi.stubGlobal('dshDesktop', { cadDrawing, cadDrawingSubscribe: subscribe })
  cadDrawing.mockResolvedValueOnce(original)
  render(<LocalCadProgress sessionId={sessionId} />)
  act(() => { subscribe.mock.calls.at(-1)?.[0]({ ...focused, sessionId, type: 'local-completed' }) })
  await openDrawingAttachments()
  await open('G2 通孔 1')
  expect(screen.getByText('G2 通孔 1 / 3')).toBeTruthy()
  click('修改孔组')
  expect(screen.getByRole('combobox', { name: '编辑孔组' }).textContent).toBe('G2')
  expect(screen.getByLabelText('首孔角度 (°)')).toHaveProperty('value', '120')
  expect(screen.getByRole('combobox', { name: '均布方向' }).textContent).toBe('顺时针')
})

it('多组端视从当前孔组聚焦共用厚度，提交时保留所有孔组', async () => {
  render(<FlangeWorkspace api={api} sessionId={sessionId} initial={focused} versions={[focused]} />)
  await open('G2 通孔 1')
  click('补厚度出全剖')
  const thickness = '法兰厚度 (mm)'
  expect(document.activeElement).toBe(screen.getByRole('spinbutton', { name: thickness }))
  expect(screen.getByRole('combobox', { name: '编辑孔组' }).textContent).toBe('G2')
  fill(thickness, '24')
  await choose('编辑孔组', '主孔组')
  expect(screen.getByLabelText(thickness)).toHaveProperty('value', '24')
  cadDrawing.mockResolvedValueOnce({ jobId: ticketId })
  click('生成新版')
  await screen.findByRole('button', { name: '修改孔组' })
  const request = cadDrawing.mock.calls.at(-1)?.[0]
  expect(request).toMatchObject({
    action: 'flange-revise', sessionId, jobId, holeCount: recipe.holeCount, thickness: 24,
    additionalGroups: multi.additionalGroups,
  })
  expect(request).toHaveProperty('requestId', expect.any(String))
})

it('local-result 恢复稀疏组号，手选主孔后修改入口优先使用手选', async () => {
  vi.stubGlobal('dshDesktop', api)
  cadDrawing.mockResolvedValueOnce(child)
  render(<LocalCadProgress sessionId={sessionId} />)
  await openDrawingAttachments()
  await open('G7 通孔 1')
  expect(cadDrawing).toHaveBeenCalledWith({ action: 'local-result', sessionId })
  click('通孔 2')
  selected('通孔 2')
  click('修改孔组')
  expect(screen.getByRole('combobox', { name: '编辑孔组' }).textContent).toBe('主孔组')
})

it('历史加载和版本选择分别定位，切回手选版本恢复该版选孔', async () => {
  const host = document.createElement('div')
  host.appendChild(document.createElement('div')).dataset.cadChat = sessionId
  vi.stubGlobal('dshDesktop', api)
  cadDrawing.mockResolvedValueOnce({ drawings: [focused, child], uploads: [] })
  render(<LocalCadProgress sessionId={sessionId} conversation={host} />)
  await openDrawingAttachments()
  await open('G7 通孔 1')
  expect(cadDrawing).toHaveBeenCalledWith({ action: 'local-history', sessionId })
  click('G2 通孔 3')
  await choose('图纸版本', '第 1 版 · 10 孔')
  selected('G2 通孔 1')
  await choose('图纸版本', '第 2 版 · 10 孔')
  selected('G2 通孔 3')
  click('对比原版')
  selected('G2 通孔 3')
})

it.each(['G2 通孔 1', 'G7 通孔 2'])('补全剖后对比沿用原版定位的孔组，手选孔优先 %s', async (name) => {
  const section = { ...original, jobId: ticketId,
    flange: { ...original.flange, parentId: jobId, recipe: { ...multi, thickness: 22.5 } } }
  const show = (initial: LocalCadResult) => <FlangeWorkspace api={api} sessionId={sessionId}
    initial={initial} versions={[focused, section]} />
  const view = render(show(focused))
  await open('G2 通孔 1')
  if (name === 'G7 通孔 2') click(name)
  view.rerender(show(section))
  selected(name)
  selected('原版' + name)
  expect(screen.getAllByText('贯穿深度').length).toBeGreaterThan(0)
  click('退出对比')
  selected(name)
})

it('同版刷新保留手选，新交付自动对比定位新组，跨图纸不串用相同孔号', async () => {
  const versions = [focused, child]
  const show = (initial: LocalCadResult) => <FlangeWorkspace api={api} sessionId={sessionId}
    initial={initial} versions={versions} />
  const view = render(show(focused))
  await open('G2 通孔 1')
  click('通孔 3')
  view.rerender(show(structuredClone(focused)))
  selected('通孔 3')
  view.rerender(show(child))
  selected('G7 通孔 1')
  selected('原版G7 通孔 1')
  click('G7 通孔 2')
  view.rerender(show({ ...focused, jobId: 'other', flange: { ...focused.flange, drawingId: 'other' } }))
  selected('G2 通孔 1')
})

it.each([original, { ...original, focusGroupId: 'g9' }, { ...original, focusGroupId: 'G2' },
  { ...original, focusGroupId: 'g1' }, { ...original, focusGroupId: 'g2-hole-0-of-1' }, { ...first, focusGroupId: 'g2' },
])('旧结果或无法匹配的组号回退主组首孔 %#', async (initial) => {
  render(<FlangeWorkspace api={api} sessionId={sessionId} initial={initial} versions={[initial]} />)
  await open('通孔 1')
})
