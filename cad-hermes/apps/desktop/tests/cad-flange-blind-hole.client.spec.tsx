// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { flangeInstanceId, type FlangeRecipe } from '../src/cad-flange.ts'
import { flangeSection } from '../src/cad-flange-section.ts'
import { FlangeEdit } from '../src/client/cad-flange-edit.tsx'
import { FlangeSectionPreview } from '../src/client/cad-flange-section-preview.tsx'
import { FlangeChanges } from '../src/client/cad-flange-sketch.tsx'
import { FlangeWorkspace } from '../src/client/cad-flange-workspace.tsx'
import { button, click, first, jobId, recipe, ticketId, workspaceApi } from './cad-flange-workspace.fixture.ts'

const cadDrawing = workspaceApi()
const props = { api: { cadDrawing }, sessionId: 'blind-holes', jobId }
const requestId: unknown = expect.any(String)
const request = { action: 'flange-revise', jobId, sessionId: props.sessionId, holeCount: 4, requestId }
const base = { ...recipe, outerDiameter: 100, boreDiameter: 40, pitchDiameter: 75, holeDiameter: 8 }
const through = { ...base, thickness: 16, raisedFace: { face: 'front' as const, diameter: 50, height: 1 } }
const blindHole = { face: 'front' as const, depth: 8, tipDepth: 2 }
const drilled = { ...through, blindHole: { ...blindHole, original: '4×Ø8 圆柱深8 钻尖另计2' } }
const flat = { ...through, blindHole: { face: 'back' as const, depth: 6, tipDepth: 0 } }
const depth = '盲孔圆柱深 (mm)'
const tip = '钻尖深 (mm)'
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

function edit(part: FlangeRecipe) {
  const view = render(<FlangeEdit {...props} recipe={part} />)
  click('修改孔组')
  return view
}

function fill(name: string, value: string) {
  fireEvent.change(screen.getByRole('spinbutton', { name }), { target: { value } })
}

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

function blocked(reason: string) {
  expect(button('生成新版')).toHaveProperty('disabled', true)
  expect(screen.getByRole('alert').textContent).toContain(reason)
}

async function submit(changes: object) {
  click('生成新版')
  await screen.findByRole('button', { name: '修改孔组' })
  expect(cadDrawing).toHaveBeenCalledExactlyOnceWith({ ...request, ...changes })
}

it('新增盲孔须指定加工面和孔底，圆柱深与另计钻尖深均限三位小数，合计严格小于净厚', async () => {
  edit(base)
  await choose('孔组类型', '盲孔')
  expect(screen.queryByRole('combobox', { name: '沉孔加工面' })).toBeNull()
  blocked('基体净厚')
  fill('基体净厚 (mm)', '16')
  blocked('加工面')
  await choose('盲孔加工面', '正面加工')
  blocked('圆柱深')
  fill(depth, '8')
  blocked('平底')
  await choose('孔底形式', '钻尖')
  for (const value of ['', '0', '-1', '2.0001', '8']) {
    fill(tip, value)
    blocked('钻尖深')
  }
  fill(tip, '2')
  for (const value of ['0', '-1', '8.0001', '14']) {
    fill(depth, value)
    blocked('圆柱深')
  }
  fill(depth, '8')
  const cut = screen.getByRole('img', { name: 'A-A 全剖' })
  expect(cut.querySelectorAll('polygon')[1]?.getAttribute('points')).toContain('37.5,-106')
  await submit({ thickness: 16, blindHole })
})

it.each(['counterbore', 'countersink'])('从 %s 切换背面平底，显式清除沉孔并保留 RF', async (type) => {
  const recess = type === 'counterbore' ? { counterbore: { face: 'front' as const, diameter: 12, depth: 3 } }
    : { countersink: { face: 'front' as const, diameter: 12, angleDegrees: 90 } }
  edit({ ...through, ...recess })
  await choose('孔组类型', '盲孔')
  await choose('盲孔加工面', '背面加工')
  fill(depth, '6')
  await choose('孔底形式', '平底')
  expect(screen.queryByLabelText(tip)).toBeNull()
  expect(screen.getByText(/取消原沉孔/u)).toBeDefined()
  click('改图预览 · 端视图')
  const preview = screen.getByRole('img', { name: '改图预览 · 端视图' })
  expect(preview.querySelectorAll('circle[data-feature-id="holes"][stroke-dasharray="4 2"]')).toHaveLength(4)
  await submit({ [type]: null, blindHole: flat.blindHole })
})

it('仅修改孔数时继承原注法，改为通孔或通孔加沉孔时显式取消盲孔', async () => {
  const view = edit(drilled)
  fill('新孔数', '6')
  await submit({ holeCount: 6 })
  for (const addRecess of [false, true]) {
    cadDrawing.mockClear()
    view.rerender(<FlangeEdit {...props} recipe={drilled} />)
    click('修改孔组')
    await choose('孔组类型', '通孔')
    expect(screen.queryByLabelText(depth)).toBeNull()
    if (addRecess) {
      await choose('沉孔加工面', '正面加工')
      fill('沉孔直径 (mm)', '12')
      fill('沉孔深度 (mm)', '4')
    }
    await submit({ blindHole: null, ...(addRecess && { counterbore: { face: 'front', diameter: 12, depth: 4 } }) })
  }
})

it('切换孔型、孔底和版本保留草稿，失败重试复用请求号，改深后清除旧注法', async () => {
  const view = edit(drilled)
  fill(tip, '2.125')
  await choose('孔底形式', '平底')
  await choose('孔组类型', '通孔')
  await choose('孔组类型', '盲孔')
  await choose('孔底形式', '钻尖')
  expect(screen.getByLabelText(tip)).toHaveProperty('value', '2.125')
  const pending = Promise.withResolvers<unknown>()
  cadDrawing.mockReturnValueOnce(pending.promise)
  click('生成新版')
  expect(screen.getByLabelText(tip)).toHaveProperty('disabled', true)
  view.rerender(<FlangeEdit {...props} recipe={flat} jobId={ticketId} />)
  click('修改孔组')
  fill(depth, '5')
  await act(async () => { pending.reject(new Error('生成失败')) })
  expect(screen.queryByRole('alert')).toBeNull()
  view.rerender(<FlangeEdit {...props} recipe={drilled} />)
  expect(screen.getByText('生成失败')).toBeDefined()
  expect(screen.getByLabelText(tip)).toHaveProperty('value', '2.125')
  click('生成新版')
  await screen.findByRole('button', { name: '修改孔组' })
  expect(cadDrawing.mock.calls[0]?.[0]).toEqual({ ...request, blindHole: { ...blindHole, tipDepth: 2.125 } })
  expect(cadDrawing.mock.calls[1]).toEqual(cadDrawing.mock.calls[0])
  view.rerender(<FlangeEdit {...props} recipe={flat} jobId={ticketId} />)
  expect(screen.getByLabelText(depth)).toHaveProperty('value', '5')
})

it('区分盲法兰与盲孔，按版本预览端视虚线、共用剖面及孔组差异，关闭工作区保留输入', async () => {
  const parent = { ...first, flange: { drawingId: jobId, recipe: drilled } }
  const child = { ...first, jobId: ticketId, flange: { drawingId: jobId, parentId: jobId, recipe: flat } }
  cadDrawing.mockResolvedValue({ drawingId: ticketId, rating: null })
  const view = render(<FlangeWorkspace {...props} versions={[parent, child]} initial={child} />)
  click('查看图纸')
  await screen.findByText('法兰端视图与 A-A 全剖')
  expect(screen.getByText('内孔')).toBeDefined()
  click('盲孔 2')
  expect(screen.getByText('盲孔 2 / 4')).toBeDefined()
  click('对比原版')
  expect(screen.getByText('盲孔加工面 正面 → 背面')).toBeDefined()
  expect(screen.getByText('盲孔圆柱深 8 → 6 mm')).toBeDefined()
  expect(screen.getByText('孔底形式 钻尖深 2 mm → 平底')).toBeDefined()
  const cuts = screen.getAllByRole('img', { name: 'A-A 全剖' })
  for (const [index, part] of [drilled, flat].entries()) {
    const ring = document.querySelectorAll(`circle[data-hole-id="${flangeInstanceId(1, 4)}"]`)[index]
    expect(ring?.getAttribute('stroke-dasharray')).toBe(index ? '4 2' : null)
    expect(Array.from(cuts[index]!.querySelectorAll('polygon'), polygon => polygon.getAttribute('points')))
      .toEqual(flangeSection(part)?.regions.map(region => region.points.map(point => point.join(',')).join(' ')))
  }
  click('修改孔组')
  fill(depth, '7.5')
  click('返回会话')
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  click('查看图纸')
  expect(await screen.findByLabelText(depth)).toHaveProperty('value', '7.5')
  view.rerender(<FlangeChanges before={through} after={drilled} added={0} removed={0} />)
  expect(screen.getByText(/通孔 → 正面 盲孔.*钻尖深 2 mm/u)).toBeDefined()
})

it('盲法兰对径盲孔共用材料环，高亮仅含所选孔的孔壁和孔底，避开另一面重合的 RF 边', () => {
  const part = { ...flat, kind: 'blind' as const, boreDiameter: 0, raisedFace: { ...through.raisedFace, diameter: 67 } }
  const cut = (index: number, tipDepth: number) => <FlangeSectionPreview feature="holes"
    recipe={{ ...part, blindHole: { ...part.blindHole, tipDepth } }} holeId={flangeInstanceId(index, 4)} />
  const view = render(cut(0, 0))
  const edges = () => view.container.querySelector('path[data-feature-id="holes"]')?.getAttribute('d')
  expect(edges()).toContain('M41.5 -106L33.5 -106')
  expect(edges()).not.toMatch(/-33\.5|-41\.5|-116|-117/u)
  view.rerender(cut(2, 2))
  expect(edges()).toContain('-37.5 -108')
  expect(edges()).not.toMatch(/[ML]33\.5|[ML]41\.5|-116|-117/u)
  view.rerender(cut(1, 2))
  expect(edges()).toBeUndefined()
})
