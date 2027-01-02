// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect, it } from 'vitest'
import { SourceBalloonWorkspace } from '../src/client/cad-source-balloon-workspace.tsx'
import { button, click, workspaceApi } from './cad-flange-workspace.fixture.ts'

const file = { name: '孔组.pdf', id: 'sha256:' + 'a'.repeat(64) }
const source = { ...file, page: 1, sessionId: 'points' }
const sheet = {
  image: { width: 1400, height: 2000, data: 'iVBORw0KGgoAAA==' }, method: 'text', sideways: false,
  page: 1, pages: 2, revision: 0, incomplete: false, marks: [{ x: .3, y: .4, checked: false }],
}
const cadDrawing = workspaceApi()

function mount() {
  render(<SourceBalloonWorkspace sessionId={source.sessionId} api={{ cadDrawing }} upload={file} choices={[]} />)
}

it('孔组候选经确认才写入当前气泡，单侧限必须有依据，解除测点时保留原始读数', async () => {
  mount()
  const text = '8-∅18 mm'
  const hole = { ...sheet.marks[0], serial: 8, text, original: text }
  cadDrawing.mockResolvedValueOnce({ ...sheet, marks: [hole] })
  click('生成气泡图')
  await screen.findByText('尺寸清单 · 1')
  click('设置测点')
  const field = (name: string) => screen.getByRole<HTMLInputElement>('textbox', { name })
  const change = (name: string, value: string) => { fireEvent.change(field(name), { target: { value } }) }
  expect(field('测点数').value).toBe('8')
  expect(field('检验特性').value).toBe('孔径')
  expect(field('下限尺寸').value).toBe('')
  expect(screen.getByText(/P1-08-01 至 P1-08-08/u)).toBeTruthy()
  change('量具', '内径量表')
  change('下限尺寸', '18.000')
  expect(button('核对读数并应用').hasAttribute('disabled')).toBe(true)
  expect(screen.getByText('请注明公差依据。')).toBeTruthy()
  change('公差依据', '检验卡 第 3 行')
  change('上限尺寸', '17.99')
  expect(screen.getByText('上限尺寸须大于或等于下限尺寸。')).toBeTruthy()
  change('上限尺寸', '')
  click('取消')
  click('继续编辑')
  expect(field('下限尺寸').value).toBe('18.000')
  click('核对读数并应用')
  await screen.findByRole('button', { name: '测点 · 8' })
  expect(field('气泡 08 · 尺寸读数').readOnly).toBe(true)
  expect(button('移除').hasAttribute('disabled')).toBe(true)
  const inspection = {
    name: '孔径', point: '孔', unit: 'mm', count: 8, lowerLimit: '18.000', instrument: '内径量表',
    toleranceSource: '检验卡 第 3 行',
  }
  const marks = [{ ...hole, checked: true, inspection }]
  cadDrawing.mockResolvedValueOnce({ revision: 1, marks }).mockResolvedValueOnce({ saved: true })
  click('导出检验表')
  await screen.findByText('已导出 Excel 检验表草稿')
  expect(cadDrawing.mock.calls.at(-2)?.[0]).toEqual({ ...source, action: 'source-balloon-save', revision: 0, marks })
  click('测点 · 8')
  expect(field('公差依据').value).toBe('检验卡 第 3 行')
  click('解除关联')
  click('确认解除')
  await screen.findByRole('button', { name: '设置测点' })
  expect(field('气泡 08 · 尺寸读数').value).toBe(text)
  expect(field('气泡 08 · 尺寸读数').readOnly).toBe(false)
  click('下一页')
  expect(screen.getByText('当前页有未保存的修改。')).toBeTruthy()
})

it('图示对称公差自动算出极限，人工修改后重填依据，放弃不写入草稿', async () => {
  mount()
  const text = 'Ø40±0.020 mm'
  cadDrawing.mockResolvedValueOnce({ ...sheet, marks: [{ ...sheet.marks[0], text, original: text }] })
  click('生成气泡图')
  await screen.findByText('尺寸清单 · 1')
  click('设置测点')
  expect(screen.getByDisplayValue('39.980')).toBeTruthy()
  expect(screen.getByDisplayValue('原图标注')).toBeTruthy()
  fireEvent.change(screen.getByLabelText('测点名称'), { target: { value: '外圆' } })
  fireEvent.change(screen.getByDisplayValue('40.020'), { target: { value: '40.030' } })
  expect(screen.getByText('请注明公差依据。')).toBeTruthy()
  click('取消')
  click('放弃修改')
  await screen.findByRole('button', { name: '设置测点' })
  expect(button('核对读数')).toBeTruthy()
  click('返回图纸')
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  expect(cadDrawing).toHaveBeenCalledTimes(1)
})

it('同值标注已关联测点时允许定位，禁止并入其他气泡丢失测点', async () => {
  mount()
  const inspection = { name: '外径', point: '入口', count: 1, unit: 'mm' }
  const marks = [
    { ...sheet.marks[0], serial: 1, text: '200', original: '200' },
    { x: .6, y: .5, serial: 12, text: '∅200', original: '∅200', checked: true, inspection },
  ]
  cadDrawing.mockResolvedValueOnce({ ...sheet, marks, revision: 3 })
  click('生成气泡图')
  await screen.findByText('尺寸清单 · 2')
  expect(screen.queryByText('将 12 并入 01')).toBeNull()
  click('定位 12 · ∅200')
  click('测点 · 1')
  click('应用测点')
  await screen.findByRole('button', { name: '测点 · 1' })
  expect(button('保存草稿').hasAttribute('disabled')).toBe(true)
  click('将 01 并入 12')
  expect(button('测点 · 1')).toBeTruthy()
  click('拆分 01')
  click('定位 12 · ∅200')
  click('测点 · 1')
  expect(screen.getByDisplayValue('入口')).toBeTruthy()
})

it('手改尺寸可定位到原标注，移动、删除都不会消除原图冲突', async () => {
  mount()
  const marks = [
    { ...sheet.marks[0], text: 'L 300', original: 'L 300' },
    { x: .7, y: .6, text: '250', original: '250', serial: 5, checked: false },
  ]
  const overrides = [{ x: .7, y: .6, handle: '6D', shown: 250, expected: 180 }]
  cadDrawing.mockResolvedValueOnce({ ...sheet, method: 'cad', marks, overrides })
  click('生成气泡图')
  await screen.findByText('6D · 标注 250，几何 180')
  click('定位气泡 05')
  expect(button('气泡 05 250').getAttribute('aria-pressed')).toBe('true')
  click('移动编号')
  click('取消移动')
  click('移除')
  expect(screen.queryByText('定位气泡 05')).toBeNull()
  expect(screen.getByText(/手改尺寸冲突 1 处/u)).toBeTruthy()
  expect(button('导出检验表').hasAttribute('disabled')).toBe(true)
  expect(button('导出气泡图').hasAttribute('disabled')).toBe(true)
  expect(button('保存草稿').hasAttribute('disabled')).toBe(false)
})
