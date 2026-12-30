// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'
import { expect, it, vi } from 'vitest'
import { BalloonOperation } from '../src/client/cad-balloon-operation.tsx'
import { button, click, workspaceApi } from './cad-flange-workspace.fixture.ts'
import './cad-flange-group-controls.fixture.ts'

workspaceApi()

function open(loaded?: string, initial = loaded ?? '', disabled = false) {
  const submit = vi.fn()
  const cancel = vi.fn()
  const change = vi.fn()
  function Editor() {
    const [value, setValue] = useState(initial)
    return <BalloonOperation value={value} loaded={loaded} disabled={disabled}
      onChange={(next) => { change(next); setValue(next) }}
      onSubmit={() => { submit(value.trim()) }}
      onCancel={() => { cancel(); setValue(loaded ?? '') }} />
  }
  render(<Editor />)
  const name = screen.getByLabelText<HTMLInputElement>('工序')
  const setup = screen.getByLabelText('装夹次序')
  async function choose(label: string) {
    fireEvent.click(setup)
    const menu = await screen.findByRole('listbox')
    const count = menu.querySelectorAll('[role="option"]').length
    const option = within(menu).getByText(label).closest('[role="option"]')
    if (!option) throw new Error('找不到装夹选项 ' + label)
    fireEvent.pointerEnter(option, { pointerType: 'mouse' })
    fireEvent.pointerDown(option, { pointerType: 'mouse', button: 0 })
    fireEvent.click(option, { detail: 1 })
    await waitFor(() => { expect(setup.getAttribute('aria-expanded')).toBe('false') })
    expect(setup.textContent).toContain(label)
    return count
  }
  function submitForm() {
    if (!name.form) throw new Error('工序输入框应位于表单内')
    expect(fireEvent.submit(name.form)).toBe(false)
  }
  const type = (value: string) => fireEvent.change(name, { target: { value } })
  return { name, setup, type, submitForm, submit, change, cancel, choose }
}

it('仅输入工序即可提交，保留旧名称中的空格、括号和手写装夹说明', () => {
  const { name, setup, type, submitForm, submit } = open()
  expect(name.maxLength).toBe(64)
  expect(setup.textContent).toContain('不分装夹')
  expect(button('载入工序')).toHaveProperty('type', 'submit')
  expect(button('载入工序')).toHaveProperty('disabled', true)
  type('   ')
  submitForm()
  expect(submit).not.toHaveBeenCalled()
  const legacy = '20 铣削（第 2 次装夹） A 面'
  type('  ' + legacy + '  ')
  submitForm()
  expect(submit).toHaveBeenCalledExactlyOnceWith(legacy)
})

it('旧档中的点号和装夹说明属于原名，重新读取时沿用同一工序', () => {
  const legacy = '20 铣削 · 第 1 次装夹'
  const { name, setup, change, submit } = open(legacy)
  expect(name.value).toBe(legacy)
  expect(setup.textContent).toContain('不分装夹')
  click('重新读取')
  expect(change).not.toHaveBeenCalled()
  expect(submit).toHaveBeenCalledExactlyOnceWith(legacy)
})

it('粘贴完整工序时替换末尾的次序，取消时恢复已载入的名称和次序', () => {
  const { name, setup, type, change, submit, cancel } = open('20 铣削（第1次装夹）')
  expect(name.value).toBe('20 铣削')
  expect(setup.textContent).toContain('第1次装夹')
  expect(button('重新读取')).toHaveProperty('disabled', false)
  type('20 铣削（第2次装夹）')
  expect(change).toHaveBeenLastCalledWith('20 铣削（第2次装夹）')
  expect(setup.textContent).toContain('第2次装夹')
  type('10 车削')
  expect(change).toHaveBeenLastCalledWith('10 车削（第2次装夹）')
  click('取消切换工序')
  expect(cancel).toHaveBeenCalledOnce()
  expect(submit).not.toHaveBeenCalled()
  expect(name.value).toBe('20 铣削')
  expect(setup.textContent).toContain('第1次装夹')
  click('重新读取')
  expect(submit).toHaveBeenCalledExactlyOnceWith('20 铣削（第1次装夹）')
})

// jsdom 展开完整的 100 个 Animate UI 选项时，挂载与选中都需要计算每项的样式。
it('允许先选装夹，单独的后缀不能载入', { timeout: 15_000 }, async () => {
  const { name, type, submitForm, submit, choose } = open()
  expect(await choose('第99次装夹')).toBe(100)
  expect(name.maxLength).toBe(56)
  type('  ')
  expect(button('载入工序')).toHaveProperty('disabled', true)
  submitForm()
  expect(submit).not.toHaveBeenCalled()
  type('精车')
  submitForm()
  expect(submit).toHaveBeenCalledExactlyOnceWith('精车（第99次装夹）')
})

it('清除装夹可恢复原工序', { timeout: 15_000 }, async () => {
  const { name, change, choose } = open('精车（第99次装夹）')
  await choose('不分装夹')
  expect(change).toHaveBeenLastCalledWith('精车')
  expect(name.maxLength).toBe(64)
})

it('按完整工序名限制长度，保留 64 字符旧名并阻止超长提交', async () => {
  const full = '车'.repeat(64)
  const { name, setup, type, submitForm, submit, choose } = open(full)
  expect(name.value).toBe(full)
  expect(setup).toHaveProperty('disabled', true)
  submitForm()
  expect(submit).toHaveBeenCalledExactlyOnceWith(full)
  type('车'.repeat(57))
  expect(await choose('第9次装夹')).toBe(10)
  expect(name.maxLength).toBe(57)
  submitForm()
  expect(submit).toHaveBeenLastCalledWith('车'.repeat(57) + '（第9次装夹）')
  type('车'.repeat(58))
  expect(setup.textContent).toContain('第9次装夹')
  expect(button('载入工序')).toHaveProperty('disabled', true)
  submitForm()
  expect(submit).toHaveBeenCalledTimes(2)
})

it('禁用期间阻止提交和取消', () => {
  const { name, setup, submitForm, submit, cancel } = open('粗车', '精车（第2次装夹）', true)
  expect(name.disabled).toBe(true)
  expect(setup).toHaveProperty('disabled', true)
  expect(button('载入工序')).toHaveProperty('disabled', true)
  expect(button('取消切换工序')).toHaveProperty('disabled', true)
  click('取消切换工序')
  submitForm()
  expect(cancel).not.toHaveBeenCalled()
  expect(submit).not.toHaveBeenCalled()
})
