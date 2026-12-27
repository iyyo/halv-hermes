// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { LocalCadProgress } from '../src/client/cad-local-progress.tsx'
import { attachmentEntries } from '../src/client/cad-attachments.ts'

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
