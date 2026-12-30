/** Animate UI controls shared by the flange group revision tests. */
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect } from 'vitest'
import { button } from './cad-flange-workspace.fixture.ts'

const needsAnimate = !('animate' in Element.prototype)

beforeEach(() => {
  if (needsAnimate) Object.defineProperty(Element.prototype, 'animate', { configurable: true, value() {
    const animation = {
      onfinish: null as (() => void) | null, playState: 'finished', finished: Promise.resolve(),
      cancel() { animation.onfinish = null },
      finish() { animation.onfinish?.() },
    }
    queueMicrotask(() => { animation.finish() })
    return animation
  } })
})
afterEach(() => {
  if (needsAnimate) Reflect.deleteProperty(Element.prototype, 'animate')
})

/** @param name Numeric field label. @param value Pending input. */
export function fill(name: string, value: string) {
  fireEvent.change(screen.getByRole('spinbutton', { name }), { target: { value } })
}

/** @param name Select label. @param value Visible option. */
export async function choose(name: string, value: string) {
  const trigger = screen.getByRole('combobox', { name })
  act(() => { trigger.focus() })
  fireEvent.click(trigger)
  const option = await screen.findByRole('option', { name: value })
  fireEvent.pointerEnter(option, { pointerType: 'mouse' })
  fireEvent.pointerDown(option, { pointerType: 'mouse', button: 0 })
  fireEvent.click(option, { detail: 1 })
  await waitFor(() => {
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(trigger.textContent).toContain(value)
    expect(screen.queryByRole('listbox')).toBeNull()
  })
}

/** @param reason Expected validation message fragment. */
export function blocked(reason: string) {
  expect(button('生成新版')).toHaveProperty('disabled', true)
  expect(screen.getByRole('alert').textContent).toContain(reason)
}
