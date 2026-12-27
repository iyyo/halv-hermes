// @vitest-environment jsdom

import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { zh as commonZh } from '@deepseek-ai/dsh-client-locale/src/locales/zh.ts'
import { RunningStatus } from '../src/client/chat/RunningStatus.tsx'
import { zh } from '../src/client/locale.ts'

const t = makeTranslate(zh, commonZh)

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(5_000) })
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

function statusHarness(startTime?: number) {
  const view = render(<RunningStatus startTime={startTime} paused={false} t={t} />)
  return {
    ...view,
    content: () => view.container.querySelector('[data-chat-running] > :last-child'),
    set: (nextStartTime?: number, paused = false) => {
      view.rerender(<RunningStatus startTime={nextStartTime} paused={paused} t={t} />)
    },
  }
}

describe('RunningStatus', () => {
  it('waits for an open Turn start before allocating its clock', () => {
    const view = statusHarness()
    expect(view.content()?.textContent).toBe('深度求索中')
    expect(vi.getTimerCount()).toBe(0)
    view.set(1_000)
    expect(view.content()?.textContent).toMatch(/^深度求索中，用时 \d+秒 ···$/)
    expect(view.content()?.querySelectorAll('[data-shimmer="true"]')).toHaveLength(1)
    expect(vi.getTimerCount()).toBe(1)
    view.set()
    expect(view.content()?.textContent).toBe('深度求索中')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('keeps the indicator mounted while a continuous run moves to the next Turn', () => {
    const view = statusHarness(1_000)
    const content = view.content()
    const status = view.getByRole('status')
    const initialText = content?.textContent
    act(() => { vi.advanceTimersByTime(2_000) })
    expect(content?.textContent).toMatch(/^深度求索中，用时 \d+秒 ···$/)
    expect(content?.textContent).not.toBe(initialText)
    view.set(7_000)
    expect(view.content()).toBe(content)
    expect(content?.textContent).toMatch(/^深度求索中，用时 \d+秒 ···$/)
    expect(vi.getTimerCount()).toBe(1)
    const nextTurnText = content?.textContent
    act(() => { vi.advanceTimersByTime(2_000) })
    expect(content?.textContent).toMatch(/^深度求索中，用时 \d+秒 ···$/)
    expect(content?.textContent).not.toBe(nextTurnText)
    expect(view.getByRole('status')).toBe(status)
    expect(status.textContent).toBe('深度求索中')
    view.unmount()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('keeps the duration nonnegative when the start is ahead of the local clock', () => {
    const view = statusHarness(6_000)
    expect(view.content()?.textContent).toMatch(/^深度求索中，用时 \d+秒 ···$/)
    expect(view.content()?.textContent).not.toContain('-')
    act(() => { vi.advanceTimersByTime(3_000) })
    expect(view.content()?.textContent).toMatch(/^深度求索中，用时 \d+秒 ···$/)
    expect(view.content()?.textContent).not.toContain('-')
  })

  it('freezes the duration while paused and resumes from the Turn start', () => {
    const view = statusHarness(1_000)
    expect(view.content()?.textContent).toBe('深度求索中，用时 4秒 ···')
    view.set(1_000, true)
    expect(vi.getTimerCount()).toBe(0)
    act(() => { vi.advanceTimersByTime(5_000) })
    expect(view.content()?.textContent).toBe('深度求索中，用时 4秒 ···')
    view.set(1_000)
    expect(view.content()?.textContent).toBe('深度求索中，用时 9秒 ···')
    expect(vi.getTimerCount()).toBe(1)
  })
})

describe('HALV CAD running status', () => {
  beforeEach(() => { vi.stubGlobal('__HALV_CAD_DESKTOP__', true) })

  it('shows one leading loader and a quiet clock without the whale or shimmer', () => {
    const view = statusHarness()
    const loader = view.content()?.querySelector('[data-state="ongoing"]')
    expect(loader?.getAttribute('aria-hidden')).toBe('true')
    expect(view.content()?.firstElementChild).toBe(loader)
    expect(view.container.textContent).toBe('正在生成')
    expect(view.container.querySelector('svg, [data-shimmer]')).toBeNull()
    vi.advanceTimersToNextFrame()
    expect(vi.getTimerCount()).toBe(0)
    view.set(1_000)
    expect(view.content()?.querySelector('[data-state="ongoing"]')).toBe(loader)
    expect(view.content()?.querySelectorAll('[data-state="ongoing"]')).toHaveLength(1)
    expect(view.getByText('00:04')).toBeTruthy()
    act(() => { vi.advanceTimersByTime(29_000) })
    expect(view.getByText('00:33')).toBeTruthy()
    expect(view.getByRole('status').textContent).toBe('正在生成')
    view.set(Date.now() - 3_605_000)
    expect(view.getByText('01:00:05')).toBeTruthy()
    view.set(Date.now() + 1_000)
    expect(view.getByText('00:00')).toBeTruthy()
  })

  it('pauses while reconnecting and resumes from the real start time', () => {
    const view = statusHarness(1_000)
    view.set(1_000, true)
    expect(view.content()?.querySelector('[data-state="ongoing"]')).toBeNull()
    expect(view.getByRole('status').textContent).toBe('正在重连')
    expect(vi.getTimerCount()).toBe(0)
    act(() => { vi.advanceTimersByTime(5_000) })
    expect(view.getByText('00:04')).toBeTruthy()
    view.set(1_000)
    expect(view.content()?.querySelector('[data-state="ongoing"]')).toBeTruthy()
    expect(view.getByText('00:09')).toBeTruthy()
    vi.advanceTimersToNextFrame()
    expect(vi.getTimerCount()).toBe(1)
  })

  it('removes the loader as soon as a stopped Turn holds its slot', () => {
    const view = statusHarness(1_000)
    view.rerender(<RunningStatus startTime={1_000} paused={false} holding t={t} />)
    expect(view.container.textContent).toBe('')
    expect(view.content()?.querySelector('[data-state="ongoing"]')).toBeNull()
    expect(vi.getTimerCount()).toBe(0)
  })
})
