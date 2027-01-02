// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect, it } from 'vitest'
import type { SourceMark } from '../src/cad-source-balloon-contract.ts'
import { SourceBalloonWorkspace } from '../src/client/cad-source-balloon-workspace.tsx'
import { positionGroupForMark, type PositionGroup } from '../src/client/cad-source-location-state.ts'
import { button, click, workspaceApi } from './cad-flange-workspace.fixture.ts'
import './cad-menu-animation.fixture.ts'

const cadDrawing = workspaceApi()
const upload = { name: '位置度.dwg', id: 'sha256:' + 'a'.repeat(64) }
const right = { x: .75, y: .5 }
const left = { x: .25, y: .5 }
const top = { x: .5, y: .25 }
const bottom = { x: .5, y: .75 }
const four = { x: .1, y: .8, text: '位置度 Ø0.1 A B', group: 'G1', holes: [right, top, bottom, left] }
const pair = { x: .2, y: .7, text: '位置度 Ø0.05 A B C', group: 'G3', holes: [left, right] }
const other = four.holes.map(({ x, y }) => ({ x: x / 2, y: y / 2 }))
const plan = { name: '位置度', point: 'G3 孔', count: 2, unit: 'mm' } as const

function mark({ x, y, text }: PositionGroup): SourceMark {
  return { serial: 8, x, y, text, original: text, checked: false }
}

async function open(current: SourceMark, positionGroups = [four, pair]) {
  cadDrawing.mockResolvedValueOnce({
    image: { width: 1000, height: 1000, data: 'iVBORw0KGgoAAA==' },
    method: 'cad', pages: 1, page: 1, revision: 3, incomplete: false,
    marks: [current], positionGroups, holeRings: [other],
  })
  render(<SourceBalloonWorkspace sessionId="position" api={{ cadDrawing }} upload={upload} choices={[]} />)
  click('生成气泡图')
  await screen.findByText('尺寸清单 · 1')
}

async function choose(label: string, name: string) {
  fireEvent.click(screen.getByRole('combobox', { name: label }))
  const option = await screen.findByRole('option', { name })
  if (label === '定位方式') expect(screen.getAllByRole('option')).toHaveLength(2)
  fireEvent.pointerEnter(option, { pointerType: 'mouse' })
  fireEvent.pointerDown(option, { pointerType: 'mouse', button: 0 })
  fireEvent.click(option, { detail: 1 })
}

it('只关联未合并的原读数，按框的原点和原文逐字唯一匹配', () => {
  const original = mark(pair)
  const moved = { ...original, center: { x: .8, y: .6 } }
  expect(positionGroupForMark(moved, [{ ...four, text: pair.text }, pair])).toBe(pair)
  expect(positionGroupForMark(original, undefined)).toBeUndefined()
  expect(positionGroupForMark(original, [pair, { ...pair, group: 'G1' }])).toBeUndefined()
  for (const patch of [
    { x: .20000001 }, { y: .70000001 }, { original: null }, { original: four.text },
    { text: pair.text + ' ' }, { references: [{ ...original, serial: 9 }] },
  ]) {
    expect(positionGroupForMark({ ...original, ...patch }, [pair])).toBeUndefined()
  }
  for (const text of ['位置度 Ø0.050 A B C', '位置度 Ø0.05 A C B']) {
    expect(positionGroupForMark(original, [{ ...pair, text }])).toBeUndefined()
  }
  const invalid = { ...pair, text: '位置度 Ø0.05 A A' }
  expect(positionGroupForMark(mark(invalid), [invalid])).toBeUndefined()
})

it.each([four, pair])('$group 预填原组孔数和测点名称，选单位并复核后才能定位', async (group) => {
  await open(mark(group))
  click('设置测点')
  expect(screen.getByText(/原图匹配/u).textContent).toContain(group.group + ' · ' + group.holes.length + ' 孔')
  expect(screen.getByLabelText('检验特性')).toHaveProperty('value', '位置度')
  expect(screen.getByLabelText('测点名称')).toHaveProperty('value', group.group + ' 孔')
  expect(screen.getByLabelText('测点数')).toHaveProperty('value', String(group.holes.length))
  for (const label of ['下限尺寸', '上限尺寸', '公差依据']) expect(screen.getByLabelText(label)).toHaveProperty('value', '')
  expect(button('核对读数并应用')).toHaveProperty('disabled', true)
  expect(screen.getByText('请选择图纸单位。')).toBeTruthy()
  await choose('单位', 'mm')
  click('核对读数并应用')
  fireEvent.click(await screen.findByRole('button', { name: '定位测点' }))
  const method = screen.getByRole('combobox', { name: '定位方式' })
  expect(method.textContent).toContain('候选孔组 ' + group.group)
  expect(screen.getAllByRole('button', { name: /为首孔$/u })).toHaveLength(group.holes.length)
  expect(button('应用位置')).toHaveProperty('disabled', true)
  expect(cadDrawing).toHaveBeenCalledTimes(1)
}, 15000)

it('G3 对径两孔按所选首孔保存，重开保留孔组和首孔，不显示方向', async () => {
  const current = { ...mark(pair), checked: true, inspection: plan }
  await open(current)
  click('定位测点')
  expect(screen.queryByRole('group', { name: '编号方向' })).toBeNull()
  click('设孔位 2 为首孔')
  expect(button('图上测点 1').getAttribute('transform')).toContain('translate(750 500)')
  click('应用位置')
  await waitFor(() => { expect(screen.queryByRole('group', { name: '原图测点预览' })).toBeNull() })
  const marks = [{ ...current, inspection: { ...plan, locations: [right, left] } }]
  cadDrawing.mockResolvedValueOnce({ revision: 4, marks })
  click('保存草稿')
  await screen.findByText('草稿已保存')
  expect(cadDrawing.mock.lastCall?.[0]).toMatchObject({ action: 'source-balloon-save', marks })
  click('查看测点位置')
  expect(screen.getByText('G3 · 2 孔')).toBeTruthy()
  expect(screen.queryByRole('group', { name: '编号方向' })).toBeNull()
  expect(button('图上测点 1').getAttribute('transform')).toContain('translate(750 500)')
  expect(button('应用位置')).toHaveProperty('disabled', true)
  click('重选首孔')
  click('设孔位 1 为首孔')
  expect(button('图上测点 1').getAttribute('transform')).toContain('translate(250 500)')
}, 15000)

it('G1 恢复逆时针，排除同孔数的其他孔组，仍可手动点选', async () => {
  const inspection = { ...plan, count: 4, point: '自定孔位', locations: [top, left, bottom, right] }
  await open({ ...mark(four), checked: true, inspection }, [{ ...four, x: .6, group: 'G2', holes: other }, four])
  click('查看测点位置')
  expect(screen.getByText('G1 · 4 孔')).toBeTruthy()
  expect(button('逆时针').getAttribute('aria-pressed')).toBe('true')
  expect(button('自定孔位 1 P1-08-01')).toBeTruthy()
  click('重选首孔')
  expect(button('设孔位 1 为首孔').getAttribute('transform')).toContain('translate(750 500)')
  await choose('定位方式', '手动点选')
  expect(screen.queryByRole('button', { name: /为首孔$/u })).toBeNull()
  expect(screen.queryByRole('group', { name: '编号方向' })).toBeNull()
  expect(screen.getByText(/在原图上点选测点 1/u)).toBeTruthy()
})

it('人工修改的名称、数量和单位优先，数量不符时不借用整页同孔数候选', async () => {
  const inspection = { ...plan, point: '复核点', count: 4, unit: 'μm' } as const
  await open({ ...mark(pair), checked: true, inspection })
  click('测点 · 4')
  expect(screen.getByLabelText('测点名称')).toHaveProperty('value', '复核点')
  expect(screen.getByLabelText('测点数')).toHaveProperty('value', '4')
  expect(screen.getByRole('combobox', { name: '单位' }).textContent).toContain('μm')
  click('取消')
  fireEvent.click(await screen.findByRole('button', { name: '定位测点' }))
  expect(screen.queryByRole('combobox', { name: '定位方式' })).toBeNull()
  expect(screen.getByText(/在原图上点选测点 1/u)).toBeTruthy()
})
