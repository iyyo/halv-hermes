// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import { expect, it } from 'vitest'
import { StemEdit } from '../src/client/cad-stem-edit.tsx'
import { choose, fill } from './cad-flange-group-controls.fixture.ts'
import { button, click, workspaceApi } from './cad-flange-workspace.fixture.ts'

const cadDrawing = workspaceApi()
const mode = '槽长输入方式'
const total = '槽总长 (mm)'
const distance = '圆心距 (mm)'
const width = '槽宽 (mm)'
const slot = { face: 'front', width: 8.001, totalLength: 36.003, depth: 4, offset: 20, original: '原槽' } as const
const segment = { length: 90, diameter: 40 }
const second = { length: 80, diameter: 30, slot: { ...slot, width: 6, totalLength: 24 } }

function open(jobId: string, existing = true) {
  const segments = [existing ? { ...segment, slot } : segment, second]
  render(<StemEdit api={{ cadDrawing }} jobId={jobId} sessionId="stem" busy={false} recipe={{ units: 'mm', segments }} />)
  click('轴段与公差')
}

function value(name: string, expected: string) {
  expect(screen.getByRole('spinbutton', { name })).toHaveProperty('value', expected)
}

it('按整微米往返换算，改宽度固定当前输入，重试只提交总长', async () => {
  open('slot-retry')
  value(total, '36.003')
  expect(screen.getByText('槽总长 36.003 mm · 圆心距 28.002 mm · 端半径 4.0005 mm')).toBeTruthy()
  expect(screen.getByText(/按槽总长出图/u)).toBeTruthy()
  await choose(mode, '圆心距')
  value(distance, '28.002')
  expect(button('生成新版')).toHaveProperty('disabled', true)
  fill(width, '8.002')
  value(distance, '28.002')
  await choose(mode, '槽总长')
  value(total, '36.004')
  fill(width, '8.003')
  value(total, '36.004')
  await choose(mode, '圆心距')
  value(distance, '28.001')
  fill(distance, '29.002')
  cadDrawing.mockRejectedValueOnce(new Error('offline'))
  click('生成新版')
  await screen.findByText(/已保留输入/u)
  expect(cadDrawing).toHaveBeenCalledExactlyOnceWith({
    action: 'stem-revise', jobId: 'slot-retry', sessionId: 'stem', index: 0, ...segment,
    requestId: expect.any(String) as unknown, slot: { ...slot, width: 8.003, totalLength: 37.005 },
  })
  click('关闭轴段编辑')
  click('轴段与公差')
  value(distance, '29.002')
  value(width, '8.003')
  click('生成新版')
  await screen.findByRole('button', { name: '轴段与公差' })
  expect(cadDrawing.mock.calls[1]).toEqual(cadDrawing.mock.calls[0])
})

it('切段恢复各自的槽长方式和输入，取消后重开使用原槽总长', async () => {
  open('slot-switch')
  await choose(mode, '圆心距')
  fill(distance, '18.123')
  await choose('选择轴段', '轴段 2 · 原 Ø30')
  value(total, '24')
  await choose('选择轴段', '轴段 1 · 原 Ø40')
  value(distance, '18.123')
  click('取消')
  click('轴段与公差')
  value(total, '36.003')
  expect(button('生成新版')).toHaveProperty('disabled', true)
  expect(cadDrawing).not.toHaveBeenCalled()
})

it('新增键槽可先选圆心距，拒绝空值、非正数、亚微米及越界总长', async () => {
  open('slot-new', false)
  await choose('轴段特征', '正面轴向长圆键槽')
  await choose(mode, '圆心距')
  fill(width, '8')
  fill('槽深 (mm)', '4')
  fill('槽左边距 (mm)', '20')
  for (const [input, reason] of [['', '请填写圆心距'], ['0', '正数'], ['-1', '正数'], ['28.0001', '整微米'], ['62', '槽左边距']] as const) {
    fill(distance, input)
    expect(screen.getByRole('alert').textContent).toContain(reason)
    expect(button('生成新版')).toHaveProperty('disabled', true)
  }
  fill(distance, '61.999')
  fill(width, '8.0001')
  expect(screen.getByRole('alert').textContent).toContain('整微米')
  expect(button('生成新版')).toHaveProperty('disabled', true)
  fill(width, '8')
  expect(screen.getByText('槽总长 69.999 mm · 圆心距 61.999 mm · 端半径 4 mm')).toBeTruthy()
  expect(button('生成新版')).toHaveProperty('disabled', false)
  click('取消')
})
