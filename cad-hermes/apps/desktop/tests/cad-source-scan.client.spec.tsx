// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import './cad-menu-animation.fixture.ts'
import type { SourcePage } from '../src/cad-source-balloon-contract.ts'
import { LocalCadProgress } from '../src/client/cad-local-progress.tsx'
import { CadWorkbench } from '../src/client/cad-workbench.tsx'
import { button, click, workspaceApi } from './cad-flange-workspace.fixture.ts'

const file = { name: '总装扫描.pdf', id: 'sha256:' + 'a'.repeat(64) }
const source = { ...file, page: 1, sessionId: 'scan' }
const read = { action: 'source-balloon-read', ...source }
const unavailable: SourcePage = {
  image: { width: 1600, height: 1000, data: 'iVBORw0KGgoAAA==' },
  method: 'scan', page: 1, pages: 2, revision: 0, sideways: false, incomplete: false, marks: [],
}
const reading = { x: .3, y: .4, bounds: { left: .26, right: .34, top: .39, bottom: .41 } }
const mark = { x: reading.x, y: reading.y, text: '8 × Ø18', original: '8 × Ø18', serial: 1, checked: false }
const scan = { items: [{ ...reading, text: mark.text }], sideways: false, incomplete: false }
const recognized: SourcePage = { ...unavailable, marks: [mark], readings: [reading], scan }
const cadDrawing = workspaceApi()

async function open(sheet: SourcePage) {
  const host = document.createElement('div')
  host.appendChild(document.createElement('div')).dataset.cadChat = source.sessionId
  vi.stubGlobal('dshDesktop', { cadDrawing, cadDrawingSubscribe: () => () => {} })
  const uploads = [{ ...file, turn: 1, path: 'C:/tmp/' + file.name }]
  cadDrawing.mockResolvedValueOnce({ drawings: [], uploads }).mockResolvedValueOnce(sheet)
  render(<CadWorkbench host={host}>
    <LocalCadProgress sessionId={source.sessionId} conversation={host} workbench />
  </CadWorkbench>)
  fireEvent.click(await screen.findByRole('button', { name: '生成气泡图' }))
  await screen.findByText(`尺寸清单 · ${sheet.marks.length}`)
  expect(cadDrawing).toHaveBeenLastCalledWith(read)
}

function input() {
  return screen.getByRole<HTMLInputElement>('textbox', { name: '气泡 01 · 尺寸读数' })
}

function placeMark() {
  const canvas = screen.getByRole('group', { name: '原图气泡预览' })
  // jsdom lacks SVG screen transforms. Use one screen pixel per drawing pixel.
  vi.stubGlobal('DOMPoint', class {
    constructor(readonly x: number, readonly y: number) {}
    matrixTransform() { return this }
  })
  Object.assign(canvas, { getScreenCTM: () => ({ inverse: () => ({}) }) })
  fireEvent.click(canvas, { clientX: 400, clientY: 625 })
}

it('扫描读数初始待核对，改读数后撤销核对，保存与重开保留 OCR 原文和字框', async () => {
  await open(recognized)
  expect(screen.getByText('扫描页 · OCR · 已核对 0 项')).toBeTruthy()
  expect(screen.getByText('扫描件读数可能有误，请对照原图逐项核对。')).toBeTruthy()
  expect(input().value).toBe(mark.text)
  expect(button('气泡 01 8 × Ø18').getAttribute('aria-pressed')).toBe('true')
  click('核对读数')
  expect(screen.getByText('扫描页 · OCR · 已核对 1 项')).toBeTruthy()
  fireEvent.change(input(), { target: { value: '8 × Ø16' } })
  expect(screen.getByText('识别读数 8 × Ø18')).toBeTruthy()
  expect(screen.getByText('扫描页 · OCR · 已核对 0 项')).toBeTruthy()
  const marks = [{ ...mark, text: '8 × Ø16' }]
  const saved = { marks, scan, revision: 1 }
  cadDrawing.mockResolvedValueOnce(saved)
  click('保存草稿')
  await screen.findByText('草稿已保存')
  expect(cadDrawing).toHaveBeenLastCalledWith({ ...source, action: 'source-balloon-save', revision: 0, marks, scan })
  click('返回图纸')
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  cadDrawing.mockResolvedValueOnce({ ...recognized, ...saved })
  click('生成气泡图')
  await screen.findByText('识别读数 8 × Ø18')
  expect(input().value).toBe('8 × Ø16')
  expect(cadDrawing).toHaveBeenLastCalledWith(read)
})

it('本机识别不可用时保留原图，重试只重新读取当前附件和页码，成功后显示待核读数', async () => {
  await open(recognized)
  const second = { ...read, page: 2 }
  cadDrawing.mockResolvedValueOnce({ ...unavailable, page: 2 })
  click('下一页')
  await screen.findByText('本机文字识别不可用，可在尺寸清单中手动补标。')
  expect(button('保存草稿').hasAttribute('disabled')).toBe(true)
  expect(screen.getByRole('group', { name: '原图气泡预览' })).toBeTruthy()
  expect(button('导出气泡图').hasAttribute('disabled')).toBe(true)
  const retry = Promise.withResolvers<SourcePage>()
  cadDrawing.mockReturnValueOnce(retry.promise)
  click('重新识别')
  await screen.findByText('正在识别原图尺寸')
  expect(screen.queryByRole('button', { name: '重新识别' })).toBeNull()
  expect(cadDrawing.mock.calls.slice(1)).toEqual([[read], [second], [second]])
  await act(async () => { retry.resolve({ ...recognized, page: 2 }) })
  await screen.findByText('尺寸清单 · 1')
  expect(screen.getByText('2 / 2')).toBeTruthy()
  expect(screen.queryByText(/本机文字识别不可用/u)).toBeNull()
  expect(screen.queryByRole('button', { name: '重新识别' })).toBeNull()
  expect(input().value).toBe(mark.text)
  expect(button('核对读数')).toBeTruthy()
})

it('成功识别但没有候选时提示补标，保存原图归一化位置和空的识别结果', async () => {
  const empty = { ...scan, items: [] }
  await open({ ...unavailable, scan: empty })
  expect(screen.getByText('扫描页未识别到明确尺寸，可在尺寸清单中手动补标。')).toBeTruthy()
  expect(screen.queryByRole('button', { name: '重新识别' })).toBeNull()
  click('手动补标')
  expect(screen.getByText('点选原图上的尺寸位置')).toBeTruthy()
  placeMark()
  expect(input().value).toBe('')
  expect(button('保存草稿').hasAttribute('disabled')).toBe(true)
  expect(button('核对读数').hasAttribute('disabled')).toBe(true)
  fireEvent.change(input(), { target: { value: 'L 280' } })
  expect(screen.queryByText(/识别读数/u)).toBeNull()
  const marks = [{ x: .25, y: .625, serial: 1, text: 'L 280', original: null, checked: false }]
  cadDrawing.mockResolvedValueOnce({ revision: 1, marks, scan: empty })
  click('保存草稿')
  await screen.findByText('草稿已保存')
  expect(cadDrawing).toHaveBeenLastCalledWith({
    ...source, action: 'source-balloon-save', revision: 0, marks, scan: empty,
  })
})

it('识别不可用时补标，编辑中禁止重试覆盖，翻页和关闭都须明确放弃未保存的修改', async () => {
  await open(unavailable)
  click('手动补标')
  expect(screen.queryByRole('button', { name: '重新识别' })).toBeNull()
  click('取消补标')
  expect(button('重新识别')).toBeTruthy()
  click('手动补标')
  placeMark()
  fireEvent.change(input(), { target: { value: 'PCD 160' } })
  expect(screen.queryByRole('button', { name: '重新识别' })).toBeNull()
  click('下一页')
  expect(screen.getByText('当前页有未保存的修改。')).toBeTruthy()
  expect(button('放弃并翻页')).toBeTruthy()
  click('继续编辑')
  expect(input().value).toBe('PCD 160')
  expect(screen.queryByRole('button', { name: '重新识别' })).toBeNull()
  click('返回图纸')
  expect(screen.getByText('当前页有未保存的修改。')).toBeTruthy()
  click('放弃并关闭')
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  expect(cadDrawing.mock.calls.slice(1)).toEqual([[read]])
})

it('识别不可用时手动补标，保存失败后保留编辑并按原修订重试', async () => {
  await open(unavailable)
  click('手动补标')
  placeMark()
  fireEvent.change(input(), { target: { value: 'D 200' } })
  const marks = [{ x: .25, y: .625, serial: 1, text: 'D 200', original: null, checked: false }]
  const save = { ...source, action: 'source-balloon-save', revision: 0, marks }
  cadDrawing.mockRejectedValueOnce(new Error('写入草稿失败')).mockResolvedValueOnce({ revision: 1, marks })
  click('保存草稿')
  await screen.findByText('写入草稿失败')
  expect(screen.queryByRole('button', { name: '重新识别' })).toBeNull()
  click('返回图纸')
  click('继续编辑')
  expect(input().value).toBe('D 200')
  click('保存草稿')
  await screen.findByText('草稿已保存')
  expect(cadDrawing.mock.calls.slice(1)).toStrictEqual([[read], [save], [save]])
  expect(button('重新识别')).toBeTruthy()
})

it('已保存的手工项保留原号，用户主动补入恢复的尺寸后再保存', async () => {
  const manual = { x: .1, y: .3, text: '24', serial: 1, original: null, checked: true }
  const extra = { ...mark, serial: 2 }
  await open({ ...recognized, revision: 1, marks: [manual], suggestions: [extra] })
  expect(input().value).toBe('24')
  click('补入 1 项识别尺寸')
  expect(screen.queryByRole('button', { name: /补入/u })).toBeNull()
  expect(button('气泡 02 8 × Ø18')).toBeTruthy()
  const marks = [manual, extra]
  cadDrawing.mockResolvedValueOnce({ revision: 2, marks, scan })
  click('保存草稿')
  await screen.findByText('草稿已保存')
  expect(cadDrawing).toHaveBeenLastCalledWith({ ...source, action: 'source-balloon-save', revision: 1, marks, scan })
})

it('矢量旧稿先校对手工项后仍可补入新读数，保留原编号和核对状态', async () => {
  const manual = { x: .1, y: .3, text: '24', serial: 1, original: null, checked: false }
  const extra = { ...mark, serial: 2 }
  await open({ ...unavailable, method: 'stroke', revision: 1, marks: [manual], suggestions: [extra] })
  expect(screen.getByText(/尺寸清单中有 1 项可补入/u)).toBeTruthy()
  fireEvent.change(input(), { target: { value: '24.5' } })
  click('核对读数')
  click('补入 1 项识别尺寸')
  expect(screen.queryByRole('button', { name: /补入/u })).toBeNull()
  const marks = [{ ...manual, text: '24.5', checked: true }, extra]
  cadDrawing.mockResolvedValueOnce({ revision: 2, marks })
  click('保存草稿')
  await screen.findByText('草稿已保存')
  expect(cadDrawing).toHaveBeenLastCalledWith({ ...source, action: 'source-balloon-save', revision: 1, marks })
})
