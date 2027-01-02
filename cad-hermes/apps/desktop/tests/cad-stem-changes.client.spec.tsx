// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { LocalCadProgress } from '../src/client/cad-local-progress.tsx'
import { StemChanges } from '../src/client/cad-stem-changes.tsx'
import type { StemRecipe } from '../src/cad-stem-model.ts'
import { openDrawingAttachments } from './cad-flange-workspace.fixture.ts'

it('keeps drawing changes collapsed by default in the drawing workbench', () => {
  const unchanged = { diameter: 24, length: 40 }
  const parent: StemRecipe = { units: 'mm', segments: [{ diameter: 30, length: 50 }, unchanged] }
  const current: StemRecipe = { units: 'mm', segments: [{ diameter: 30, length: 55 }, unchanged] }
  const view = render(<StemChanges compact current={{ recipe: current, drawingId: 'stem', parentId: 'v1' }}
    versions={[{ jobId: 'v1', summary: '阀杆', hasPdf: true, stem: { recipe: parent, drawingId: 'stem' } }]} />)
  try {
    const disclosure = screen.getByRole('button', { name: '本次改动' })
    expect(disclosure.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByText(/段长 50 → 55/u)).toBeNull()
    fireEvent.click(disclosure)
    expect(disclosure.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByText(/段长 50 → 55/u)).toBeDefined()
  } finally {
    view.unmount()
  }
})

it('discards the last delta when generating a third version and compares a branch with its direct parent', async () => {
  const chat = document.createElement('div')
  chat.dataset.cadChat = 'stem'
  const host = document.body.appendChild(document.createElement('div'))
  host.append(chat)
  const drawings: object[] = []
  let emit: (event: unknown) => void
  vi.stubGlobal('matchMedia', (media: string) => ({ media, matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
  vi.stubGlobal('dshDesktop', {
    cadDrawing: async () => ({ drawings, uploads: [] }),
    cadDrawingSubscribe: (listener: typeof emit) => { emit = listener },
  })
  const view = render(<LocalCadProgress sessionId="stem" conversation={host} />)
  const publish = async (jobId: string, length: number, parentId?: string) => {
    const recipe: StemRecipe = { units: 'mm', segments: [{ diameter: 30, length }, { diameter: 24, length: 40 }] }
    const stem = { recipe, drawingId: 'v1', parentId }
    const info = { sessionId: 'stem', jobId }
    act(() => { emit({ ...info, type: 'local-progress', text: '回读中' }) })
    drawings.push({ jobId, stem, summary: '阀杆', hasPdf: true })
    await act(async () => { emit({ ...info, type: 'local-completed', stem, hasPdf: true }) })
  }
  try {
    await publish('v1', 50)
    await publish('v2', 55, 'v1')
    await openDrawingAttachments()
    expect(screen.getByText(/段长 50 → 55/u)).toBeDefined()
    await publish('v3', 65, 'v2')
    expect(screen.queryByText(/段长 50 → 55/u)).toBeNull()
    expect(screen.getByText(/段长 55 → 65/u)).toBeDefined()
    await publish('v4', 70, 'v1')
    const toggle = screen.getByRole('button', { name: '本次改动' })
    expect(screen.getByText(/段长 50 → 70/u)).toBeDefined()
    fireEvent.keyDown(toggle, { key: 'Enter' })
    expect(screen.queryByText(/段长/u)).toBeNull()
    expect(screen.getAllByRole('button', { name: '下载 PDF' })).toHaveLength(1)
  } finally {
    view.unmount()
    host.remove()
    vi.unstubAllGlobals()
  }
})
