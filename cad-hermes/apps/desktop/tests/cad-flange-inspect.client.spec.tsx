// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { flangeInstanceId } from '../src/cad-flange.ts'
import type { InspectionItem, InspectionPosition, InspectionSheet } from '../src/cad-inspection-contract.ts'
import { FlangeSectionPreview } from '../src/client/cad-flange-section-preview.tsx'
import { FlangeWorkspace } from '../src/client/cad-flange-workspace.tsx'
import { button, click, first, jobId, recipe, workspaceApi } from './cad-flange-workspace.fixture.ts'

const inspect = workspaceApi()
const api = {
  async cadDrawing(request: unknown) {
    if (request && typeof request === 'object' && 'action' in request && request.action === 'rating-read' && 'jobId' in request) {
      return { drawingId: request.jobId, rating: null }
    }
    return inspect(request)
  },
}
const section = {
  ...recipe, thickness: 24, counterbore: { diameter: 28, depth: 6, face: 'front' as const },
  raisedFace: { diameter: 110, height: 2, face: 'back' as const },
}
const current = { ...first, jobId: 'c8252fc0-8145-4977-966e-f4f599ccfc0e', flange: { drawingId: jobId, parentId: jobId, recipe: section } }
const props = { api, sessionId: 'demo', versions: [first, current] }
const centers: [number, number][] = [[75, 0], [0, 75], [-75, 0], [0, -75]]

function item(parameter: string, dimension: string, featureId: string, name: string, nominal: number): InspectionItem {
  const id = jobId + '/' + parameter
  const positions: InspectionPosition[] = []
  if (dimension === 'hole' || featureId === 'counterbores') {
    for (const [index, center] of centers.entries()) {
      const holeId = flangeInstanceId(index, centers.length)
      const instanceId = dimension === 'hole' ? holeId : 'counterbore-' + holeId
      const label = (dimension === 'hole' ? '通孔 ' : '沉孔 ') + String(index + 1)
      positions.push({ id: id + '/' + instanceId, instanceId, label, holeId, center })
    }
  } else {
    positions.push({ id: id + '/group', instanceId: null, label: dimension === 'pitch' ? '孔组' : name })
  }
  return {
    id, featureId, name, nominal, statement: name + ' ' + String(nominal) + ' mm', unit: 'mm', reference: false,
    designation: null, lowerLimit: null, upperLimit: null, review: '待工程复核', toleranceSource: null,
    source: { path: 'flange.recipe.' + parameter, original: null, status: '待核对原始要求' },
    views: ['端视图', 'A-A 全剖'], dimensionId: dimension + '-dimension', positions, readback: null,
  }
}

const hole = item('holeDiameter', 'hole', 'holes', '通孔直径', 18)
const sheet: InspectionSheet = {
  drawingId: jobId, versionId: current.jobId, part: 'flange', ruleVersion: 'flange-section/1',
  characteristics: [
    { ...hole, readback: { handle: '4A', value: 18.00001, anchor: [75, -183] } },
    item('counterbore.depth', 'counterbore-depth', 'counterbores', '沉孔深度', 6),
    item('pitchDiameter', 'pitch', 'holes', '分度圆直径', 150),
    item('outerDiameter', 'outer', 'outer', '外径', 200),
    item('boreDiameter', 'bore', 'bore', '内孔直径', 100),
    item('raisedFace.height', 'raised-face-height', 'raised-face', '凸台高度', 2),
    item('thickness', 'thickness', 'body', '基体净厚', 24),
  ],
}
const legacy: InspectionSheet = { ...sheet, versionId: jobId, ruleVersion: 'flange-end-view/1',
  characteristics: [{ ...hole, views: ['端视图'] }] }

// Animate UI uses Web Animations for the selected option in the measurement picker.
const needsAnimate = !('animate' in Element.prototype)
beforeEach(() => {
  if (needsAnimate) Object.defineProperty(Element.prototype, 'animate', { configurable: true, value: () => ({
    cancel: vi.fn(), finish: vi.fn(), finished: Promise.resolve(), playState: 'finished', onfinish: null,
  }) })
})
afterEach(() => {
  if (needsAnimate) Reflect.deleteProperty(Element.prototype, 'animate')
})

function rings(scope: ParentNode = document) {
  return scope.querySelectorAll('circle[data-feature-id][stroke="var(--dsw-alias-state-business-primary)"]')
}

function cut() {
  return document.querySelector('svg[aria-label="A-A 全剖"] path[data-feature-id]')
}

function focus(feature: string, radius: number) {
  const highlighted = rings()
  expect(highlighted).toHaveLength(1)
  const circle = highlighted.item(0)
  expect(circle.getAttribute('data-feature-id')).toBe(feature)
  expect(circle.getAttribute('r')).toBe(String(radius))
  return circle
}

async function open() {
  const view = render(<FlangeWorkspace {...props} initial={current} />)
  click('查看图纸')
  const tab = await screen.findByRole('tab', { name: '检验特性' })
  expect(inspect).not.toHaveBeenCalled()
  fireEvent.click(tab)
  expect(screen.getByRole('tabpanel', { name: '检验特性' })).toBeDefined()
  await screen.findByText('18.00001 mm')
  expect(inspect).toHaveBeenCalledExactlyOnceWith({ action: 'inspection-read', sessionId: 'demo', jobId: current.jobId })
  return view
}

it('links the active hole and counterbore in both directions and only marks walls cut by A-A', async () => {
  inspect.mockResolvedValue(sheet)
  await open()
  expect(focus('holes', 9).getAttribute('data-hole-id')).toBe(flangeInstanceId(0, 4))
  expect(cut()?.getAttribute('d')).toContain('66 -218')
  expect(cut()?.getAttribute('d')).not.toContain('-224')
  fireEvent.mouseOver(button('通孔 3'))
  expect(button('通孔 1').getAttribute('aria-pressed')).toBe('true')
  click('通孔 2')
  const picker = () => screen.getByRole('combobox', { name: '测点' })
  expect(picker().textContent).toContain('通孔 2')
  expect(focus('holes', 9).getAttribute('data-hole-id')).toBe(flangeInstanceId(1, 4))
  expect(cut()).toBeNull()
  click('下一项')
  expect(picker().textContent).toContain('沉孔 2')
  expect(cut()).toBeNull()
  fireEvent.click(picker())
  const option = await screen.findByRole('option', { name: '沉孔 3' })
  const popup = screen.getByRole('listbox')
  fireEvent.pointerDown(option, { pointerType: 'mouse', button: 0 })
  fireEvent.click(option, { detail: 1 })
  await waitFor(() => { expect(popup.isConnected).toBe(false) })
  expect(button('通孔 3').getAttribute('aria-pressed')).toBe('true')
  expect(screen.getByRole('dialog').getAttribute('data-details')).toBe('true')
  expect(focus('counterbores', 14).getAttribute('data-hole-id')).toBe(flangeInstanceId(2, 4))
  const edges = cut()?.getAttribute('d')
  expect(edges).toContain('-89 -224')
  expect(edges).toContain('-61 -218')
  expect(edges).not.toContain('-200')
  click('框选反馈')
  expect(rings()).toHaveLength(0)
  expect(cut()).toBeNull()
  click('取消框选')
  expect(focus('counterbores', 14).getAttribute('data-hole-id')).toBe(flangeInstanceId(2, 4))
  fireEvent.keyDown(screen.getByRole('tab', { name: '检验特性' }), { key: 'ArrowLeft' })
  expect(screen.getByRole('tabpanel', { name: '图纸参数' })).toBeDefined()
  expect(rings()).toHaveLength(0)
  expect(cut()).toBeNull()
  expect(button('通孔 3').getAttribute('aria-pressed')).toBe('true')
  expect(inspect).toHaveBeenCalledTimes(1)
})

it('marks pitch, boundaries, RF and base only on the current drawing during comparison', async () => {
  inspect.mockResolvedValue(sheet)
  await open()
  click('对比原版')
  const views = document.querySelectorAll('.halv-flange-view')
  expect(views).toHaveLength(2)
  click('下一项')
  for (const [feature, radius, point] of [
    ['pitch', 75, '75 -224'], ['outer', 100, '-100 -200'], ['bore', 50, '50 -198'],
    ['raised-face', 55, '55 -198'], ['body', 100, '100 -224'],
  ] as const) {
    click('下一项')
    expect(rings(views.item(0))).toHaveLength(0)
    focus(feature, radius)
    expect(cut()?.getAttribute('data-feature-id')).toBe(feature)
    expect(cut()?.getAttribute('d')).toContain(point)
  }
  expect(cut()?.getAttribute('d')).not.toContain('-198')
  expect(button('通孔 1').getAttribute('aria-pressed')).toBe('true')
  click('通孔 1')
  focus('holes', 9)
  expect(screen.getByRole('combobox', { name: '测点' }).textContent).toContain('通孔 1')
})

it('clears the previous highlight on version change and ignores late inspection responses', async () => {
  const pending = Promise.withResolvers<InspectionSheet>()
  inspect.mockResolvedValueOnce(sheet).mockImplementationOnce(() => pending.promise).mockResolvedValueOnce(sheet)
    .mockResolvedValueOnce(legacy)
  const view = await open()
  click('下一项')
  view.rerender(<FlangeWorkspace {...props} initial={first} />)
  expect(inspect).toHaveBeenLastCalledWith({ action: 'inspection-read', sessionId: 'demo', jobId })
  expect(rings()).toHaveLength(0)
  view.rerender(<FlangeWorkspace {...props} initial={current} />)
  await screen.findByText('18.00001 mm')
  await act(async () => { pending.resolve(legacy) })
  expect(screen.getByText('18.00001 mm')).toBeDefined()
  focus('holes', 9)
  view.rerender(<FlangeWorkspace {...props} initial={first} />)
  await screen.findByText('待回读')
  expect(screen.queryByText('18.00001 mm')).toBeNull()
  expect(cut()).toBeNull()
  focus('holes', 9)
})

it('isolates the back recess of a blind flange even when opposite holes share a material loop', () => {
  const blind = { ...section, kind: 'blind' as const, boreDiameter: 0, counterbore: { ...section.counterbore, face: 'back' as const } }
  render(<FlangeSectionPreview recipe={blind} feature="counterbores" holeId={flangeInstanceId(0, 4)} />)
  const edges = cut()?.getAttribute('d')
  expect(edges).toContain('89 -200')
  expect(edges).toContain('61 -206')
  expect(edges).not.toMatch(/-89|-61|-224/u)
})
