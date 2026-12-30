// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { CadThickness } from '../src/client/CadThickness.tsx'

afterEach(cleanup)

const draftLabel = '只出端视草稿'
const confirmed = { selected: [], custom: '22.5', skipped: false }

function mount({ value = '', locked = false, canSubmit = true, busy = false } = {}) {
  const onAnswer = vi.fn()
  function ControlledThickness() {
    const [input, setInput] = useState(value)
    return <CadThickness value={input} locked={locked} canSubmit={canSubmit} busy={busy}
      onChange={setInput} onAnswer={onAnswer} />
  }
  render(<ControlledThickness />)
  const input = screen.getByRole('textbox', { name: '法兰厚度（mm）' })
  return { input, onAnswer }
}

function confirmButton() {
  return screen.getByRole('button', { name: '确认生成' })
}

function draftButton() {
  return screen.getByRole('button', { name: draftLabel })
}

it('输入带单位的厚度，确认生成只提交规范化数值', () => {
  const { input, onAnswer } = mount()
  fireEvent.change(input, { target: { value: '22.5 mm' } })
  expect(confirmButton()).toHaveProperty('disabled', false)
  fireEvent.click(confirmButton())
  expect(onAnswer.mock.calls).toEqual([[confirmed]])
})

it.each(['', '   ', '0', '-1', '1000001', '22.5.1', '22 mm 厚度待定'])('厚度为「%s」时点击和回车均不能生成', (value) => {
  const { input, onAnswer } = mount({ value })
  expect(input.getAttribute('aria-invalid')).toBe(String(Boolean(value.trim())))
  expect(confirmButton()).toHaveProperty('disabled', true)
  fireEvent.click(confirmButton())
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(onAnswer).not.toHaveBeenCalled()
})

it.each(['', '22.5 mm'])('选择端视草稿时清空厚度「%s」并提交选项', (value) => {
  const { onAnswer } = mount({ value })
  fireEvent.click(draftButton())
  expect(onAnswer.mock.calls).toEqual([[{ selected: [draftLabel], custom: '', skipped: false }]])
})

it('输入法确认候选词时忽略回车，普通回车只提交一次', () => {
  const { input, onAnswer } = mount({ value: '22.5 mm' })
  fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
  fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 })
  expect(onAnswer).not.toHaveBeenCalled()
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(onAnswer.mock.calls).toEqual([[confirmed]])
})

it.each([
  { state: '提交中', busy: true, locked: false, canSubmit: true },
  { state: '锁定', busy: false, locked: true, canSubmit: true },
  { state: '不可提交', busy: false, locked: false, canSubmit: false },
])('$state 时禁止确认、端视草稿和回车提交', (flags) => {
  const { input, onAnswer } = mount({ ...flags, value: '22.5' })
  expect(input).toHaveProperty('disabled', flags.locked || flags.busy)
  if (flags.busy) expect(screen.getByRole('status').textContent).toContain('正在提交')
  for (const button of [confirmButton(), draftButton()]) {
    expect(button).toHaveProperty('disabled', true)
    fireEvent.click(button)
  }
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(onAnswer).not.toHaveBeenCalled()
})
