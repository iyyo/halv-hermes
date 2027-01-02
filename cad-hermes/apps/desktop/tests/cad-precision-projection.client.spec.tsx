// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { detailId, projectionId, viewMatches, type PrecisionReview } from '../src/cad-precision-contract.ts'
import { CadPrecisionReview } from '../src/client/cad-precision-review.tsx'
import { choose, fill } from './cad-flange-group-controls.fixture.ts'
import { button, click, workspaceApi } from './cad-flange-workspace.fixture.ts'

const cadDrawing = workspaceApi()
const sessionId = 'projection-session'
const jobId = 'a'.repeat(64)
type Match = NonNullable<PrecisionReview['viewMatches']>[number]
const front: Match['projections'][number] = {
  insertPath: ['16A'], viewName: '主视图', axis: 'x', edgeHandles: ['97', '97'], edgeSegments: [1, 3],
}
const left: Match['projections'][number] = {
  insertPath: ['20', '16B'], viewName: '左视图', axis: 'y', edgeHandles: ['C8', 'D0'], edgeSegments: [null, 2],
}
const match: Match = {
  circleHandle: '8B', insertPath: ['7E'], viewName: '端视图', diameter: 8, projections: [front, left],
  pdfLocation: { page: 2, dimensionId: '7E/11', originRatio: [0.2, 0.5] },
}
const source: PrecisionReview = {
  jobId, name: '法兰.dwg', revision: 1, units: 'mm', rows: [], decisions: [], viewMatches: [match],
}
const frontLabel = '核对投影 7E/8B → 16A'
const leftLabel = '核对投影 7E/8B → 20/16B'
const same = { id: projectionId(match, front), status: 'same' } as const
const different = { id: projectionId(match, left), status: 'different' } as const

async function open(review: PrecisionReview) {
  vi.stubGlobal('dshDesktop', { cadDrawing })
  cadDrawing.mockResolvedValueOnce([review])
  const view = render(<CadPrecisionReview sessionId={sessionId} />)
  await screen.findByRole('button', { name: '跨视图候选' })
  click('跨视图候选')
  return view
}

function select(name: string) {
  return screen.getByRole('combobox', { name })
}

it('边线段号变化后旧投影 ID 不计入核对进度，其他有效决定仍回显', async () => {
  const stale = { ...different, id: projectionId(match, { ...left, edgeSegments: [null, 1] }) }
  await open({ ...source, viewDecisions: [same, stale] })
  expect(screen.getByText('已核对 1/2')).toBeTruthy()
  expect(select(frontLabel).textContent).toBe('同一特性')
  expect(select(leftLabel).textContent).toBe('待核对')
})

it.each([undefined, 1, 3])('独立剖面展示剖切依据并单独保存，原始段号 %s', async (cutSegment) => {
  const section: Match['projections'][number] = {
    insertPath: ['2A'], viewName: 'CutView', axis: 'x', edgeHandles: ['41', '42'],
    section: { label: 'A-A', cutHandle: '31', markerHandles: ['32', '33'], titleHandle: '43', scale: 2,
      ...(cutSegment === undefined ? {} : { cutSegment }) },
  }
  const candidate = { ...match, projections: [front, left, section] }
  const review = { ...source, viewMatches: [candidate], viewDecisions: [same, different] }
  await open(review)
  const title = cutSegment === undefined ? '剖面 A-A' : '阶梯剖面 A-A'
  if (cutSegment === undefined) expect(screen.queryByText(/^第 \d+ 段$/u)).toBeNull()
  else expect(screen.getByText(`第 ${cutSegment} 段`)).toBeTruthy()
  for (const text of [title, 'CutView · 2×', '剖切线句柄 31', '标记句柄 32 / 33', '标题句柄 43']) {
    expect(screen.getByText(text)).toBeTruthy()
  }
  const label = '核对投影 7E/8B → 2A'
  expect(select(label).textContent).toBe('待核对')
  const decision = { id: projectionId(candidate, section), status: 'same' }
  cadDrawing.mockResolvedValueOnce({ ...review, revision: 2, viewDecisions: [same, different, decision] })
  await choose(label, '同一特性')
  expect(await screen.findByText('已核对 3/3')).toBeTruthy()
  expect(cadDrawing).toHaveBeenLastCalledWith({ action: 'precision-view-save', sessionId, jobId, revision: 1, ...decision })
  expect(select(leftLabel).textContent).toBe('不同特性')
})

it('斜放图逐轴核对模型角度，保留旧正交记录的标识', async () => {
  const blockTransform = { rotation: 217.5, scale: 0.5 }
  const tilted = { ...match, blockTransform }
  const projections = [{ ...front, axisAngle: 37.5 }, { ...left, axisAngle: 127.5 }]
  expect(viewMatches.safeParse([tilted]).success).toBe(false)
  expect(viewMatches.safeParse([{ ...match, projections }]).success).toBe(false)
  expect(viewMatches.safeParse([{ ...tilted, projections: [{ ...front, axisAngle: 127.5 }] }]).success).toBe(false)
  const candidates = viewMatches.parse([{ ...tilted, projections }])
  expect(projectionId(match, front)).toBe('[["7E"],"8B",8,["16A"],"x",["97","97"],[1,3]]')
  expect(projectionId(tilted, projections[0]!)).not.toBe(projectionId(match, front))
  await open({ ...source, viewMatches: candidates })
  expect(screen.getByText('投影轴 37.5° · 局部X')).toBeTruthy()
  expect(screen.getByText('投影轴 127.5° · 局部Y')).toBeTruthy()
})

it('独立详图与投影分别保存、回显和计数，同块放大图仅展示', async () => {
  const detail = {
    insertPath: ['A0'], viewName: '密封槽详图', circleHandle: '9F', scale: 4, label: 'A',
    leaderHandle: '99', sourceTextHandle: '9A', detailTextHandle: '9E',
  }
  const candidate: Match = {
    insertPath: ['98'], circleHandle: '96', diameter: 8, viewName: '端视图', projections: [front],
    detail, enlargements: [{ insertPath: ['B0'], scale: 2 }],
  }
  const projection = { id: projectionId(candidate, front), status: 'same' } as const
  const decision = { id: detailId(candidate, detail), status: 'different' } as const
  const review = { ...source, viewMatches: [candidate], viewDecisions: [projection] }
  const label = '核对详图 98/96 → A0/9F'
  const view = await open(review)
  for (const text of ['独立详图 · 密封槽详图', '标识 A · 4×', '图块路径 A0', '圆句柄 9F', '来源引线 99', '同块放大图 · 2×']) {
    expect(screen.getByText(text)).toBeTruthy()
  }
  expect(screen.getByText('已核对 1/2')).toBeTruthy()
  expect(select(label).textContent).toBe('待核对')
  const saved = { ...review, revision: 2, viewDecisions: [projection, decision] }
  cadDrawing.mockResolvedValueOnce(saved)
  await choose(label, '不同特性')
  expect(cadDrawing).toHaveBeenLastCalledWith({ action: 'precision-view-save', sessionId, jobId, revision: 1, ...decision })
  expect(await screen.findByText('已核对 2/2')).toBeTruthy()
  view.unmount()

  await open(saved)
  expect(select(label).textContent).toBe('不同特性')
  const pending = Promise.withResolvers<unknown>()
  cadDrawing.mockReturnValueOnce(pending.promise)
  await choose(label, '待核对')
  expect(select(label)).toHaveProperty('disabled', true)
  await act(async () => { pending.reject(new Error('save failed')) })
  expect((await screen.findByRole('alert')).textContent).toContain('详图核对保存失败')
  expect(select(label).textContent).toBe('不同特性')
  cadDrawing.mockResolvedValueOnce({ ...review, revision: 3 })
  await choose(label, '待核对')
  expect(cadDrawing).toHaveBeenLastCalledWith({
    action: 'precision-view-save', sessionId, jobId, revision: 2, id: decision.id, status: 'pending',
  })
  expect(await screen.findByText('已核对 1/2')).toBeTruthy()
  expect(select('核对投影 98/96 → 16A').textContent).toBe('同一特性')
})

it('逐条显示线段号和 LINE 句柄，保存、重开及撤销只影响指定投影', async () => {
  const view = await open(source)
  expect(screen.getByText('边线句柄 97#1 / 97#3')).toBeTruthy()
  expect(screen.getByText('边线句柄 C8 / D0#2')).toBeTruthy()
  expect(select(frontLabel).textContent).toBe('待核对')
  cadDrawing.mockResolvedValueOnce({ ...source, revision: 2, viewDecisions: [same] })
  await choose(frontLabel, '同一特性')
  expect(cadDrawing).toHaveBeenLastCalledWith({ action: 'precision-view-save', sessionId, jobId, revision: 1, ...same })
  expect(select(leftLabel).textContent).toBe('待核对')
  const saved = { ...source, revision: 3, viewDecisions: [same, different] }
  cadDrawing.mockResolvedValueOnce(saved)
  await choose(leftLabel, '不同特性')
  expect(cadDrawing).toHaveBeenLastCalledWith({ action: 'precision-view-save', sessionId, jobId, revision: 2, ...different })
  view.unmount()

  await open(saved)
  expect(select(frontLabel).textContent).toBe('同一特性')
  expect(select(leftLabel).textContent).toBe('不同特性')
  cadDrawing.mockResolvedValueOnce({ ...saved, revision: 4, viewDecisions: [different] })
  await choose(frontLabel, '待核对')
  expect(cadDrawing).toHaveBeenLastCalledWith({
    action: 'precision-view-save', sessionId, jobId, revision: 3, id: same.id, status: 'pending',
  })
  expect(select(leftLabel).textContent).toBe('不同特性')
})

it.each(['ipc', 'receipt'])('保存失败或回执缺少目标投影时恢复原选择，支持重试 %s', async (failure) => {
  await open({ ...source, viewDecisions: [same] })
  const request = Promise.withResolvers<unknown>()
  cadDrawing.mockReturnValueOnce(request.promise)
  await choose(frontLabel, '不同特性')
  expect(select(frontLabel)).toHaveProperty('disabled', true)
  expect(select(leftLabel)).toHaveProperty('disabled', true)
  expect(button('刷新')).toHaveProperty('disabled', true)
  await act(async () => {
    if (failure === 'ipc') request.reject(new Error('private path'))
    else request.resolve({ ...source, revision: 2, viewDecisions: [different] })
    await Promise.resolve()
  })
  expect(await screen.findByRole('alert')).toHaveProperty('textContent', '投影核对保存失败，已恢复原选择。请刷新核对后重试。')
  expect(select(frontLabel).textContent).toBe('同一特性')
  expect(select(leftLabel).textContent).toBe('待核对')
  cadDrawing.mockResolvedValueOnce({ ...source, revision: 2, viewDecisions: [{ id: same.id, status: 'different' }] })
  await choose(frontLabel, '不同特性')
  expect(screen.queryByRole('alert')).toBeNull()
})

it('保留未保存的尺寸和已展开的 PDF，尺寸保存使用投影回执的新版本并禁用并发写入', async () => {
  const review: PrecisionReview = { ...source, rows: [
    { id: '11', handle: '11', view: '端视图', unit: 'mm', status: '冲突', options: [] },
  ] }
  await open(review)
  cadDrawing.mockResolvedValueOnce({ mediaType: 'image/png', data: 'AAAA', width: 800, height: 600 })
  fireEvent.click(screen.getByRole('button', { name: /定位 PDF 第 2 页/u }))
  const marker = await screen.findByRole('img', { name: /当前来源位置框.*7E\/11/u })
  await choose('确认依据 11', '手动更正')
  fill('更正值 (mm)', '8.5')
  const projected = { ...review, revision: 2, viewDecisions: [same] }
  cadDrawing.mockResolvedValueOnce(projected)
  await choose(frontLabel, '同一特性')
  expect(screen.getByLabelText('更正值 (mm)')).toHaveProperty('value', '8.5')
  expect(marker.isConnected).toBe(true)
  const decisions = [{ id: '11', source: 'manual', value: 8.5, reason: '按图复核' }]
  fireEvent.change(screen.getByLabelText('更正原因'), { target: { value: '按图复核' } })
  const request = Promise.withResolvers<unknown>()
  cadDrawing.mockReturnValueOnce(request.promise)
  click('保存确认')
  expect(cadDrawing).toHaveBeenLastCalledWith({ action: 'precision-save', sessionId, jobId, revision: 2, decisions })
  expect(select(frontLabel)).toHaveProperty('disabled', true)
  request.resolve({ ...projected, revision: 3, decisions })
  await waitFor(() => { expect(select(frontLabel)).toHaveProperty('disabled', false) })
  expect(select(frontLabel).textContent).toBe('同一特性')
  expect(cadDrawing).toHaveBeenCalledTimes(4)
})
