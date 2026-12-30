// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import { expect, it } from 'vitest'
import type { FlangeRecipe } from '../src/cad-flange.ts'
import { FlangeWorkspace } from '../src/client/cad-flange-workspace.tsx'
import { button, click, first, jobId, recipe, workspaceApi } from './cad-flange-workspace.fixture.ts'

const cadDrawing = workspaceApi()
const nextId = 'c8252fc0-8145-4977-966e-f4f599ccfc0e'
const eight = { ...recipe, holeCount: 8 }

async function compare(before: FlangeRecipe, after: FlangeRecipe) {
  const parent = { ...first, flange: { drawingId: jobId, recipe: before } }
  const child = { ...first, jobId: nextId, flange: { drawingId: jobId, parentId: jobId, recipe: after } }
  cadDrawing.mockResolvedValue({ drawingId: nextId, rating: null })
  render(<FlangeWorkspace api={{ cadDrawing }} sessionId="demo" initial={child} versions={[parent, child]} />)
  click('查看图纸')
  await screen.findByRole('button', { name: '对比原版' })
  click('对比原版')
}

function pressed(name: string, active = true) {
  expect(button(name).getAttribute('aria-pressed')).toBe(String(active))
}

function absent(name: string | RegExp) {
  expect(screen.queryAllByRole('button', { name })).toHaveLength(0)
}

const mappings = /^(原通孔 \d+ → 通孔|新增 通孔|移除 原通孔) \d+$/u

it('分度圆改版时原图和新版分别定位到自己的分度圆，退出对比后清除', async () => {
  await compare(recipe, { ...recipe, pitchDiameter: 160 })
  const rings = () => Array.from(document.querySelectorAll('.halv-flange-views circle[data-feature-id="pitch"][stroke-width="3"]'),
    circle => Number(circle.getAttribute('r')))
  expect(rings()).toEqual([75, 80])
  click('退出对比')
  expect(rings()).toEqual([])
})

it('四孔改八孔时双图联动，翻页后跟随选孔，退出对比恢复完整新版', async () => {
  await compare(recipe, eight)
  pressed('只看变化', false)
  expect(screen.getAllByRole('button', { name: mappings })).toHaveLength(4)
  absent('新增 通孔 8')
  click('原通孔 2 → 通孔 3')
  pressed('原版通孔 2')
  pressed('通孔 3')
  pressed('原通孔 2 → 通孔 3')

  click('下一页')
  absent('原通孔 2 → 通孔 3')
  click('新增 通孔 8')
  pressed('通孔 8')
  pressed('原版通孔 2', false)
  click('上一页')
  click('通孔 7')
  pressed('原通孔 4 → 通孔 7')
  pressed('原版通孔 4')

  click('只看变化')
  pressed('只看变化')
  absent('下一页')
  absent(/^原版通孔 /u)
  absent('通孔 7')
  expect(screen.getAllByRole('button', { name: mappings }).map(row => row.textContent))
    .toEqual(['新增 通孔 2', '新增 通孔 4', '新增 通孔 6', '新增 通孔 8'])
  click('新增 通孔 6')
  pressed('通孔 6')
  click('退出对比')
  absent('只看变化')
  absent(mappings)
  expect(screen.getAllByRole('button', { name: /^通孔 \d+$/u })).toHaveLength(8)
  click('对比原版')
  pressed('只看变化', false)
  expect(screen.getAllByRole('button', { name: /^原版通孔 \d+$/u })).toHaveLength(4)
})

it('八孔改四孔时只定位原版移除孔，隐藏新版反馈此孔入口', async () => {
  await compare(eight, recipe)
  await screen.findByRole('button', { name: '反馈此孔' })
  click('只看变化')
  absent(/^通孔 \d+$/u)
  absent('原版通孔 3')
  expect(screen.getAllByRole('button', { name: mappings }).map(row => row.textContent))
    .toEqual(['移除 原通孔 2', '移除 原通孔 4', '移除 原通孔 6', '移除 原通孔 8'])
  click('移除 原通孔 6')
  pressed('原版通孔 6')
  pressed('移除 原通孔 6')
  absent('反馈此孔')
  click('只看变化')
  pressed('通孔 1', false)
  click('通孔 2')
  pressed('原版通孔 3')
  pressed('原通孔 3 → 通孔 2')
  await screen.findByRole('button', { name: '反馈此孔' })
})

it('反向编号时点击原版孔按几何位置选中新版孔及映射行', async () => {
  await compare(recipe, { ...recipe, direction: 'clockwise' })
  click('原版通孔 2')
  pressed('原版通孔 2')
  pressed('通孔 4')
  pressed('通孔 2', false)
  pressed('原通孔 2 → 通孔 4')
})

it('仅 RF 高度变化时保留密封面差异，筛选后孔位列表为空', async () => {
  const raisedFace = { face: 'front' as const, diameter: 125, height: 4 }
  const before = { ...recipe, thickness: 24, raisedFace }
  await compare(before, { ...before, raisedFace: { ...raisedFace, height: 3 } })
  expect(screen.getAllByRole('button', { name: mappings })).toHaveLength(4)
  click('只看变化')
  expect(screen.getByText('凸台高度 4 → 3 mm')).toBeDefined()
  expect(screen.getByText('暂无孔位变化')).toBeDefined()
  absent(mappings)
  absent(/^(原版)?通孔 \d+$/u)
  absent('下一页')
  click('只看变化')
  expect(screen.getAllByRole('button', { name: mappings })).toHaveLength(4)
})
