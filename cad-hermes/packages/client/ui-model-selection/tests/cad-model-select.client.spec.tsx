// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { makeTranslate, responsiveHooks } from '@deepseek-ai/dsh-client-test-runtime'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { zh as commonZh } from '@deepseek-ai/dsh-client-locale/src/locales/zh.ts'
import type { ModelDirectoryState } from '../src/client/directory.ts'
import { ModelSelect } from '../src/client/ModelSelect.tsx'
import { zh } from '../src/client/locales.ts'

beforeEach(() => {
  vi.stubGlobal('__HALV_CAD_DESKTOP__', true)
  const original = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView')
  Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() })
  onTestFinished(() => {
    if (original) Object.defineProperty(Element.prototype, 'scrollIntoView', original)
    else Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function openPicker(extraModels = 0) {
  const directory = createSnapshotStore<ModelDirectoryState>({
    current: { provider: 'managed', model: 'flash' },
    routable: true, failures: [], status: 'ready', pending: null, error: null,
    groups: [{
      id: 'managed', name: 'HALV CAD',
      models: [
        { id: 'flash', name: 'HALV Flash', reasoning: { defaultEffort: 'high', efforts: [{ id: 'high', name: 'High' }] } },
        { id: 'pro', name: 'HALV Pro' },
        ...Array.from({ length: extraModels }, (_, i) => ({ id: String(i), name: `Model ${i}` })),
      ],
    }],
  })
  const select = vi.fn().mockResolvedValue({ ok: true, value: undefined })
  render(<ModelSelect {...responsiveHooks()} available locked={false} directory={directory}
    load={vi.fn()} select={select} t={makeTranslate(zh, commonZh)}
    resolveText={text => typeof text === 'string' ? text : text.en}
    renderSlot={(name, _owner, options) => name === 'conversation.input.model.options'
      ? <button>智能体团队协作</button>
      : options?.fallback ?? null} />)
  const trigger = screen.getByRole('button', { name: '选择模型，当前 HALV Flash' })
  fireEvent.click(trigger)
  return { trigger, select }
}

it('opens the desktop model choices immediately and submits the model directly', async () => {
  const { trigger, select } = openPicker()
  expect(trigger.textContent).toBe('HALV Flash')
  expect(screen.getByText('选择模型')).toBeTruthy()
  expect(screen.queryByText('智能体团队协作')).toBeNull()
  expect(screen.queryByRole('menuitem')).toBeNull()
  expect(screen.getByRole('menuitemradio', { checked: true })).toBe(document.activeElement)
  fireEvent.click(screen.getByRole('menuitemradio', { name: 'HALV Pro' }))
  expect(select).toHaveBeenCalledWith({ provider: 'managed', model: 'pro' })
  await waitFor(() => expect(trigger.getAttribute('aria-expanded')).toBe('false'))
})

it.each(['Escape', 'Tab'])('closes the desktop list in one step with %s', async key => {
  const { trigger, select } = openPicker(10)
  const search = screen.getByRole('searchbox')
  fireEvent.change(search, { target: { value: 'Pro' } })
  expect(screen.getAllByRole('menuitemradio')).toHaveLength(1)
  fireEvent.keyDown(search, { key, shiftKey: key === 'Tab' })
  expect(screen.queryByRole('menu')).toBeNull()
  expect(select).not.toHaveBeenCalled()
  await waitFor(() => expect(document.activeElement).toBe(trigger))
})
