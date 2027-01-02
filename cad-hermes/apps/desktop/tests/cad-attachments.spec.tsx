// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { LocalCadProgress } from '../src/client/cad-local-progress.tsx'
import { attachmentEntries } from '../src/client/cad-attachments.ts'
import { FlangeEdit } from '../src/client/cad-flange-edit.tsx'
import { StemEdit } from '../src/client/cad-stem-edit.tsx'
import { openDrawingAttachments } from './cad-flange-workspace.fixture.ts'

it('prioritizes live drawing completion over late history and removes stale file actions', async () => {
  vi.stubGlobal('matchMedia', (media: string) => ({ media, matches: true, onchange: null,
    addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: vi.fn() }))
  let notify!: (event: unknown) => void
  let finish!: (value: unknown) => void
  const cadDrawing = vi.fn(() => new Promise((resolve) => { finish = resolve }))
  vi.stubGlobal('dshDesktop', { cadDrawing, cadDrawingSubscribe: (listener: typeof notify) => { notify = listener } })
  const view = render(<LocalCadProgress sessionId="plate" />)
  const event = { type: 'local-completed', sessionId: 'plate', jobId: 'new', text: '已生成', hasPdf: true }
  try {
    await act(async () => {
      notify(event)
      finish({ jobId: 'old', summary: '旧图', hasPdf: false })
    })
    await openDrawingAttachments()
    expect(screen.getByRole('button', { name: '下载 PDF' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '预览 PDF' })).toBeTruthy()
    act(() => { notify({ ...event, type: 'local-progress', jobId: 'next', text: '正在回读' }) })
    expect(screen.getAllByRole('button')).toEqual([screen.getByRole('button', { name: '查看过程' })])
    expect(screen.getByRole('status').textContent).toContain('正在回读')
    act(() => { notify(event) })
    expect(screen.getAllByRole('button')).toEqual([screen.getByRole('button', { name: '查看过程' })])
    act(() => { notify({ ...event, type: 'local-failed', jobId: 'next', text: '孔位不符' }) })
    expect(screen.getByRole('alert').textContent).toContain('孔位不符')
    act(() => { notify({ ...event, type: 'local-failed', jobId: 'next', text: 'CAD 图元构建失败，Traceback\nImportError: module' }) })
    expect(screen.getByRole('alert').textContent).toBe('本次出图失败。制图组件加载失败，请重试。 下方为此前生成的图纸。')
    expect(screen.queryByText('正在回读')).toBeNull()
    expect(screen.getByRole('button', { name: '下载 PDF' })).toBeTruthy()
    act(() => { notify({ ...event, jobId: 'next', hasPdf: false }) })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByRole('button', { name: '下载 PDF' })).toBeNull()
    expect(screen.queryByRole('button', { name: '预览 PDF' })).toBeNull()
    expect(screen.getByRole('button', { name: '下载 DWG 源文件' })).toBeTruthy()
  } finally {
    view.unmount()
    vi.unstubAllGlobals()
  }
})

it('retains only the new set of downloads after repeated stem revisions', async () => {
  vi.stubGlobal('matchMedia', (media: string) => ({ media, matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
  let notify!: (event: unknown) => void
  const cadDrawing = vi.fn(async () => undefined)
  vi.stubGlobal('dshDesktop', { cadDrawing, cadDrawingSubscribe: (listen: typeof notify) => { notify = listen } })
  const sessionId = 's'
  const view = render(<LocalCadProgress sessionId={sessionId} />)
  const stem = { drawingId: 'v1', recipe: { units: 'mm', segments: [{ length: 50, diameter: 30 }, { length: 90, diameter: 40 }] } }
  try {
    for (const jobId of ['v1', 'v2', 'v3']) {
      act(() => { notify({ type: 'local-progress', sessionId, jobId, text: '回读中' }) })
      act(() => { notify({ type: 'local-completed', sessionId, jobId, stem, text: '阀杆', hasPdf: true }) })
      await openDrawingAttachments()
      expect(screen.getAllByRole('button', { name: '下载 PDF' })).toHaveLength(1)
    }
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '下载特性清单' })) })
    expect(cadDrawing).toHaveBeenLastCalledWith({ action: 'local-download', sessionId, jobId: 'v3', format: 'features' })
  } finally {
    view.unmount()
    vi.unstubAllGlobals()
  }
})

it('previews the stem fit, blocks equal neighbours and retries a single segment against its original version', async () => {
  vi.stubGlobal('matchMedia', (media: string) => ({ media, matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
  const cadDrawing = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(undefined)
  const view = render(<StemEdit api={{ cadDrawing }} sessionId="s" jobId="stem-v1" busy={false} recipe={{
    units: 'mm', segments: [{ length: 50, diameter: 30 }, { length: 90, diameter: 40, designation: 'k6' }, { length: 40, diameter: 24 }],
  }} />)
  try {
    fireEvent.click(screen.getByRole('button', { name: '轴段与公差' }))
    expect(screen.getByText(/40.002～40.018 mm/u)).toBeTruthy()
    const diameter = screen.getByRole('spinbutton', { name: '轴径 (mm)' })
    const submit = screen.getByRole('button', { name: '生成新版' })
    fireEvent.change(diameter, { target: { value: '30' } })
    expect(screen.getByRole('alert').textContent).toContain('等径')
    fireEvent.click(submit)
    expect(cadDrawing).not.toHaveBeenCalled()
    fireEvent.change(diameter, { target: { value: '51' } })
    expect(screen.getByText(/公差待核/u)).toBeTruthy()
    fireEvent.change(diameter, { target: { value: '42' } })
    fireEvent.change(screen.getByRole('spinbutton', { name: '段长 (mm)' }), { target: { value: '100' } })
    expect(screen.getByText(/总长 190 mm/u)).toBeTruthy()
    await act(async () => { fireEvent.click(submit); fireEvent.click(submit) })
    expect(screen.getByRole('alert').textContent).toContain('保留输入')
    await act(async () => { fireEvent.click(submit) })
    expect(cadDrawing).toHaveBeenCalledTimes(2)
    expect(cadDrawing.mock.calls[0]).toEqual(cadDrawing.mock.calls[1])
    expect(cadDrawing.mock.calls[1]?.[0]).toMatchObject({ jobId: 'stem-v1', index: 1, diameter: 42, length: 100 })
  } finally {
    view.unmount()
    vi.unstubAllGlobals()
  }
})

it('keeps the selected flange version, blocks interference, and submits the changed count once', async () => {
  vi.stubGlobal('matchMedia', (media: string) => ({ media, matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
  const cadDrawing = vi.fn(async () => undefined)
  const view = render(<FlangeEdit api={{ cadDrawing }} sessionId="plate" jobId="original" recipe={{
    units: 'mm', outerDiameter: 200, boreDiameter: 100, pitchDiameter: 150, holeDiameter: 18,
    holeCount: 4, startAngleDegrees: 0, direction: 'counterclockwise',
  }} />)
  try {
    fireEvent.click(screen.getByRole('button', { name: '修改孔组' }))
    const count = screen.getByRole('spinbutton', { name: '新孔数' })
    const submit = screen.getByRole('button', { name: '生成新版' })
    fireEvent.change(count, { target: { value: '50' } })
    expect(screen.getByRole('alert').textContent).toContain('重叠')
    fireEvent.click(submit)
    expect(cadDrawing).not.toHaveBeenCalled()
    fireEvent.change(count, { target: { value: '8' } })
    const pitch = screen.getByRole('spinbutton', { name: '分度圆直径 (mm)' })
    fireEvent.change(pitch, { target: { value: '118' } })
    expect(screen.getByRole('alert').textContent).toContain('内孔')
    fireEvent.change(pitch, { target: { value: '182' } })
    expect(screen.getByRole('alert').textContent).toContain('外缘')
    fireEvent.click(submit)
    expect(cadDrawing).not.toHaveBeenCalled()
    fireEvent.change(pitch, { target: { value: '150' } })
    expect(screen.getByText('间隔 45°')).toBeTruthy()
    await act(async () => { fireEvent.click(submit); fireEvent.click(submit) })
    expect(cadDrawing).toHaveBeenCalledExactlyOnceWith({
      action: 'flange-revise', jobId: 'original', sessionId: 'plate', holeCount: 8, requestId: expect.any(String) as unknown,
    })
  } finally {
    view.unmount()
    vi.unstubAllGlobals()
  }
})

it('retains additional uploads and does not pair them with results from a later question', () => {
  const uploads = ['a', 'b'].map(id => ({ id, turn: 1, name: '图纸.pdf', path: id + '.pdf' }))
  const drawings = [1, 3].map(turn => ({ turn, jobId: String(turn), summary: '完成', hasPdf: true }))
  const items = attachmentEntries(drawings, uploads)
  expect(items.map(item => [item.turn, item.upload?.id, item.drawing?.jobId])).toEqual([
    [1, 'a', '1'], [1, 'b', undefined], [3, undefined, '3'],
  ])
})

it('switches between turns, retaining original or generated preview mode and targeting the right job', async () => {
  vi.stubGlobal('matchMedia', (media: string) => ({ media, matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
  const host = document.createElement('div')
  document.body.append(host)
  const chat = document.createElement('div')
  chat.dataset.cadChat = 'test'
  chat.dataset.cadLatest = '2'
  chat.dataset.cadTurn = '2'
  host.append(chat)
  host.addEventListener('halv-cad-turn-jump', (event) => { chat.dataset.cadTurn = String((event as CustomEvent).detail) })
  const previews: string[] = []
  const capture = (event: Event) => {
    event.preventDefault()
    previews.push((event as CustomEvent<{ path: string }>).detail.path)
  }
  host.addEventListener('halv-cad-preview-pdf', capture)
  host.addEventListener('halv-cad-preview-upload', capture)
  const cadDrawing = vi.fn(async ({ action, jobId }: { action: string; jobId: string }) => {
    if (action === 'local-history') return {
      uploads: [1, 2].map(turn => ({ turn, name: '同名.pdf', id: String(turn), path: 'original-' + String(turn) + '.pdf' })),
      drawings: [1, 2].map(turn => ({ turn, name: '同名.dwg', summary: '完成', hasPdf: true, jobId: String(turn) })),
    }
    return 'result-' + jobId + '.pdf'
  })
  vi.stubGlobal('dshDesktop', { cadDrawing })
  const view = render(<LocalCadProgress sessionId="test" conversation={host} />, { container: host.appendChild(document.createElement('div')) })
  try {
    const click = async (name: string) => {
      const button = await screen.findByRole('button', { name })
      await act(async () => { fireEvent.click(button) })
    }
    await openDrawingAttachments()
    await click('上一个附件')
    expect(chat.dataset.cadTurn).toBe('1')
    await click('打开所在文件夹')
    expect(cadDrawing).toHaveBeenLastCalledWith({ action: 'local-open', sessionId: 'test', jobId: '1', format: 'folder' })
    await click('查看原件')
    await click('下一个附件')
    await click('预览 PDF')
    expect(previews).toEqual(['result-1.pdf', 'original-1.pdf', 'original-2.pdf', 'result-2.pdf'])
  } finally {
    view.unmount()
    host.remove()
    vi.unstubAllGlobals()
  }
})
