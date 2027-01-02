// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { sourceDraft, type SourceMark } from '../src/cad-source-balloon-contract.ts'
import type { SourceInspection } from '../src/cad-source-inspection.ts'
import { SourceInspectionDialog } from '../src/client/cad-source-inspection-dialog.tsx'
import { button, click, workspaceApi } from './cad-flange-workspace.fixture.ts'
import './cad-menu-animation.fixture.ts'

workspaceApi()

const upper = '孔径 ≤18.000 mm'
const mark = { x: .3, y: .4, serial: 8, checked: false, text: upper, original: upper }
const hole = { name: '孔径', point: '孔', count: 1, unit: 'mm' } as const

function open(current: SourceMark = mark) {
  const onApply = vi.fn<(inspection: SourceInspection | undefined) => void>()
  render(<SourceInspectionDialog mark={current} number="08" page={1} otherPoints={0} onApply={onApply} />)
  click(current.inspection ? '测点 · 1' : '设置测点')
  return onApply
}

function field(name: string) {
  return screen.getByRole<HTMLInputElement>('textbox', { name })
}

function edit(name: string, value: string) {
  fireEvent.change(field(name), { target: { value } })
}

async function chooseUnit(value: string) {
  fireEvent.click(screen.getByRole('combobox', { name: '单位' }))
  const option = await screen.findByRole('option', { name: value })
  fireEvent.pointerEnter(option, { pointerType: 'mouse' })
  fireEvent.pointerDown(option, { pointerType: 'mouse', button: 0 })
  fireEvent.click(option, { detail: 1 })
}

it.each([
  [upper, '', '18.000'],
  ['孔径 18 mm 下偏差 −5 μm', '17.995', ''],
  ['孔径 18.00±0.1 mm', '17.90', '18.10'],
])('原文 %s 预填图示依据，取消不写入，确认时仅应用已标出的限值', async (text, lowerLimit, upperLimit) => {
  const onApply = open({ ...mark, text, original: text })
  expect(field('下限尺寸').value).toBe(lowerLimit)
  expect(field('上限尺寸').value).toBe(upperLimit)
  expect(field('公差依据').value).toBe('原图标注')
  click('取消')
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  expect(onApply).not.toHaveBeenCalled()
  click('设置测点')
  click('核对读数并应用')
  expect(onApply).toHaveBeenCalledTimes(1)
  expect(onApply).toHaveBeenCalledWith({
    ...hole, lowerLimit: lowerLimit || undefined, upperLimit: upperLimit || undefined, toleranceSource: '原图标注',
  })
})

it.each([null, '孔径 ≤17.000 mm', '孔径 ≤18 mm', '孔径 18.000 mm'])(
  '手动补标或改写原文 %s 后，已核对也须填写依据', (original) => {
    const onApply = open({ ...mark, checked: true, original })
    expect(field('上限尺寸').value).toBe('18.000')
    expect(field('公差依据').value).toBe('')
    expect(button('应用测点')).toHaveProperty('disabled', true)
    edit('公差依据', '检验卡第 8 条')
    click('应用测点')
    expect(onApply).toHaveBeenCalledWith({ ...hole, upperLimit: '18.000', toleranceSource: '检验卡第 8 条' })
  },
)

it.each([['下限尺寸', '17.990'], ['上限尺寸', '18.010']])('手改%s后须重新填写依据', (name, value) => {
  const onApply = open()
  edit('量具', '内径量表')
  expect(field('公差依据').value).toBe('原图标注')
  edit(name, value)
  expect(field('公差依据').value).toBe('')
  expect(screen.getByText('请注明公差依据。')).toBeTruthy()
  expect(button('核对读数并应用')).toHaveProperty('disabled', true)
  expect(onApply).not.toHaveBeenCalled()
})

it('未标单位的单边限须选定单位后才能应用，保留原始精度和依据', async () => {
  const text = '孔径 ≥17.9900'
  const onApply = open({ ...mark, text, original: text })
  expect(button('核对读数并应用')).toHaveProperty('disabled', true)
  expect(screen.getByText('请选择图纸单位。')).toBeTruthy()
  await chooseUnit('mm')
  expect(field('下限尺寸').value).toBe('17.9900')
  expect(field('公差依据').value).toBe('原图标注')
  expect(onApply).not.toHaveBeenCalled()
  click('核对读数并应用')
  expect(onApply).toHaveBeenCalledWith({ ...hole, lowerLimit: '17.9900', toleranceSource: '原图标注' })
})

it.each(['(180)', '(R4.5005)'])('参考尺寸 %s 原样显示，保留空白检验字段', (text) => {
  const onApply = open({ ...mark, text, original: text })
  expect(screen.getByText(text, { exact: false })).toBeTruthy()
  for (const label of ['检验特性', '测点名称', '下限尺寸', '上限尺寸', '公差依据']) {
    expect(field(label).value).toBe('')
  }
  expect(screen.getByRole('combobox', { name: '单位' }).textContent).toContain('请选择')
  expect(button('核对读数并应用')).toHaveProperty('disabled', true)
  click('取消')
  expect(onApply).not.toHaveBeenCalled()
})

it('位置度保留原图符号、精度和基准顺序，测点与单位由人工确认', async () => {
  const text = '位置度 ⌀0,050 C AA B'
  const onApply = open({ ...mark, text, original: text })
  expect(screen.getByText(text, { exact: false })).toBeTruthy()
  expect(field('检验特性').value).toBe('位置度')
  for (const label of ['测点名称', '下限尺寸', '上限尺寸', '公差依据']) {
    expect(field(label).value).toBe('')
  }
  edit('测点名称', '安装孔')
  expect(screen.getByText('请选择图纸单位。')).toBeTruthy()
  expect(button('核对读数并应用')).toHaveProperty('disabled', true)
  await chooseUnit('mm')
  click('核对读数并应用')
  expect(onApply).toHaveBeenCalledWith({ name: '位置度', point: '安装孔', count: 1, unit: 'mm' })
})

it('切换单边限单位前保留旧值，确认后清空原单位限值及依据，放弃后回到原图', async () => {
  const onApply = open()
  await chooseUnit('μm')
  click('继续编辑')
  expect(screen.getByRole('combobox', { name: '单位' }).textContent).toContain('mm')
  expect(field('上限尺寸').value).toBe('18.000')
  expect(field('公差依据').value).toBe('原图标注')
  await chooseUnit('μm')
  click('切换单位')
  expect(screen.getByRole('combobox', { name: '单位' }).textContent).toContain('μm')
  expect(field('下限尺寸').value).toBe('')
  expect(field('上限尺寸').value).toBe('')
  expect(field('公差依据').value).toBe('')
  click('取消')
  click('放弃修改')
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  click('设置测点')
  expect(field('上限尺寸').value).toBe('18.000')
  expect(field('公差依据').value).toBe('原图标注')
  expect(onApply).not.toHaveBeenCalled()
})

it.each([
  { ...hole, lowerLimit: '+17.9900', toleranceSource: '检验卡第 8 条' },
  { ...hole, upperLimit: '18.000', toleranceSource: '原图标注' },
  { ...hole, lowerLimit: undefined, upperLimit: undefined, toleranceSource: undefined },
])('草稿回读沿用已确认的限值及依据，保留主动清空的字段', (inspection) => {
  const saved = sourceDraft.parse({ revision: 3, marks: [{ ...mark, checked: true, inspection }] })
  const [current] = saved.marks
  expect.assert(current)
  const onApply = open(current)
  expect(field('下限尺寸').value).toBe(current.inspection?.lowerLimit ?? '')
  expect(field('上限尺寸').value).toBe(current.inspection?.upperLimit ?? '')
  expect(field('公差依据').value).toBe(inspection.toleranceSource ?? '')
  edit('量具', '内径量表')
  click('应用测点')
  expect(onApply).toHaveBeenCalledWith({ ...inspection, instrument: '内径量表' })
})
