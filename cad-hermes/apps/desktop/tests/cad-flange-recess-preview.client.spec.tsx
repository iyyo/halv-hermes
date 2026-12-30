// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect, it } from 'vitest'
import { flangeInstanceId, type FlangeHoleGroup, type FlangeRecipe } from '../src/cad-flange.ts'
import type { InspectionItem, InspectionSheet } from '../src/cad-inspection-contract.ts'
import { FlangeChanges } from '../src/client/cad-flange-changes.tsx'
import { FlangeSectionPreview } from '../src/client/cad-flange-section-preview.tsx'
import { FlangeWorkspace } from '../src/client/cad-flange-workspace.tsx'
import { button, click, first, jobId, recipe, ticketId, workspaceApi } from './cad-flange-workspace.fixture.ts'

const request = workspaceApi()
const api = {
  async cadDrawing(input: unknown) {
    if (input && typeof input === 'object' && 'action' in input && input.action === 'rating-read' && 'jobId' in input) {
      return { drawingId: input.jobId, rating: null }
    }
    return request(input)
  },
}
const base = {
  id: 'g2', holeCount: 6, holeDiameter: 8, pitchDiameter: 110, startAngleDegrees: 2, direction: 'clockwise' as const,
}
const bore = { ...base, counterbore: { diameter: 16, depth: 5, face: 'back' as const } }
const sink = { ...base, countersink: { diameter: 16, angleDegrees: 90, face: 'front' as const } }
const groups = [
  { group: bore, kind: 'counterbore', label: 'G2 圆柱沉孔', note: 'G2  6×通孔 Ø8 背面圆柱沉孔 Ø16 深5' },
  { group: sink, kind: 'countersink', label: 'G2 锥形沉孔', note: 'G2  6×通孔 Ø8 正面锥形沉孔 Ø16×90°' },
] as const

function model(group: FlangeHoleGroup): FlangeRecipe {
  return { ...recipe, boreDiameter: 60, thickness: 20, holeDiameter: 12, pitchDiameter: 160, additionalGroups: [group] }
}

function item(kind: string, name: string, parameter: string, dimension: string, nominal: number): InspectionItem {
  const id = jobId + '/g2/' + parameter
  const unit = parameter.endsWith('angleDegrees') ? '°' : 'mm'
  const positions = Array.from({ length: 6 }, (_, index) => {
    const holeId = 'g2-' + flangeInstanceId(index, 6)
    const instanceId = kind === 'hole' ? holeId : holeId.replace('g2-', 'g2-' + kind + '-')
    return { id: id + '/' + instanceId, instanceId, holeId, label: name + ' ' + String(index + 1) }
  })
  return {
    id, name, nominal, featureId: 'g2-' + kind + 's', dimensionId: 'g2-' + dimension + '-dimension', positions,
    statement: name + ' ' + String(nominal) + unit, unit, reference: false, views: ['端视图'],
    designation: null, review: '待工程复核', lowerLimit: null, upperLimit: null, toleranceSource: null,
    readback: { value: nominal, handle: '4A', anchor: [0, 0] },
    source: { path: parameter, original: null, status: '待核对原始要求' },
  }
}

async function open(group: FlangeHoleGroup) {
  const current = { ...first, flange: { drawingId: jobId, recipe: model(group) } }
  render(<FlangeWorkspace api={api} sessionId="demo" initial={current} versions={[current]} />)
  click('查看图纸')
  fireEvent.click(await screen.findByRole('button', { name: 'G2 通孔 1' }))
}

function entity(id: string) {
  return document.querySelector('[data-entity-id="' + id + '"]')
}

it.each(groups)('links $kind measurements to their pilot hole while preserving both circles', async ({ group, kind, label, note }) => {
  const cone = kind === 'countersink'
  const sheet: InspectionSheet = {
    part: 'flange', drawingId: jobId, versionId: jobId, ruleVersion: 'flange-section/1',
    characteristics: [
      item('hole', 'G2 通孔', 'holeDiameter', 'hole', 8),
      item(kind, label, kind + '.diameter', kind + '-diameter', 16),
      cone ? item(kind, label, 'countersink.angleDegrees', 'countersink-angle', 90)
        : item(kind, label, 'counterbore.depth', 'counterbore-depth', 5),
    ],
  }
  request.mockResolvedValue(sheet)
  await open(group)
  expect(button('G2 通孔 1').style.width).toBe('8%')
  const pilot = entity('g2-hole-0-of-1')
  expect(pilot?.getAttribute('r')).toBe('4')
  expect(pilot?.getAttribute('data-layer')).toBe('HOLES_EXTRA')
  expect(pilot?.hasAttribute('stroke-dasharray')).toBe(false)
  const mouth = entity('g2-' + kind + '-hole-0-of-1')
  expect(mouth?.getAttribute('r')).toBe('8')
  expect(mouth?.getAttribute('data-layer')).toBe(cone ? 'RECESS_EXTRA' : 'RECESS_REAR')
  expect(mouth?.getAttribute('stroke-dasharray')).toBe(cone ? null : '4 2')
  expect(entity('g2-' + kind + '-note')?.textContent).toBe(note)
  expect(entity('g2-pattern-note')?.textContent).toBe('分度圆 Ø110，首孔 2°，顺时针均布')
  expect(entity('g2-detail-left-section')).toBeTruthy()
  expect(entity('g2-detail-right-section')).toBeTruthy()
  expect(entity('g2-detail-axis')).toBeTruthy()
  expect(screen.getByText(cone ? '4 mm' : '5 mm')).toBeDefined()
  fireEvent.click(screen.getByRole('tab', { name: '检验特性' }))
  await screen.findByText('G2 通孔 8mm')
  expect(pilot?.getAttribute('stroke-width')).toBe('3')
  click('下一项')
  expect(mouth?.getAttribute('stroke-width')).toBe('3')
  expect(document.querySelectorAll('path[data-feature-id="g2-' + kind + 's"]')).toHaveLength(2)
  click('下一项')
  click('G2 通孔 2')
  expect(screen.getByText(label + (cone ? ' 90°' : ' 5mm'))).toBeDefined()
  expect(screen.getByRole('combobox', { name: '测点' }).textContent).toContain(label + ' 2')
  expect(entity('g2-' + kind + '-hole-1-of-6')?.getAttribute('stroke-width')).toBe('3')
  expect(document.querySelectorAll('path[data-feature-id="g2-' + kind + 's"]')).toHaveLength(1)
  click('反馈此孔')
  fireEvent.change(await screen.findByLabelText('问题说明'), { target: { value: '复核沉孔' } })
  request.mockResolvedValueOnce({ ticket: ticketId })
  click('提交反馈')
  await waitFor(() => { expect(request).toHaveBeenLastCalledWith(expect.objectContaining({
    action: 'drawing-feedback', featureId: 'g2-hole-1-of-6', jobId,
  })) })
})

it('locates a G2 ticket after inspecting a different physical hole', async () => {
  const ticket = {
    id: ticketId, drawingId: jobId, featureId: 'g2-hole-1-of-3', category: '孔位',
    description: '第三孔沉孔复核', revision: 1, state: 'NEW', createdAt: '2026-12-27T10:30:00',
  }
  request.mockResolvedValueOnce({ rows: [ticket], total: 1 }).mockResolvedValueOnce({ ticket, events: [] })
  await open(bore)
  click('通孔 3')
  click('反馈记录')
  fireEvent.click(await screen.findByText(ticket.description))
  fireEvent.click(await screen.findByText('定位G2 通孔 3'))
  await waitFor(() => { expect(button('G2 通孔 3').getAttribute('aria-pressed')).toBe('true') })
  expect(entity('g2-counterbore-note')?.textContent).toBe(groups[0].note)
})

it('distinguishes pilot and recess when A-A intersects only the outer mouth', () => {
  const part = model({ ...sink, startAngleDegrees: 6 })
  const holeId = 'g2-hole-0-of-1'
  const view = render(<FlangeSectionPreview recipe={part} feature="g2-holes" holeId={holeId} />)
  expect(view.container.querySelector('path[data-feature-id]')).toBeNull()
  view.rerender(<FlangeSectionPreview recipe={part} feature="g2-countersinks" holeId={holeId} />)
  expect(view.container.querySelector('path[data-feature-id="g2-countersinks"]')?.getAttribute('d')).toContain('L')
})

it('compares machining type, face, dimensions and derived depth by group ID', () => {
  const changes = (from: FlangeHoleGroup, to: FlangeHoleGroup) =>
    <FlangeChanges before={model(from)} after={model(to)} added={0} removed={0} />
  const view = render(changes(bore, sink))
  const text = () => screen.getByRole('status').textContent
  expect(text()).toContain('G2 · 孔组类型 背面 · 圆柱沉孔')
  expect(text()).toContain('正面 · 锥形沉孔')
  view.rerender(changes(bore, { ...base, counterbore: { face: 'front', diameter: 18, depth: 6 } }))
  expect(text()).toContain('G2 · 沉孔加工面 背面 → 正面')
  expect(text()).toContain('G2 · 沉孔直径 Ø16 → Ø18 mm')
  expect(text()).toContain('G2 · 沉孔深度 5 → 6 mm')
  view.rerender(changes(sink, { ...base, countersink: { ...sink.countersink, angleDegrees: 120 } }))
  expect(text()).toContain('G2 · 锥形沉孔全角 90° → 120°')
  expect(text()).toContain('G2 · 计算深度 4 →')
})
