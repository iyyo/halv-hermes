// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { SourceBalloonWorkspace } from '../src/client/cad-source-balloon-workspace.tsx'
import { button, click, workspaceApi } from './cad-flange-workspace.fixture.ts'

const file = { name: '法兰.pdf', id: 'sha256:' + 'a'.repeat(64) }
const cadDrawing = workspaceApi()
const right = { x: .75, y: .5 }
const bottom = { x: .5, y: .75 }
const left = { x: .25, y: .5 }
const top = { x: .5, y: .25 }
const ring = [right, top, bottom, left]
const six = Array.from({ length: 6 }, (_, i) => ({
  x: .5 + .25 * Math.cos(i * Math.PI / 3), y: .5 + .25 * Math.sin(i * Math.PI / 3),
}))
const plan = { count: 4, name: '孔径', unit: 'mm', point: '孔' }
const mark = { serial: 8, x: .4, y: .7, text: '4×Ø18', original: '4×Ø18', checked: true }

async function open(locations?: typeof ring, count = 4, holeRings = [ring], text = mark.text, method = 'text') {
  const inspection = { ...plan, count, locations }
  cadDrawing.mockResolvedValueOnce({
    image: { width: 1000, height: 1000, data: 'iVBORw0KGgoAAA==' },
    method, sideways: true, pages: 2, page: 1, revision: 3, incomplete: false,
    marks: [{ ...mark, text, original: text, inspection }], holeRings,
  })
  render(<SourceBalloonWorkspace sessionId="positions" api={{ cadDrawing }} upload={file} choices={[]} />)
  click('生成气泡图')
  await screen.findByText('尺寸清单 · 1')
  click(locations ? '查看测点位置' : '定位测点')
  return screen.findByRole('group', { name: '原图测点预览' })
}

function pointAt(canvas: HTMLElement) {
  vi.stubGlobal('DOMPoint', class {
    constructor(readonly x: number, readonly y: number) {}
    matrixTransform() { return this }
  })
  Object.assign(canvas, { getScreenCTM: () => ({ inverse: () => ({}) }) })
  return (clientX: number, clientY: number) => {
    fireEvent.click(canvas, { clientX, clientY })
  }
}

async function save(inspection: object) {
  await waitFor(() => { expect(screen.queryByRole('group', { name: '原图测点预览' })).toBeNull() })
  const marks = [{ ...mark, inspection }]
  cadDrawing.mockResolvedValueOnce({ revision: 4, marks })
  click('保存草稿')
  await screen.findByText('草稿已保存')
  expect(cadDrawing.mock.lastCall?.[0]).toEqual({
    action: 'source-balloon-save', sessionId: 'positions', ...file, page: 1, marks, revision: 3,
  })
}

it('按选中的原始孔心和编号方向排序，横置视图保留原图坐标与编号', async () => {
  await open()
  expect(button('应用位置').hasAttribute('disabled')).toBe(true)
  click('设孔位 2 为首孔')
  expect(button('图上测点 1').getAttribute('transform')).toContain('translate(250 500)')
  expect(button('图上测点 2').getAttribute('transform')).toContain('translate(500 250)')
  click('逆时针')
  expect(button('图上测点 2').getAttribute('transform')).toContain('translate(500 750)')
  click('孔 2 P1-08-02')
  expect(button('图上测点 2').getAttribute('aria-pressed')).toBe('true')
  click('返回气泡')
  click('继续编辑')
  click('应用位置')
  await save({ ...plan, locations: [top, left, bottom, right] })
  expect(screen.getByText('08.01').parentElement?.getAttribute('transform')).toContain('translate(250 500)')
  expect(screen.getByText('08.02').parentElement?.getAttribute('transform')).toContain('translate(500 750)')
})

it('保存重开恢复逆时针，切换方向保留首孔，再次应用后按顺时针打开', async () => {
  await open()
  click('逆时针')
  click('设孔位 2 为首孔')
  click('应用位置')
  await save({ ...plan, locations: [top, left, bottom, right] })
  click('查看测点位置')
  expect(button('逆时针').getAttribute('aria-pressed')).toBe('true')
  expect(button('应用位置').hasAttribute('disabled')).toBe(true)
  click('图上测点 3')
  click('顺时针')
  expect(button('图上测点 1').getAttribute('transform')).toContain('translate(250 500)')
  expect(button('图上测点 2').getAttribute('transform')).toContain('translate(500 250)')
  click('逆时针')
  expect(button('应用位置').hasAttribute('disabled')).toBe(true)
  click('顺时针')
  click('应用位置')
  fireEvent.click(await screen.findByRole('button', { name: '查看测点位置' }))
  expect(button('顺时针').getAttribute('aria-pressed')).toBe('true')
  expect(button('图上测点 1').getAttribute('transform')).toContain('translate(250 500)')
})

it('恢复唯一匹配的第二组，取消调整和放弃重选均保留孔序，手改一处只更新该点', async () => {
  const other = ring.map(({ x, y }) => ({ x: x / 2, y: y / 2 }))
  const canvas = await open([top, left, bottom, right], 4, [other, ring])
  click('孔 2 P1-08-02')
  click('调整选中位置')
  pointAt(canvas)(250, 500)
  expect(screen.getByText(/此处已有测点 1/u)).toBeTruthy()
  click('取消调整')
  expect(button('逆时针').getAttribute('aria-pressed')).toBe('true')
  expect(button('应用位置').hasAttribute('disabled')).toBe(true)
  click('重选首孔')
  expect(button('设孔位 1 为首孔').getAttribute('transform')).toContain('translate(500 250)')
  click('设孔位 1 为首孔')
  expect(button('逆时针').getAttribute('aria-pressed')).toBe('true')
  click('返回气泡')
  click('放弃修改')
  fireEvent.click(await screen.findByRole('button', { name: '查看测点位置' }))
  click('图上测点 2')
  click('调整选中位置')
  pointAt(screen.getByRole('group', { name: '原图测点预览' }))(625, 750)
  expect(screen.queryByRole('group', { name: '编号方向' })).toBeNull()
  click('应用位置')
  await save({ ...plan, locations: [top, { x: .25, y: .625 }, bottom, right] })
  click('查看测点位置')
  expect(button('重新定位')).toBeTruthy()
})

it.each([
  { reason: '同坐标多组', rings: [ring, ring.toReversed()] },
  { reason: '只有近似孔心', rings: [[right, top, bottom, { x: .25000001, y: .5 }]] },
  { reason: '孔组不完整', rings: [[right, top, bottom]] },
  { reason: '本页缺少候选', rings: [] },
])('$reason 时保留手动测点', async ({ rings }) => {
  await open([top, right, bottom, left], 4, rings)
  expect(screen.queryByRole('group', { name: '编号方向' })).toBeNull()
  expect(button('调整选中位置')).toBeTruthy()
  expect(button('应用位置').hasAttribute('disabled')).toBe(true)
})

it('八孔标注所在页只有一组六孔时提示核对视图和页码，仍可手动定位', async () => {
  const point = pointAt(await open(undefined, 8, [six], 'Z-d 8-∅18'))
  expect(screen.getByText('标注为 8 孔，本页仅识别到一组 6 孔。请核对视图和页码。')).toBeTruthy()
  expect(screen.queryByRole('group', { name: '编号方向' })).toBeNull()
  point(500, 250)
  expect(screen.getByText('在原图上点选测点 2 的位置。')).toBeTruthy()
  expect(button('应用位置').hasAttribute('disabled')).toBe(true)
})

it.each([
  { method: 'text', rings: [] },
  { method: 'text', rings: [six, ring] },
  { method: 'cad', rings: [six] },
  { method: 'scan', rings: [six] },
])('多组、无环及其他来源沿用手动核实提示 %#', async ({ method, rings }) => {
  await open(undefined, 8, rings, '8 x Ø18', method)
  expect(screen.getByText('本页未识别到完整的 8 孔组。请核实孔位后按顺序点选。')).toBeTruthy()
})

it('候选孔数不符时手动逐点定位，禁止重复或只提交部分位置，撤销后可重选', async () => {
  const point = pointAt(await open(undefined, 2))
  expect(screen.queryByRole('group', { name: '编号方向' })).toBeNull()
  point(500, 250)
  point(500, 250)
  expect(screen.getByText(/此处已有测点 1/u)).toBeTruthy()
  expect(button('应用位置').hasAttribute('disabled')).toBe(true)
  click('撤销上个')
  point(250, 500)
  point(500, 750)
  click('调整选中位置')
  point(500, 250)
  click('应用位置')
  await save({ ...plan, count: 2, locations: [top, right] })
})

it('放弃重选和取消清除后保留位置，改量具保留点序，改数量先清除旧位置', async () => {
  await open(ring)
  click('清除位置')
  click('继续编辑')
  click('重新定位')
  click('设孔位 1 为首孔')
  click('返回气泡')
  click('放弃修改')
  await screen.findByRole('button', { name: '查看测点位置' })
  click('测点 · 4')
  fireEvent.change(screen.getByLabelText('测点数'), { target: { value: '3' } })
  expect(screen.getByText(/先清除原图位置/u)).toBeTruthy()
  expect(button('应用测点').hasAttribute('disabled')).toBe(true)
  fireEvent.change(screen.getByLabelText('测点数'), { target: { value: '4' } })
  fireEvent.change(screen.getByLabelText('量具'), { target: { value: '内径量表' } })
  click('应用测点')
  await save({ ...plan, locations: ring, instrument: '内径量表' })
})

it('确认清除后仍可沿用已有检验设置，旧点位不再导出', async () => {
  await open(ring)
  click('清除位置')
  click('确认清除')
  await screen.findByRole('button', { name: '定位测点' })
  await save(plan)
  expect(screen.queryByText('08.01')).toBeNull()
})
