// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { FlangeRecipe } from '../src/cad-flange.ts'
import type { InspectionItem, InspectionSheet } from '../src/cad-inspection-contract.ts'
import { FlangeEdit } from '../src/client/cad-flange-edit.tsx'
import { FlangeChanges } from '../src/client/cad-flange-sketch.tsx'
import { FlangeWorkspace } from '../src/client/cad-flange-workspace.tsx'
import { button, click, first, jobId, recipe, workspaceApi } from './cad-flange-workspace.fixture.ts'

const cadDrawing = workspaceApi()
const props = { api: { cadDrawing }, sessionId: 'taper', jobId }
const requestId: unknown = expect.any(String)
const request = { action: 'flange-revise', sessionId: props.sessionId, jobId, holeCount: 2, requestId }
const base = { ...recipe, outerDiameter: 100, boreDiameter: 40, pitchDiameter: 75, thickness: 16, holeDiameter: 3, holeCount: 2 }
const pin = { face: 'front', datum: 'small', ratio: 50, specification: '按图' } satisfies NonNullable<FlangeRecipe['taperPin']>
const part = { ...base, taperPin: { ...pin, original: '小端基准 Ø3，锥度1:50' } }
const needsAnimate = !('animate' in Element.prototype)

beforeEach(() => {
  if (needsAnimate) Object.defineProperty(Element.prototype, 'animate', { configurable: true, value() {
    const animation = {
      onfinish: null as (() => void) | null, playState: 'finished', finished: Promise.resolve(),
      cancel() { animation.onfinish = null },
      finish() { animation.onfinish?.() },
    }
    queueMicrotask(() => { animation.finish() })
    return animation
  } })
})
afterEach(() => {
  if (needsAnimate) Reflect.deleteProperty(Element.prototype, 'animate')
})

async function choose(name: string, value: string) {
  const trigger = screen.getByRole('combobox', { name })
  act(() => { trigger.focus() })
  fireEvent.click(trigger)
  const option = await screen.findByRole('option', { name: value })
  fireEvent.pointerEnter(option, { pointerType: 'mouse' })
  fireEvent.pointerDown(option, { pointerType: 'mouse', button: 0 })
  fireEvent.click(option, { detail: 1 })
  await waitFor(() => {
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(trigger.textContent).toContain(value)
    expect(screen.queryByRole('listbox')).toBeNull()
  })
}

function fill(label: string, value: string) {
  const role = label === '引用规格' ? 'textbox' : 'spinbutton'
  fireEvent.change(screen.getByRole(role, { name: label }), { target: { value } })
}

function blocked(reason: string) {
  expect(button('生成新版')).toHaveProperty('disabled', true)
  expect(screen.getByRole('alert').textContent).toContain(reason)
}

const previousGroups = {
  blindHole: { face: 'front', depth: 8, tipDepth: 0 },
  counterbore: { face: 'back', diameter: 6, depth: 3 },
  countersink: { face: 'front', diameter: 6, angleDegrees: 90 },
} satisfies Required<Pick<FlangeRecipe, 'blindHole' | 'counterbore' | 'countersink'>>

it.each(['blindHole', 'counterbore', 'countersink'] as const)('从 %s 改锥销孔须指定加工面、基准、锥度与规格，同时移除原工艺', async (type) => {
  render(<FlangeEdit {...props} recipe={{ ...base, [type]: previousGroups[type] }} />)
  click('修改孔组')
  await choose('孔组类型', '锥销孔')
  expect(screen.queryByLabelText('沉孔加工面')).toBeNull()
  blocked('请选择锥销孔大端加工面')
  await choose('大端加工面', '正面')
  blocked('请选择标称孔径对应的基准端')
  await choose('标称径基准', '小端')
  for (const ratio of ['', '0', '-1']) {
    fill('锥度 1:N 中的 N', ratio)
    blocked('N 须为正数')
  }
  fill('锥度 1:N 中的 N', '50')
  for (const spec of ['', '   ', '图'.repeat(41)]) {
    fill('引用规格', spec)
    blocked('引用规格，最多 40 个字符')
  }
  fill('引用规格', '按图')
  expect(screen.getByText('小端 Ø3 mm · 大端 Ø3.32 mm')).toBeDefined()
  click('改图预览 · 端视图')
  const preview = screen.getByRole('img', { name: '改图预览 · 端视图' })
  const ids = Array.from(preview.querySelectorAll('circle[data-entity-id]'), circle => circle.getAttribute('data-entity-id'))
  expect(ids.sort()).toEqual(['hole-0-of-1', 'hole-1-of-2', 'pitch-circle', 'taper-pin-hole-0-of-1', 'taper-pin-hole-1-of-2'])
  expect(preview.querySelector('[data-entity-id="pitch-circle"]')?.getAttribute('r')).toBe('37.5')
  const large = preview.querySelector('[data-entity-id="taper-pin-hole-0-of-1"]')
  expect(Number(large?.getAttribute('r'))).toBeCloseTo(1.66, 10)
  expect(large?.getAttribute('stroke-dasharray')).toBeNull()
  expect(preview.querySelector('[data-entity-id="hole-0-of-1"]')?.getAttribute('r')).toBe('1.5')
  click('生成新版')
  await screen.findByRole('button', { name: '修改孔组' })
  expect(cadDrawing).toHaveBeenCalledExactlyOnceWith({ ...request, [type]: null, taperPin: pin })
})

it('大端基准要求小端大于零，端视图必须补充净厚才能生成', async () => {
  render(<FlangeEdit {...props} recipe={{ ...base, thickness: undefined }} />)
  click('修改孔组')
  await choose('孔组类型', '锥销孔')
  await choose('大端加工面', '背面')
  await choose('标称径基准', '大端')
  fill('锥度 1:N 中的 N', '5')
  fill('引用规格', '按图')
  blocked('基体净厚')
  fill('基体净厚 (mm)', '16')
  blocked('小端直径须大于 0')
  fill('锥度 1:N 中的 N', '50')
  expect(screen.getByText('小端 Ø2.68 mm · 大端 Ø3 mm')).toBeDefined()
  expect(button('生成新版')).toHaveProperty('disabled', false)
})

it('修改净厚时继承原注法，改通孔明确移除锥销孔', async () => {
  render(<FlangeEdit {...props} recipe={part} />)
  click('修改孔组')
  fill('基体净厚 (mm)', '20')
  expect(screen.getByText('小端 Ø3 mm · 大端 Ø3.4 mm')).toBeDefined()
  click('生成新版')
  await screen.findByRole('button', { name: '修改孔组' })
  expect(cadDrawing).toHaveBeenCalledExactlyOnceWith({ ...request, thickness: 20 })
  click('修改孔组')
  await choose('孔组类型', '通孔')
  click('生成新版')
  await screen.findByRole('button', { name: '修改孔组' })
  expect(cadDrawing).toHaveBeenLastCalledWith({ ...request, taperPin: null })
})

it('对比大端位置、标称径截面、锥度、规格、派生孔径', () => {
  const after: FlangeRecipe = { ...base, taperPin: { face: 'back', datum: 'large', ratio: 40, specification: '图 A' } }
  render(<FlangeChanges before={part} after={after} added={0} removed={0} />)
  for (const line of ['大端加工面 正面 → 背面', '标称径基准 小端 → 大端', '锥度 1:50 → 1:40', '引用规格 按图 → 图 A',
    '小端 Ø3 mm · 大端 Ø3.32 mm → 小端 Ø2.6 mm · 大端 Ø3 mm']) {
    expect(screen.getByText(line)).toBeDefined()
  }
})

it.each(['small', 'large'] as const)('背面大端，基准 %s，切换另一端后换孔仍定位该端及选中孔的两条斜壁', async (datum) => {
  const rear: FlangeRecipe = { ...base, taperPin: { ...pin, face: 'back', datum } }
  const initial = { ...first, flange: { drawingId: jobId, recipe: rear } }
  const ids = ['hole-0-of-1', 'hole-1-of-2'] as const
  const characteristics = ['hole', 'taper-other', 'pitch'].map((id): InspectionItem => ({
    id, dimensionId: id + '-dimension', featureId: 'holes', statement: id, name: id,
    nominal: id === 'pitch' ? 75 : id === 'hole' ? 3 : datum === 'small' ? 3.32 : 2.68,
    reference: false, unit: 'mm', designation: null, lowerLimit: null, upperLimit: null, review: '待核',
    source: { path: id, original: null, status: '待核' }, toleranceSource: null, views: ['A-A'], readback: null,
    positions: id === 'pitch' ? [{ id: 'pitch/group', instanceId: null, label: '整组' }]
      : ids.map((holeId, i) => ({ holeId, instanceId: holeId, id: id + '/' + holeId, label: '孔 ' + String(i + 1) })),
  }))
  const sheet: InspectionSheet = { versionId: jobId, drawingId: jobId, part: 'flange', ruleVersion: '1', characteristics }
  cadDrawing.mockImplementation(async (input) => {
    if (input && typeof input === 'object' && 'action' in input && input.action === 'inspection-read') return sheet
    return { drawingId: jobId, rating: null }
  })
  render(<FlangeWorkspace {...props} versions={[initial]} initial={initial} />)
  click('查看图纸')
  await screen.findByText('法兰端视图与 A-A 全剖')
  function ring(index: 0 | 1, large: boolean) {
    const id = (large ? 'taper-pin-' : '') + ids[index]
    const circle = document.querySelector('circle[data-entity-id="' + id + '"]')
    if (!circle) throw new Error('缺少端视圆 ' + id)
    return circle
  }
  expect(ring(0, true).getAttribute('stroke-dasharray')).toBe('4 2')
  expect(ring(0, false).getAttribute('stroke-dasharray')).toBeNull()
  fireEvent.click(screen.getByRole('tab', { name: '检验特性' }))
  await waitFor(() => { expect(ring(0, datum === 'large').getAttribute('stroke-width')).toBe('3') })
  click('下一项')
  await waitFor(() => { expect(ring(0, datum === 'small').getAttribute('stroke-width')).toBe('3') })
  click('锥销孔 2')
  await waitFor(() => { expect(ring(1, datum === 'small').getAttribute('stroke-width')).toBe('3') })
  const path = screen.getByRole('img', { name: 'A-A 全剖' }).querySelector('path[data-feature-id="holes"]')?.getAttribute('d')
  if (!path) throw new Error('缺少选中锥销孔的剖面高亮')
  expect(path.match(/M-/gu)).toHaveLength(2)
  expect(path.match(/L-/gu)).toHaveLength(2)
  expect(path).toContain('-116')
  expect(path).toContain('-100')
  click('下一项')
  await waitFor(() => {
    expect(document.querySelector('circle[data-feature-id="pitch"]')?.getAttribute('stroke-width')).toBe('3')
    expect(document.querySelector('circle[data-hole-id][stroke-width="3"]')).toBeNull()
  })
})
