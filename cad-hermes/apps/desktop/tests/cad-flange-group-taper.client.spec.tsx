// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect, it } from 'vitest'
import { flangeInstanceId, type FlangeHoleGroup, type FlangeRecipe } from '../src/cad-flange.ts'
import type { InspectionItem, InspectionSheet } from '../src/cad-inspection-contract.ts'
import { FlangeChanges } from '../src/client/cad-flange-changes.tsx'
import { FlangeEdit } from '../src/client/cad-flange-edit.tsx'
import { FlangeSectionPreview } from '../src/client/cad-flange-section-preview.tsx'
import { FlangeWorkspace } from '../src/client/cad-flange-workspace.tsx'
import { blocked, choose, fill } from './cad-flange-group-controls.fixture.ts'
import { button, click, first, jobId, recipe, workspaceApi } from './cad-flange-workspace.fixture.ts'

const cadDrawing = workspaceApi()
const props = { api: { cadDrawing }, sessionId: 'group-taper', jobId }
const base = { ...recipe, boreDiameter: 60, thickness: 20, holeDiameter: 12, pitchDiameter: 160 }
const through: FlangeHoleGroup = {
  id: 'g2', holeCount: 6, holeDiameter: 8, pitchDiameter: 110, startAngleDegrees: 2, direction: 'clockwise',
}
const pin = { face: 'front', datum: 'small', ratio: 20, specification: '按图' } satisfies NonNullable<FlangeRecipe['taperPin']>
const front = { ...through, taperPin: pin }
const rear = { ...through, taperPin: { ...pin, face: 'back' as const, ratio: 10 } }
const ratio = '锥度 1:N 中的 N'
const firstHole = 'g2-hole-0-of-1'
const firstLarge = 'g2-taper-pin-hole-0-of-1'

function entity(id: string) {
  const element = document.querySelector('[data-entity-id="' + id + '"]')
  if (!element) throw new Error('缺少图元 ' + id)
  return element
}

function edit(...additionalGroups: FlangeHoleGroup[]) {
  render(<FlangeEdit {...props} recipe={{ ...base, additionalGroups }} initialGroupId="g2" />)
  click('修改孔组')
}

async function submit(additionalGroups: FlangeHoleGroup[], thickness?: number) {
  click('生成新版')
  await screen.findByRole('button', { name: '修改孔组' })
  const requestId: unknown = expect.any(String)
  expect(cadDrawing).toHaveBeenCalledExactlyOnceWith({
    action: 'flange-revise', sessionId: props.sessionId, jobId, requestId, holeCount: 4,
    additionalGroups, ...(thickness && { thickness }),
  })
}

it('G2 沉孔改锥销孔，切组校验未完成输入并保留 G7 原注法', async () => {
  const inner = { ...through, id: 'g7', pitchDiameter: 80, startAngleDegrees: 0, holeDiameter: 6,
    taperPin: { ...pin, datum: 'large' as const, original: '大端基准 Ø6' } }
  edit({ ...through, counterbore: { face: 'back', diameter: 16, depth: 5 } }, inner)
  await choose('孔组类型', '锥销孔')
  expect(screen.getByText('改为锥销孔将取消原沉孔。')).toBeDefined()
  blocked('G2 · 请选择锥销孔大端加工面')
  await choose('大端加工面', '正面')
  blocked('请选择标称孔径对应的基准端')
  await choose('标称径基准', '小端')
  fill(ratio, '0')
  await choose('编辑孔组', 'G7')
  blocked('G2 · 锥度 1:N 的 N 须为正数')
  expect(screen.getByLabelText(ratio)).toHaveProperty('value', '20')
  await choose('编辑孔组', 'G2')
  expect(screen.getByLabelText(ratio)).toHaveProperty('value', '0')
  fill(ratio, '20')
  blocked('引用规格')
  fireEvent.change(screen.getByLabelText('引用规格'), { target: { value: ' 按图 ' } })
  expect(screen.getByText('小端 Ø8 mm · 大端 Ø9 mm')).toBeDefined()
  expect(entity('g2-taper-pin-note').textContent).toBe('G2  6×锥销孔 正面大端 小端基准 Ø8 锥度1:20 规格按图')
  click('改图预览 · 端视图')
  expect(entity(firstLarge).getAttribute('r')).toBe('4.5')
  expect(entity(firstLarge).getAttribute('data-layer')).toBe('TAPER_EXTRA')
  expect(entity(firstLarge).hasAttribute('stroke-dasharray')).toBe(false)
  expect(entity(firstHole).getAttribute('r')).toBe('4')
  await submit([front, inner])
})

it('G2 单独改变锥度可生成，还原后禁用，改背面大端后提交完整孔组', async () => {
  edit(front)
  expect(screen.getByLabelText('引用规格')).toHaveProperty('value', '按图')
  fill(ratio, '10')
  expect(button('生成新版')).toHaveProperty('disabled', false)
  fill(ratio, '20')
  expect(button('生成新版')).toHaveProperty('disabled', true)
  await choose('大端加工面', '背面')
  fill(ratio, '10')
  expect(screen.getByText('小端 Ø8 mm · 大端 Ø10 mm')).toBeDefined()
  expect(entity('g2-taper-pin-note').textContent).toContain('背面大端 小端基准 Ø8 锥度1:10')
  await submit([rear])
})

it('G2 小端未相交而大端碰到主组时禁止提交', () => {
  edit(front)
  fill('首孔角度 (°)', '0')
  fill('分度圆直径 (mm)', '139.5')
  blocked('重叠或相切')
  fill('分度圆直径 (mm)', '138')
  expect(button('生成新版')).toHaveProperty('disabled', false)
})

it('大端基准按主组修改的净厚反算并拦截非正小端，改通孔清除锥销孔', async () => {
  edit(front)
  await choose('标称径基准', '大端')
  fill(ratio, '4')
  await choose('编辑孔组', '主孔组')
  fill('法兰厚度 (mm)', '32')
  blocked('G2 · 锥销孔小端直径须大于 0')
  fill('法兰厚度 (mm)', '24')
  await choose('编辑孔组', 'G2')
  expect(screen.getByText('小端 Ø2 mm · 大端 Ø8 mm')).toBeDefined()
  await choose('孔组类型', '通孔')
  await submit([through], 24)
})

it('逐组对比加工面、锥度、标称基准、规格及净厚引起的派生尺寸变化', () => {
  const before = { ...base, additionalGroups: [front] }
  const changes = (after: FlangeRecipe) => <FlangeChanges before={before} after={after} added={0} removed={0} />
  const view = render(changes({ ...base, additionalGroups: [rear] }))
  for (const line of ['G2 · 大端加工面 正面 → 背面', 'G2 · 锥度 1:20 → 1:10',
    'G2 · 小端 Ø8 mm · 大端 Ø9 mm → 小端 Ø8 mm · 大端 Ø10 mm']) expect(screen.getByText(line)).toBeDefined()
  view.rerender(changes({ ...before, thickness: 24 }))
  expect(screen.getByText('G2 · 小端 Ø8 mm · 大端 Ø9 mm → 小端 Ø8 mm · 大端 Ø9.2 mm')).toBeDefined()
  view.rerender(changes({ ...base, additionalGroups: [{ ...front, taperPin: { ...pin, datum: 'large', specification: 'A' } }] }))
  expect(screen.getByText('G2 · 标称径基准 小端 → 大端')).toBeDefined()
  expect(screen.getByText('G2 · 引用规格 按图 → A')).toBeDefined()
  view.rerender(changes({ ...base, additionalGroups: [through] }))
  expect(screen.getByRole('status').textContent).toContain('G2 · 孔组类型 锥销孔')
})

it.each(['small', 'large'] as const)('G2 背面大端、%s 基准，两端共用孔位，换孔保持选中的检验端', async (datum) => {
  const holeDiameter = datum === 'small' ? 8 : 10
  const group = { ...rear, holeDiameter, taperPin: { ...rear.taperPin, datum, original: 'G2 原注' } }
  const current = { ...first, flange: { drawingId: jobId, recipe: { ...base, additionalGroups: [group] } } }
  const otherDiameter = datum === 'small' ? 10 : 8
  const characteristics = [
    { key: 'hole', field: 'holeDiameter', nominal: holeDiameter },
    { key: 'taper-other', field: 'taperPin.otherDiameter', nominal: otherDiameter },
    { key: 'pitch', field: 'pitchDiameter', nominal: 110 },
  ].map(({ key, field, nominal }): InspectionItem => {
    const id = jobId + '/g2/' + field
    const end = nominal === 8 ? '小端' : '大端'
    const name = key === 'pitch' ? 'G2 分度圆直径' : 'G2 锥销孔' + end + '直径'
    const statement = key === 'pitch' ? 'G2 分度圆 Ø110' :
      `G2 6×锥销孔 背面大端 1:10 按图 ${end}${key === 'hole' ? '基准' : ''} Ø${nominal} mm`
    const positions = Array.from({ length: 6 }, (_, index) => {
      const holeId = 'g2-' + flangeInstanceId(index, 6)
      return { id: id + '/' + holeId, instanceId: holeId, holeId, label: 'G2 锥销孔 ' + String(index + 1) }
    })
    return {
      id, nominal, name, statement, featureId: 'g2-holes', dimensionId: 'g2-' + key + '-dimension',
      positions: key === 'pitch' ? [{ id: id + '/group', instanceId: null, label: '孔组' }] : positions,
      reference: false, unit: 'mm', designation: null, lowerLimit: null, upperLimit: null, review: '待核',
      source: { path: 'flange.recipe.additionalGroups.0.' + field, original: null, status: '待核' },
      toleranceSource: null, views: ['端视图'], readback: null,
    }
  })
  const sheet: InspectionSheet = { part: 'flange', versionId: jobId, drawingId: jobId, ruleVersion: '1', characteristics }
  cadDrawing.mockImplementation(async (input) => {
    if (input && typeof input === 'object' && 'action' in input && input.action === 'inspection-read') return sheet
    return { drawingId: jobId, rating: null }
  })
  render(<FlangeWorkspace {...props} versions={[current]} initial={current} />)
  click('查看图纸')
  fireEvent.click(await screen.findByRole('button', { name: 'G2 锥销孔 1' }))
  expect(button('G2 锥销孔 1').style.width).toBe('5%')
  expect(screen.getByText('小端 Ø8 mm · 大端 Ø10 mm')).toBeDefined()
  expect(screen.getByText('G2 原注')).toBeDefined()
  expect(entity(firstHole).getAttribute('data-layer')).toBe('HOLES_EXTRA')
  expect(entity(firstHole).getAttribute('r')).toBe('4')
  expect(entity(firstHole).hasAttribute('stroke-dasharray')).toBe(false)
  expect(entity(firstLarge).getAttribute('r')).toBe('5')
  expect(entity(firstLarge).getAttribute('data-layer')).toBe('TAPER_REAR')
  expect(entity(firstLarge).getAttribute('stroke-dasharray')).toBe('4 2')
  expect(entity(firstLarge).getAttribute('data-hole-id')).toBe(firstHole)
  expect(document.querySelectorAll('circle[data-feature-id="g2-holes"][data-hole-id="g2-hole-0-of-1"]')).toHaveLength(2)
  expect(entity('g2-hole-dimension').textContent).toBe('Ø' + String(holeDiameter))
  expect(entity('g2-taper-other-dimension').textContent).toBe(datum === 'small' ? 'Ø10' : 'Ø8')
  expect(entity('g2-detail-left-section').getAttribute('points')).toMatch(/^-15 (\S+) -4 \1 -5 (\S+) -15 \2$/u)
  expect(entity('g2-detail-right-section').getAttribute('points')).toMatch(/^15 (\S+) 5 \1 4 (\S+) 15 \2$/u)
  expect(entity('g2-detail-axis')).toBeDefined()
  fireEvent.click(screen.getByRole('tab', { name: '检验特性' }))
  const active = () => document.querySelector('circle[stroke-width="3"]')?.getAttribute('data-entity-id')
  await waitFor(() => { expect(active()).toBe(datum === 'small' ? firstHole : firstLarge) })
  click('下一项')
  await waitFor(() => { expect(active()).toBe(datum === 'small' ? firstLarge : firstHole) })
  expect(document.querySelectorAll('path[data-feature-id="g2-holes"]')).toHaveLength(2)
  click('G2 锥销孔 2')
  expect(active()).toBe(datum === 'small' ? 'g2-taper-pin-hole-1-of-6' : 'g2-hole-1-of-6')
  expect(screen.getByRole('combobox', { name: '测点' }).textContent).toContain('G2 锥销孔 2')
  expect(document.querySelectorAll('path[data-feature-id="g2-holes"]')).toHaveLength(1)
  click('下一项')
  expect(active()).toBe('g2-pitch-circle')
  fireEvent.click(screen.getByRole('tab', { name: '图纸参数' }))
  click('通孔 1')
  expect(screen.queryByText('小端 Ø8 mm · 大端 Ø10 mm')).toBeNull()
})

it('A-A 偏切高亮覆盖两侧曲线，只擦过大端时仅描出该侧凹口', () => {
  const section = (startAngleDegrees: number) => <FlangeSectionPreview feature="g2-taper-other" holeId={firstHole}
    recipe={{ ...base, additionalGroups: [{ ...rear, startAngleDegrees }] }} />
  const view = render(section(2))
  const edge = () => view.container.querySelector('path[data-feature-id="g2-holes"]')?.getAttribute('d')
  expect(edge()?.match(/M/gu)).toHaveLength(2)
  expect(edge()?.match(/L/gu)?.length).toBeGreaterThan(2)
  view.rerender(section(4.8))
  expect(edge()?.match(/M/gu)).toHaveLength(1)
  view.rerender(section(10))
  expect(edge()).toBeUndefined()
})
