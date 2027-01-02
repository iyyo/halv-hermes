// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import { en as commonEn } from '@deepseek-ai/dsh-client-locale/src/locales/en.ts'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { en } from '../src/client/locales.ts'
import { CadHomeLinks } from '../src/client/skeleton/CadHomeLinks.tsx'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('keeps all four shortcut cards wired to the draft and disables them when editing is unavailable', () => {
  vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: true }))
  const catalog: SessionListState = { ids: [], byId: {}, phase: 'ready', projectionsBySession: {} }
  const props = {
    t: makeTranslate(en, commonEn),
    useSessions: <T,>(select: (state: SessionListState) => T) => select(catalog),
    openSession: vi.fn(),
  }
  const compose = vi.fn()
  const labels = ['Draw a valve', 'Restore a drawing', 'Read a drawing', '3D modeling']
  const view = render(<CadHomeLinks {...props} compose={compose} />)

  for (const label of labels) fireEvent.click(screen.getByRole('button', { name: label, exact: true }))
  expect(compose.mock.calls).toEqual(labels.map(label => [label]))

  view.rerender(<CadHomeLinks {...props} compose={undefined} />)
  for (const label of labels) {
    const card = screen.getByRole<HTMLButtonElement>('button', { name: label, exact: true })
    expect(card.disabled).toBe(true)
    fireEvent.click(card)
  }
  expect(compose).toHaveBeenCalledTimes(labels.length)
})
