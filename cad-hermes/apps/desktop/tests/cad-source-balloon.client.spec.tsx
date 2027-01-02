// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import './cad-menu-animation.fixture.ts'
import { LocalCadProgress } from '../src/client/cad-local-progress.tsx'
import { CadWorkbench } from '../src/client/cad-workbench.tsx'
import { sourceLayout, type SourcePage } from '../src/cad-source-balloon-contract.ts'
import { button, click, workspaceApi } from './cad-flange-workspace.fixture.ts'

const file = { name: 'J41W.pdf', id: 'sha256:' + 'a'.repeat(64) }
const source = { ...file, page: 1, sessionId: 'external' }
const read = { action: 'source-balloon-read', ...source }
const sheet: SourcePage = {
  image: { width: 1400, height: 2000, data: 'iVBORw0KGgoAAA==' }, method: 'stroke', sideways: true,
  page: 1, pages: 2, revision: 0, incomplete: false,
  marks: [{ x: .2, y: .35, text: 'L 310', original: 'L 310', checked: false }],
}
const cadDrawing = workspaceApi()

async function mount(laterDrawing = false) {
  const host = document.createElement('div')
  host.appendChild(document.createElement('div')).dataset.cadChat = source.sessionId
  vi.stubGlobal('dshDesktop', { cadDrawing, cadDrawingSubscribe: () => () => {} })
  const drawings = laterDrawing ? [{ name: '示意图.dwg', jobId: 'later', summary: '新图', hasPdf: false, turn: 2 }] : []
  cadDrawing.mockResolvedValueOnce({ drawings, uploads: [{ ...file, turn: 1, path: 'C:/tmp/J41W.pdf' }] })
  render(<CadWorkbench host={host}>
    <LocalCadProgress sessionId={source.sessionId} conversation={host} workbench />
  </CadWorkbench>)
  await screen.findByRole('button', { name: '生成气泡图' })
}

it('后一轮示意图没有尺寸清单，须明确选择上一轮的原件才能标泡', async () => {
  await mount(true)
  expect(screen.getByText('示意图.dwg')).toBeTruthy()
  expect(screen.queryByText('气泡图 · 待补特性')).toBeNull()
  click('生成气泡图')
  const item = await screen.findByRole('menuitem', { name: '第 1 轮 · J41W.pdf' })
  expect(cadDrawing).toHaveBeenCalledTimes(1)
  cadDrawing.mockResolvedValueOnce(sheet)
  fireEvent.click(item)
  await screen.findByText('尺寸清单 · 1')
  expect(cadDrawing).toHaveBeenLastCalledWith(read)
  click('返回图纸')
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  expect(screen.getByText('示意图.dwg')).toBeTruthy()
})

it('单份 PDF 直接打开气泡草稿，读取失败可重试，核对和导出固定在原图与同一修订', async () => {
  await mount()
  cadDrawing.mockRejectedValueOnce(new Error('原件读取失败')).mockResolvedValueOnce(sheet)
  click('生成气泡图')
  await screen.findByText('原件读取失败')
  click('重新读取')
  await screen.findByText('尺寸清单 · 1')
  expect(cadDrawing).toHaveBeenLastCalledWith(read)
  const layout = sourceLayout(sheet)
  expect(layout.width).toBe(2000)
  expect(layout.original(layout.rows[0]!.anchor).x).toBeCloseTo(.2)
  expect(layout.original(layout.rows[0]!.anchor).y).toBeCloseTo(.35)
  click('核对读数')
  click('下一页')
  click('继续编辑')
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'L 311' } })
  expect(button('核对读数')).toBeTruthy()
  const marks = [{ ...sheet.marks[0], text: 'L 311' }]
  cadDrawing.mockResolvedValueOnce({ revision: 1, marks }).mockResolvedValueOnce({ saved: true })
  click('导出气泡图')
  await screen.findByText('已导出 SVG 气泡草稿')
  expect(cadDrawing.mock.calls.slice(-2)).toEqual([
    [{ ...source, action: 'source-balloon-save', revision: 0, marks }],
    [{ ...source, action: 'source-balloon-export', revision: 1 }],
  ])
  cadDrawing.mockResolvedValueOnce({ ...sheet, page: 2, marks: [] })
  click('下一页')
  await screen.findByText('尺寸清单 · 0')
  expect(cadDrawing).toHaveBeenLastCalledWith({ ...read, page: 2 })
  expect(button('导出气泡图').hasAttribute('disabled')).toBe(true)
})

it('退出时忽略旧响应，移除后关闭需要明确放弃', async () => {
  await mount()
  const old = Promise.withResolvers<unknown>()
  cadDrawing.mockReturnValueOnce(old.promise).mockResolvedValueOnce(sheet)
  click('生成气泡图')
  await screen.findByText('正在识别原图尺寸')
  click('返回图纸')
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  click('生成气泡图')
  await screen.findByText('尺寸清单 · 1')
  await act(async () => { old.resolve({ ...sheet, marks: [] }) })
  click('移除')
  click('返回图纸')
  expect(button('继续编辑')).toBeTruthy()
  click('放弃并关闭')
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
})

it('逐项定位同值尺寸，人工合并可拆分；取消导出后按已保存修订重试 Excel', async () => {
  await mount()
  const marks = [
    { x: .3, y: .4, text: '200', original: '200', checked: true, serial: 1 },
    { x: .6, y: .3, text: '∅200', original: '∅200', checked: false, serial: 12 },
  ]
  cadDrawing.mockResolvedValueOnce({ ...sheet, marks })
  click('生成气泡图')
  await screen.findByText('尺寸清单 · 2')
  click('定位 12 · ∅200')
  expect(button('气泡 12 ∅200').getAttribute('aria-pressed')).toBe('true')
  click('将 01 并入 12')
  expect(screen.getByText('尺寸清单 · 1')).toBeTruthy()
  expect(button('移除').hasAttribute('disabled')).toBe(true)
  click('拆分 01')
  expect(button('气泡 01 200').getAttribute('aria-pressed')).toBe('true')
  click('将 12 并入 01')
  expect(button('核对读数')).toBeTruthy()
  const receipt = { revision: 1, marks: [{ ...marks[0], checked: false, references: [marks[1]] }] }
  cadDrawing.mockResolvedValueOnce(receipt).mockResolvedValueOnce({ saved: false })
  click('导出检验表')
  await screen.findByText('已取消导出，草稿已保存')
  expect(cadDrawing.mock.calls.at(-2)?.[0]).toEqual({
    ...source, action: 'source-balloon-save', revision: 0, marks: receipt.marks,
  })
  cadDrawing.mockResolvedValueOnce({ saved: true })
  click('导出检验表')
  await screen.findByText('已导出 Excel 检验表草稿')
  expect(cadDrawing.mock.calls.slice(-2)).toEqual(Array(2).fill([
    { ...source, action: 'source-balloon-export', format: 'xlsx', revision: 1 },
  ]))
})

it('移除后显示原编号，冲突位置可以直接定位并解锁', async () => {
  await mount()
  const marks = [
    { ...sheet.marks[0], serial: 1 },
    { x: .6, y: .3, text: '∅200', original: '∅200', checked: false, serial: 9, center: { x: 0, y: 0 } },
  ]
  cadDrawing.mockResolvedValueOnce({ ...sheet, marks })
  click('生成气泡图')
  await screen.findByText('尺寸清单 · 2')
  expect(button('导出检验表').hasAttribute('disabled')).toBe(true)
  click('定位气泡 09')
  expect(button('气泡 09 ∅200').getAttribute('aria-pressed')).toBe('true')
  click('恢复自动位置')
  expect(button('导出检验表').hasAttribute('disabled')).toBe(false)
  click('气泡 01 L 310')
  click('移除')
  expect(screen.getByText('气泡 09 · 尺寸读数')).toBeTruthy()
})

it('横置原图按原文字框同步缩放，返回后保留编辑，合并可对照原标注再拆分', async () => {
  await mount()
  const marks = [
    { x: .3, y: .4, text: '200', original: '202', checked: false, serial: 1, center: { x: .4, y: .5 } },
    { x: .6, y: .3, text: '∅200', original: null, checked: false, serial: 12 },
  ]
  const readings = [{ x: .3, y: .4, bounds: { left: .28, right: .32, top: .39, bottom: .41 } }]
  cadDrawing.mockResolvedValueOnce({ ...sheet, marks, readings })
  click('生成气泡图')
  await screen.findByText('尺寸清单 · 2')
  click('对照原图 01 和 12')
  const dialog = await screen.findByRole('dialog', { name: '对照原图' })
  const panes = dialog.querySelectorAll('svg[role="group"]')
  expect(panes).toHaveLength(2)
  expect(within(dialog).getByText('原文 202')).toBeTruthy()
  expect(within(dialog).getByText('手动补标')).toBeTruthy()
  const centers = Array.from(panes, (pane) => {
    const rect = pane.querySelector('rect')!
    return ['x', 'y'].map((axis, i) => Number(rect.getAttribute(axis)) + Number(rect.getAttribute(i ? 'height' : 'width')) / 2)
  })
  expect(centers).toEqual([[expect.closeTo(800), expect.closeTo(980)], [expect.closeTo(600), expect.closeTo(560)]])
  click('查看全图')
  for (const pane of panes) expect(pane.getAttribute('width')).toBe('100%')
  click('放大标注')
  for (const pane of panes) expect(pane.getAttribute('width')).toBe('600%')
  click('返回气泡')
  await waitFor(() => { expect(screen.queryByRole('dialog', { name: '对照原图' })).toBeNull() })
  expect(screen.getByText('尺寸清单 · 2')).toBeTruthy()
  click('对照原图 01 和 12')
  const reopened = await screen.findByRole('dialog', { name: '对照原图' })
  fireEvent.click(within(reopened).getByRole('button', { name: '将 12 并入 01' }))
  await screen.findByText('尺寸清单 · 1')
  click('对照原图 01 和 12')
  await screen.findByRole('group', { name: '关联标注 12 原图位置' })
  click('拆分 12')
  expect(await screen.findByText('尺寸清单 · 2')).toBeTruthy()
  expect(button('气泡 12 ∅200').getAttribute('aria-pressed')).toBe('true')
  expect(cadDrawing).toHaveBeenCalledTimes(2)
})

it('已关联测点的候选仅允许对照或定位', async () => {
  await mount()
  const inspection = { name: '外径', point: '端面', count: 1, unit: 'mm' }
  const marks = [sheet.marks[0], { ...sheet.marks[0], x: .7, serial: 2, checked: true, inspection }]
  cadDrawing.mockResolvedValueOnce({ ...sheet, marks })
  click('生成气泡图')
  await screen.findByText('尺寸清单 · 2')
  click('对照原图 01 和 02')
  const dialog = await screen.findByRole('dialog', { name: '对照原图' })
  expect(within(dialog).getByText('02 已关联测点')).toBeTruthy()
  expect(within(dialog).queryByRole('button', { name: /并入/u })).toBeNull()
})
