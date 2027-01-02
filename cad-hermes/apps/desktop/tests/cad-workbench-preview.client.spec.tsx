// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react'
import { expect, it, onTestFinished, vi } from 'vitest'
import { CadWorkbench, useCadWorkbench } from '../src/client/cad-workbench.tsx'

function DrawingActions() {
  const activate = useCadWorkbench()?.activate
  return <><button onClick={activate}>绘图任务</button><button>预览 PDF</button></>
}

it('returns to single-pane after the last preview closes and keeps its drawing controls mounted', () => {
  vi.stubGlobal('matchMedia', (media: string) => ({
    media, matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn(),
  }))
  onTestFinished(() => { vi.unstubAllGlobals() })
  const host = document.createElement('div')
  host.dataset.conversationSession = 'drawing'
  const view = render(<CadWorkbench host={host}><DrawingActions /></CadWorkbench>)
  const notify = (sessionId: string, open: boolean) => {
    act(() => { window.dispatchEvent(new CustomEvent('halv-cad-preview-visibility', { detail: { sessionId, open } })) })
  }

  fireEvent.click(screen.getByText('绘图任务'))
  const preview = screen.getByRole('button', { name: '预览 PDF' })
  expect(view.container.querySelector('[data-halv-paper]')).toBeTruthy()
  notify('other-drawing', false)
  expect(view.container.querySelector('[data-halv-paper]')).toBeTruthy()
  notify('drawing', false)
  expect(view.container.querySelector('[data-halv-paper]')).toBeNull()
  expect(view.container.querySelector('[data-halv-workbench-inline]')).toBeTruthy()
  expect(screen.getByRole('button', { name: '预览 PDF' })).toBe(preview)
  fireEvent.click(screen.getByText('绘图任务'))
  expect(view.container.querySelector('[data-halv-workbench]')).toBeNull()
  notify('drawing', true)
  expect(view.container.querySelector('[data-halv-paper]')).toBeTruthy()
  expect(screen.getByRole('button', { name: '预览 PDF' })).toBe(preview)
})
