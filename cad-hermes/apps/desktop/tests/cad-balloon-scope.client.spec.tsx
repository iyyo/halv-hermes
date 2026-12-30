// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { Dialog } from '@animate-ui/react/primitives/base-ui/dialog'
import type { InspectionItem } from '../src/cad-inspection-contract.ts'
import { BalloonScope } from '../src/client/cad-balloon-scope.tsx'
import { button, click, workspaceApi } from './cad-flange-workspace.fixture.ts'

workspaceApi()

function diameter(id: string, name: string, nominal: number, count = 1): InspectionItem {
  return {
    id, name, nominal, statement: 'Ø' + String(nominal), unit: 'mm', featureId: id, dimensionId: id,
    reference: false, designation: null, lowerLimit: null, upperLimit: null, toleranceSource: null,
    source: { path: 'flange.recipe.' + id, original: null, status: '已确认' },
    review: '待工程复核', views: ['端视图'], readback: null,
    positions: Array.from({ length: count }, (_, i) => ({
      id: id + '/' + String(i + 1), label: name + ' ' + String(i + 1), instanceId: null,
    })),
  }
}

const items = [diameter('outer', '外径', 200), diameter('bore', '内孔', 100), diameter('hole', '通孔', 18, 4)]
const defaults = { items, itemIds: undefined, disabled: false }

async function open(count: number) {
  const trigger = button(`检验范围 ${count}/3 项`)
  fireEvent.click(trigger)
  const viewport = await screen.findByRole('region', { name: '检验特性' })
  await waitFor(() => { expect(document.activeElement).toBe(viewport) })
  return trigger
}

it('全图按特性显示标注和全部测点，清空后按图纸顺序应用勾选的 ID', async () => {
  const onApply = vi.fn()
  render(<BalloonScope {...defaults} onApply={onApply} />)
  const trigger = await open(3)
  expect(screen.queryByRole('checkbox', { name: '按勾选顺序编号' })).toBeNull()
  expect(screen.getAllByRole('checkbox', { checked: true })).toHaveLength(3)
  expect(screen.getByText('已选 3 项特性 · 6 个测点')).toBeDefined()
  click('清空')
  expect(screen.getByText('已选 0 项特性 · 0 个测点')).toBeDefined()
  expect(button('应用')).toHaveProperty('disabled', true)
  click('应用')
  expect(onApply).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('checkbox', { name: '通孔 · Ø18 · 4 个测点' }))
  fireEvent.click(screen.getByRole('checkbox', { name: '外径 · Ø200 · 1 个测点' }))
  expect(screen.getByText('已选 2 项特性 · 5 个测点')).toBeDefined()
  click('应用')
  expect(onApply).toHaveBeenCalledExactlyOnceWith(['outer', 'hole'])
  await waitFor(() => { expect(document.activeElement).toBe(trigger) })
})

it('取消丢弃临时选择，重开以当前工序为准，全选应用回传 undefined', async () => {
  const onApply = vi.fn()
  const view = render(<BalloonScope {...defaults} itemIds={['hole']} onApply={onApply} />)
  const trigger = await open(1)
  expect(screen.getByText('已选 1 项特性 · 4 个测点')).toBeDefined()
  click('清空')
  click('取消')
  await waitFor(() => { expect(document.activeElement).toBe(trigger) })
  expect(onApply).not.toHaveBeenCalled()
  view.rerender(<BalloonScope {...defaults} itemIds={['outer', 'bore']} onApply={onApply} />)
  await open(2)
  expect(screen.getByRole('checkbox', { name: /通孔/u })).toHaveProperty('checked', false)
  expect(screen.getByText('已选 2 项特性 · 2 个测点')).toBeDefined()
  click('全选')
  expect(screen.getAllByRole('checkbox', { checked: true })).toHaveLength(3)
  click('应用')
  expect(onApply).toHaveBeenCalledExactlyOnceWith(undefined)
})

it('嵌套在气泡工作区时 Esc 只关闭范围选择，焦点回到入口，再次打开恢复原值', async () => {
  const onApply = vi.fn()
  render(<Dialog.Root defaultOpen>
    <Dialog.Portal>
      <Dialog.Popup>
        <Dialog.Title>检验气泡图</Dialog.Title>
        <BalloonScope {...defaults} itemIds={['bore']} onApply={onApply} />
      </Dialog.Popup>
    </Dialog.Portal>
  </Dialog.Root>)
  await screen.findByRole('dialog', { name: '检验气泡图' })
  const trigger = await open(1)
  const bore = screen.getByRole('checkbox', { name: /内孔/u })
  bore.focus()
  fireEvent.click(bore)
  fireEvent.keyDown(bore, { key: 'Escape' })
  await waitFor(() => { expect(document.activeElement).toBe(trigger) })
  expect(screen.getByRole('dialog', { name: '检验气泡图' })).toBeDefined()
  expect(onApply).not.toHaveBeenCalled()
  await open(1)
  expect(screen.getByRole('checkbox', { name: /内孔/u })).toHaveProperty('checked', true)
})

it('无特性或工序锁定时禁用入口，上版选项全部移除时仍可重新选择', async () => {
  const onApply = vi.fn()
  const view = render(<BalloonScope {...defaults} items={[]} onApply={onApply} />)
  expect(button('检验范围 0/0 项')).toHaveProperty('disabled', true)
  view.rerender(<BalloonScope {...defaults} disabled onApply={onApply} />)
  expect(button('检验范围 3/3 项')).toHaveProperty('disabled', true)
  view.rerender(<BalloonScope {...defaults} itemIds={[]} onApply={onApply} />)
  await open(0)
  expect(button('应用')).toHaveProperty('disabled', true)
  fireEvent.click(screen.getByRole('checkbox', { name: /通孔/u }))
  click('应用')
  expect(onApply).toHaveBeenCalledExactlyOnceWith(['hole'])
})

it('范围编辑中工序锁定时禁用勾选、批量操作和应用，允许取消', async () => {
  const onApply = vi.fn()
  const view = render(<BalloonScope {...defaults} onApply={onApply} />)
  await open(3)
  view.rerender(<BalloonScope {...defaults} onApply={onApply} disabled />)
  for (const name of ['全选', '清空', '应用']) expect(button(name)).toHaveProperty('disabled', true)
  for (const field of screen.getAllByRole('checkbox')) expect(field).toHaveProperty('disabled', true)
  click('取消')
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  expect(onApply).not.toHaveBeenCalled()
})

it('自选范围沿用协议的 ID 长度限制，去掉超长项后可应用 512 字符的 ID', async () => {
  const onApply = vi.fn()
  const id = 'a'.repeat(512)
  const dimensions = [diameter(id, '外径', 200), diameter(id + 'b', '内孔', 100), diameter('hole', '通孔', 18)]
  render(<BalloonScope {...defaults} items={dimensions} onApply={onApply} />)
  await open(3)
  fireEvent.click(screen.getByRole('checkbox', { name: /通孔/u }))
  expect(screen.getByRole('alert').textContent).toContain('1～512')
  expect(button('应用')).toHaveProperty('disabled', true)
  fireEvent.click(screen.getByRole('checkbox', { name: /内孔/u }))
  expect(screen.queryByRole('alert')).toBeNull()
  click('应用')
  expect(onApply).toHaveBeenCalledExactlyOnceWith([id])
})

it('首次编号默认关闭，启用后按勾选顺序显示序号，范围仍按图纸顺序回传', async () => {
  const onApply = vi.fn()
  render(<BalloonScope {...defaults} allowOrder onApply={onApply} />)
  await open(3)
  const order = screen.getByRole('checkbox', { name: '按勾选顺序编号' })
  expect(order).toHaveProperty('checked', false)
  fireEvent.click(order)
  click('清空')
  expect(button('应用')).toHaveProperty('disabled', true)
  fireEvent.click(screen.getByRole('checkbox', { name: /通孔/u }))
  fireEvent.click(screen.getByRole('checkbox', { name: /内孔/u }))
  fireEvent.click(screen.getByRole('checkbox', { name: /外径/u }))
  fireEvent.click(screen.getByRole('checkbox', { name: /^2\. 内孔/u }))
  expect(screen.getByRole('checkbox', { name: /^1\. 通孔/u })).toHaveProperty('checked', true)
  expect(screen.getByRole('checkbox', { name: /^2\. 外径/u })).toHaveProperty('checked', true)
  click('应用')
  expect(onApply).toHaveBeenCalledExactlyOnceWith(['outer', 'hole'], ['hole', 'outer'])
})

it('重新打开恢复首次顺序，取消后重勾排到末尾，全选仍回传独立的编号顺序', async () => {
  const onApply = vi.fn()
  const initialOrder = ['hole', 'outer', 'bore']
  render(<BalloonScope {...defaults} allowOrder initialOrder={initialOrder} onApply={onApply} />)
  const trigger = await open(3)
  click('清空')
  click('取消')
  await waitFor(() => { expect(document.activeElement).toBe(trigger) })
  await open(3)
  expect(screen.getByRole('checkbox', { name: '按勾选顺序编号' })).toHaveProperty('checked', true)
  fireEvent.click(screen.getByRole('checkbox', { name: /^1\. 通孔/u }))
  fireEvent.click(screen.getByRole('checkbox', { name: /通孔/u }))
  expect(screen.getByRole('checkbox', { name: /^3\. 通孔/u })).toHaveProperty('checked', true)
  click('应用')
  expect(onApply).toHaveBeenCalledExactlyOnceWith(undefined, ['outer', 'bore', 'hole'])
})

it('关闭按勾选顺序编号后仅回传检验范围', async () => {
  const onApply = vi.fn()
  render(<BalloonScope {...defaults} allowOrder itemIds={['outer', 'hole']} initialOrder={['hole', 'outer']} onApply={onApply} />)
  await open(2)
  fireEvent.click(screen.getByRole('checkbox', { name: '按勾选顺序编号' }))
  expect(screen.getByRole('checkbox', { name: '通孔 · Ø18 · 4 个测点' })).toHaveProperty('checked', true)
  click('应用')
  expect(onApply).toHaveBeenCalledExactlyOnceWith(['outer', 'hole'])
})
