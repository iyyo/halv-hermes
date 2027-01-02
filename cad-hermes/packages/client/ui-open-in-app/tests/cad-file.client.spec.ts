// @vitest-environment jsdom
import { Context } from '@deepseek-ai/cordis'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { sessionFileAddress } from '@deepseek-ai/dsh-util-workspace-path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { registerCadPdfPreview } from '../src/client/cad-file.ts'

it('reports a change only when a session gains its first file preview or loses its last one', async () => {
  vi.stubGlobal('__HALV_CAD_DESKTOP__', true)
  const ctx = new Context()
  const openTabs = createSnapshotStore<readonly { sessionId: string; contentId: string }[]>([])
  ctx.provide('sidebarRight', { openTabs } as never)
  const events = vi.fn((event: Event) => (event as CustomEvent).detail)
  window.addEventListener('halv-cad-preview-visibility', events)
  const fiber = ctx.plugin(registerCadPdfPreview)
  onTestFinished(() => {
    fiber.dispose()
    window.removeEventListener('halv-cad-preview-visibility', events)
    vi.unstubAllGlobals()
  })
  await fiber.await()

  const output = { sessionId: 'A', contentId: sessionFileAddress('A', 'drawing.pdf') }
  const original = { sessionId: 'A', contentId: sessionFileAddress('A', 'original.png') }
  const other = { sessionId: 'B', contentId: sessionFileAddress('B', 'drawing.pdf') }
  const guide = { sessionId: 'A', contentId: 'dsh-resource://page/guide' }
  openTabs.set([guide, output, original, other])
  expect(events.mock.results.map(result => result.value)).toEqual([{ sessionId: 'A', open: true }, { sessionId: 'B', open: true }])
  openTabs.set([guide, original, other])
  expect(events).toHaveBeenCalledTimes(2)
  openTabs.set([guide, other])
  expect(events.mock.lastCall?.[0]).toBeInstanceOf(CustomEvent)
  expect(events.mock.results.at(-1)?.value).toEqual({ sessionId: 'A', open: false })
  openTabs.set([guide, output, other])
  expect(events.mock.results.at(-1)?.value).toEqual({ sessionId: 'A', open: true })
})
