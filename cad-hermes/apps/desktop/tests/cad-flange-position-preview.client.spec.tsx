// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it } from 'vitest'
import type { FlangeRecipe } from '../src/cad-flange.ts'
import { flangeDrawingViews } from '../src/cad-flange-manifest.ts'
import { positionStatement } from '../src/cad-flange-position.ts'
import type { InspectionItem, InspectionSheet } from '../src/cad-inspection-contract.ts'
import { FlangeChanges } from '../src/client/cad-flange-changes.tsx'
import { flangeHoleDiff } from '../src/client/cad-flange-hole-diff.ts'
import { FlangeSketch, holesOf } from '../src/client/cad-flange-sketch.tsx'
import { flangeSectionViews } from '../src/client/cad-flange-section-preview.tsx'
import { FlangeWorkspace } from '../src/client/cad-flange-workspace.tsx'
import { choose } from './cad-flange-group-controls.fixture.ts'
import { button, click, first, jobId, recipe, ticketId, workspaceApi } from './cad-flange-workspace.fixture.ts'

const cadDrawing = workspaceApi()
const group = {
  id: 'g7', holeCount: 4, holeDiameter: 8, pitchDiameter: 110, startAngleDegrees: 0, direction: 'clockwise' as const,
}
const bare = { ...recipe, thickness: 24, boreDiameter: 60, additionalGroups: [group] }
const spec = {
  groupId: 'g7', tolerance: 0.1, datums: [{ label: 'A', feature: 'front' as const }, { label: 'B', feature: 'boreAxis' as const }],
}
const part = { ...bare, position: spec }
const statement = 'G7 孔组位置度 Ø0.1 mm · A 基体正面 · B 内孔轴线'
const parent = { ...first, jobId: ticketId, flange: { recipe: bare, drawingId: jobId } }
const current = { ...first, flange: { recipe: part, drawingId: jobId, parentId: ticketId } }
const holes = holesOf(part)
const frame = '[data-entity-id="position-dimension"]'

function characteristic(groupId: string, position = false): InspectionItem {
  const prefix = groupId === 'g1' ? '' : groupId
  const parameter = position ? 'position.tolerance' : 'holeDiameter'
  const id = jobId + '/' + (prefix && prefix + '/') + parameter
  const name = position ? 'G7 孔组位置度' : groupId.toUpperCase() + ' 孔径'
  const positions = holes.filter(hole => (hole.group?.id ?? 'g1') === groupId)
    .map(hole => ({ id: id + '/' + hole.id, instanceId: hole.id, holeId: hole.id, label: hole.label }))
  const nominal = prefix ? 8 : 18
  return {
    id, name, nominal: position ? spec.tolerance : nominal, featureId: (prefix && prefix + '-') + 'holes',
    dimensionId: position ? 'position-dimension' : (prefix && prefix + '-') + 'hole-dimension',
    positions, views: ['端视图'], statement: position ? statement : name + ' ' + String(nominal) + ' mm',
    unit: 'mm', reference: false, designation: null, lowerLimit: null, upperLimit: null,
    review: '待工程复核', toleranceSource: null, readback: null,
    source: { path: 'flange.recipe.' + parameter, original: null, status: '待核对原始要求' },
  }
}

async function openDrawing() {
  cadDrawing.mockResolvedValue({ drawingId: jobId, rating: null })
  render(<FlangeWorkspace api={{ cadDrawing }} sessionId="demo" initial={current} versions={[parent, current]} />)
  click('查看图纸')
  await screen.findByRole('button', { name: 'G7 通孔 2' })
}

it('参数与预览仅在受控组显示位置度', async () => {
  await openDrawing()
  click('G7 通孔 2')
  expect(screen.getByText(statement)).toBeDefined()
  click('通孔 2')
  expect(screen.queryByText(statement)).toBeNull()
  expect(document.querySelector(frame)).toBeNull()
})

async function open() {
  const sheet: InspectionSheet = {
    part: 'flange', versionId: jobId, drawingId: jobId, ruleVersion: 'flange-section/1',
    characteristics: [characteristic('g1'), characteristic('g7'), characteristic('g7', true)],
  }
  await openDrawing()
  click('通孔 2')
  cadDrawing.mockResolvedValueOnce(sheet)
  fireEvent.click(screen.getByRole('tab', { name: '检验特性' }))
  await screen.findByText('G1 孔径 18 mm')
  await choose('检验特性', 'G7 孔组位置度')
}

it('选择位置度联动实际受控组，同组切测点保留特性，切出后移除上组的框和高亮', async () => {
  await open()
  expect(button('G7 通孔 1').getAttribute('aria-pressed')).toBe('true')
  expect(document.querySelectorAll('circle[data-feature-id="g7-holes"][stroke-width="3"]')).toHaveLength(4)
  expect(document.querySelectorAll('circle[data-feature-id="holes"][stroke-width="3"]')).toHaveLength(0)
  expect(document.querySelector(frame)?.getAttribute('stroke')).toContain('business-primary')
  await choose('测点', 'G7 通孔 3')
  expect(button('G7 通孔 3').getAttribute('aria-pressed')).toBe('true')
  expect(document.querySelector('path[data-feature-id="g7-holes"]')).toBeTruthy()
  click('收起详情')
  click('G7 通孔 4')
  expect(screen.getByRole('dialog').getAttribute('data-details')).toBe('true')
  expect(screen.getByText(statement)).toBeDefined()
  expect(screen.getByRole('combobox', { name: '测点' }).textContent).toContain('G7 通孔 4')
  click('通孔 2')
  expect(document.querySelector(frame)).toBeNull()
  expect(screen.queryByText(statement)).toBeNull()
  expect(button('修改孔组')).toBeDefined()
})

it('从检验直接聚焦位置度公差，取消后保留实际受控孔', async () => {
  await open()
  click('G7 通孔 4')
  click('修改位置度')
  const tolerance = screen.getByLabelText('位置度公差带直径 (mm)')
  expect(document.activeElement).toBe(tolerance)
  expect(screen.getByRole('combobox', { name: '编辑孔组' }).textContent).toContain('G7')
  fireEvent.keyDown(tolerance, { key: 'Escape' })
  expect(button('G7 通孔 4').getAttribute('aria-pressed')).toBe('true')
})

it('对比和只看变化保留实际孔，原版没有位置度标注，点击原版对应孔保留检验项', async () => {
  await open()
  click('对比原版')
  expect(screen.getByText('无 → ' + statement)).toBeDefined()
  expect(document.querySelectorAll(frame)).toHaveLength(1)
  click('原版G7 通孔 3')
  expect(button('G7 通孔 3').getAttribute('aria-pressed')).toBe('true')
  expect(button('修改位置度')).toBeDefined()
  click('只看变化')
  expect(screen.queryByRole('button', { name: '通孔 2' })).toBeNull()
  expect(button('原G7 通孔 3 → G7 通孔 3').getAttribute('aria-pressed')).toBe('true')
  expect(button('修改位置度')).toBeDefined()
})

it('组别、格序、公差和删除按图版对比，单纯补原文不改变孔的加工差异', () => {
  const diff = (after: FlangeRecipe) => <FlangeChanges before={part} after={after} added={0} removed={0} />
  const view = render(diff(bare))
  expect(screen.getByText(statement + ' → 无')).toBeDefined()
  for (const position of [{ ...spec, tolerance: 0.025 }, { ...spec, datums: spec.datums.toReversed() }, { ...spec, groupId: 'g1' }]) {
    const after = { ...part, position }
    view.rerender(diff(after))
    expect(screen.getByText(statement + ' → ' + positionStatement(position))).toBeDefined()
    const rows = flangeHoleDiff(part, after, holes, holesOf(after))
    expect(rows.filter(row => row.reasons.includes('位置度'))).toHaveLength(position.groupId === 'g1' ? 8 : 4)
  }
  const source = { ...part, position: { ...spec, original: '原图' } }
  view.rerender(diff(source))
  expect(screen.getByRole('status').textContent).toBe('位置度原注法 无 → 原图')
  expect(flangeHoleDiff(part, source, holes, holes).every(row => row.kind === 'kept')).toBe(true)
})

it('斜向外圆轴线、双字母和长公差在两版共享视口内，按真孔圆引线', () => {
  const position = { ...spec, groupId: 'g1', tolerance: 999999.123456, datums: [{ label: 'AB', feature: 'outerAxis' as const }] }
  const model = { ...bare, startAngleDegrees: 45, position }
  const views = flangeSectionViews(model, bare)
  const drawing = flangeDrawingViews(model)
  const leader = drawing.position.find(item => item.type === 'leader')!
  const view = render(<FlangeSketch recipe={model} holes={holesOf(model)} feature="position"
    selected={leader.targetId} sectionView={views.current} zoom={1} />)
  expect(views.current.viewport).toEqual(views.previous.viewport)
  const svg = view.container.querySelector(frame)?.closest('svg')
  expect(svg?.getAttribute('aria-label')).toBe(positionStatement(position))
  expect(svg?.querySelector('[data-entity-id="position-leader"]')?.getAttribute('data-target-id')).toBe(leader.targetId)
  expect(svg?.querySelector('circle[data-entity-id="' + leader.targetId + '"]')).toBeTruthy()
  expect(svg?.querySelector('[data-entity-id="outer-dimension"]')).toBeTruthy()
  const [x, y, width, height] = svg!.getAttribute('viewBox')!.split(' ').map(Number)
  for (const box of views.current.position!.boxes) {
    expect(box.left).toBeGreaterThan(x!)
    expect(box.right).toBeLessThan(x! + width!)
    expect(-box.top).toBeGreaterThan(y!)
    expect(-box.bottom).toBeLessThan(y! + height!)
  }
  view.rerender(<FlangeSketch recipe={model} holes={[]} selected="" sectionView={views.current} zoom={1} />)
  expect(view.container.querySelector(frame)).toBeNull()
  expect(view.container.querySelector('[data-entity-id="position-leader"]')).toBeNull()
})
