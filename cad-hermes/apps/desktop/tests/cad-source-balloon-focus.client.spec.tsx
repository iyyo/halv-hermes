// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect, it } from 'vitest'
import type { SourcePage } from '../src/cad-source-balloon-contract.ts'
import { focusedPosition } from '../src/client/cad-source-balloon-page.ts'
import { SourceBalloonWorkspace } from '../src/client/cad-source-balloon-workspace.tsx'
import { button, click, workspaceApi } from './cad-flange-workspace.fixture.ts'
import './cad-menu-animation.fixture.ts'

const cadDrawing = workspaceApi()
const file = { name: '总装.dwg', id: 'sha256:' + 'a'.repeat(64), precisionJobId: '1'.repeat(64) }
const other = { ...file, id: 'sha256:' + 'b'.repeat(64), precisionJobId: '2'.repeat(64) }
const read = { action: 'source-balloon-read', sessionId: 'review', ...file, page: 1 }
const text = '位置度 Ø0.05 A B C'
const first = { x: .18, y: .3, text, group: 'G1', holes: [{ x: .2, y: .3 }, { x: .3, y: .3 }] }
const focus = { x: .72, y: .65, text, group: 'G3', holes: [{ x: .6, y: .2 }, { x: .8, y: .2 }] }
const a = { x: first.x, y: first.y, text, original: text, serial: 3, checked: false }
const b = { ...a, x: focus.x, y: focus.y, serial: 8, center: { x: .7, y: .7 } }
const sheet: SourcePage = {
  image: { width: 1200, height: 1000, data: 'iVBORw0KGgoAAA==' },
  method: 'cad', page: 1, pages: 2, revision: 3, incomplete: false, sideways: false,
  marks: [a, b], positionGroups: [first, focus],
}

function workspace(upload = file, focusGroup = focus, sessionId = read.sessionId) {
  return <SourceBalloonWorkspace api={{ cadDrawing }} sessionId={sessionId}
    upload={upload} choices={[]} focusGroup={focusGroup} />
}

function zoomWidth() {
  return screen.getByRole('group', { name: '原图气泡预览' }).getAttribute('width')
}

it('精度入口只在首次匹配时放大，手动缩放和查看全图优先于刷新及切换标注', async () => {
  cadDrawing.mockResolvedValueOnce(sheet)
  const view = render(workspace())
  click('生成气泡图')
  await screen.findByText('尺寸清单 · 2')
  expect(zoomWidth()).toBe('300%')
  click('放大')
  view.rerender(workspace(file, first))
  expect(zoomWidth()).toBe('325%')
  click('查看全图')
  click('气泡 03 ' + text)
  click('收起清单')
  view.rerender(workspace())
  expect(zoomWidth()).toBe('100%')
  click('放大选中')
  expect(zoomWidth()).toBe('300%')
  expect(cadDrawing.mock.calls).toEqual([[read]])
})

it('普通原图即使含位置度孔组也从全图打开', async () => {
  cadDrawing.mockResolvedValueOnce(sheet)
  render(<SourceBalloonWorkspace api={{ cadDrawing }} sessionId={read.sessionId} upload={file} choices={[]} />)
  click('生成气泡图')
  await screen.findByText('尺寸清单 · 2')
  expect(zoomWidth()).toBe('100%')
  expect(button('放大选中')).toBeTruthy()
})

it('相同读数按原坐标、组号和完整孔序唯一定位，气泡中心不影响判断', () => {
  expect(focusedPosition(sheet, structuredClone(focus))).toBe(1)
  expect(focusedPosition(sheet, first)).toBe(0)
  for (const patch of [
    { group: 'G1' }, { x: .72000001 }, { y: .65000001 }, { text: '位置度 Ø0.050 A B C' },
    { holes: first.holes }, { holes: focus.holes.toReversed() }, { holes: [...focus.holes, first.holes[0]!] },
    { holes: [focus.holes[0]!, { x: .8, y: .20000001 }] },
  ]) {
    expect(focusedPosition(sheet, { ...focus, ...patch })).toBeUndefined()
  }
  for (const positionGroups of [
    [], [first], [focus, { ...focus, group: 'G2' }], [focus, { ...first, group: focus.group }],
  ]) {
    expect(focusedPosition({ ...sheet, positionGroups }, focus)).toBeUndefined()
  }
})

it.each([
  ['移除', [a]],
  ['改写', [a, { ...b, text: '位置度 Ø0.1 A B' }]],
  ['手动补标', [a, { ...b, original: null }]],
  ['合并', [a, { ...b, references: [{ ...b, serial: 9 }] }]],
  ['重复', [a, b, { ...b, serial: 9 }]],
] as const)('原标注%s后提示人工复核，不补回、不覆盖、不保存', async (_reason, marks) => {
  cadDrawing.mockResolvedValueOnce({ ...sheet, marks, suggestions: [b] })
  render(workspace())
  click('生成气泡图')
  expect((await screen.findByRole('alert')).textContent).toMatch(/G3.*人工复核/u)
  expect(zoomWidth()).toBe('100%')
  expect(screen.getByText('尺寸清单 · ' + marks.length)).toBeTruthy()
  expect(screen.getByRole('textbox', { name: '气泡 03 · 尺寸读数' })).toHaveProperty('value', text)
  expect(button('保存草稿')).toHaveProperty('disabled', true)
  click('返回图纸')
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(cadDrawing.mock.calls).toEqual([[read]])
})

it('审阅刷新和同名换版保留打开时的孔组及未保存读数，重开才切换', async () => {
  const pending = Promise.withResolvers<unknown>()
  cadDrawing.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(sheet)
  const view = render(workspace())
  click('生成气泡图')
  view.rerender(workspace(other, first))
  await act(async () => { pending.resolve(sheet) })
  expect(screen.getByRole('dialog').dataset.details).toBe('true')
  expect(button('气泡 08 ' + text).getAttribute('aria-pressed')).toBe('true')
  expect(button('保存草稿')).toHaveProperty('disabled', true)
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '人工核对中' } })
  click('收起清单')
  view.rerender(workspace({ ...other }, { ...first }))
  expect(screen.getByRole('textbox')).toHaveProperty('value', '人工核对中')
  expect(screen.getByRole('dialog').dataset.details).toBe('false')
  expect(cadDrawing.mock.calls).toEqual([[read]])
  click('返回图纸')
  click('放弃并关闭')
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  click('生成气泡图')
  await screen.findByText('尺寸清单 · 2')
  expect(button('气泡 03 ' + text).getAttribute('aria-pressed')).toBe('true')
  expect(screen.getByRole('dialog').dataset.details).toBe('true')
  expect(zoomWidth()).toBe('300%')
  expect(cadDrawing.mock.calls).toEqual([[read], [{ ...read, ...other }]])
})

it('重试仍定位第一页，第二页即使有相同框也不触发预选或复核', async () => {
  cadDrawing.mockRejectedValueOnce(new Error('原图读取异常。')).mockResolvedValueOnce(sheet)
    .mockResolvedValueOnce({ ...sheet, page: 2 })
  render(workspace())
  click('生成气泡图')
  await screen.findByRole('alert')
  click('重新读取')
  await screen.findByText('1 / 2')
  expect(zoomWidth()).toBe('300%')
  expect(button('气泡 08 ' + text).getAttribute('aria-pressed')).toBe('true')
  click('收起清单')
  click('下一页')
  await screen.findByText('2 / 2')
  expect(zoomWidth()).toBe('100%')
  expect(screen.getByRole('dialog').dataset.details).toBe('false')
  expect(button('气泡 03 ' + text).getAttribute('aria-pressed')).toBe('true')
  expect(screen.queryByRole('alert')).toBeNull()
  expect(cadDrawing.mock.calls).toEqual([[read], [read], [{ ...read, page: 2 }]])
})

it('菜单选择其他版本时不套用审阅孔组，切换会话后丢弃迟到回执', async () => {
  const pending = Promise.withResolvers<unknown>()
  cadDrawing.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(sheet)
  const view = render(workspace())
  click('生成气泡图')
  view.rerender(<SourceBalloonWorkspace api={{ cadDrawing }} sessionId="other" upload={file}
    choices={[{ label: '其他版本', upload: other }]} focusGroup={focus} />)
  expect(screen.queryByRole('dialog')).toBeNull()
  click('生成气泡图')
  fireEvent.click(await screen.findByRole('menuitem', { name: '其他版本' }))
  await screen.findByText('尺寸清单 · 2')
  await act(async () => { pending.resolve({ ...sheet, marks: [] }) })
  expect(screen.getByRole('dialog').dataset.details).toBe('false')
  expect(button('气泡 03 ' + text).getAttribute('aria-pressed')).toBe('true')
  expect(screen.queryByRole('alert')).toBeNull()
  expect(cadDrawing.mock.calls).toEqual([[read], [{ ...read, ...other, sessionId: 'other' }]])
})
