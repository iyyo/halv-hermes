// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it } from 'vitest'
import type { FlangeRecipe } from '../src/cad-flange.ts'
import type { InspectionItem, InspectionSheet } from '../src/cad-inspection-contract.ts'
import { holesOf } from '../src/client/cad-flange-sketch.tsx'
import { FlangeSectionPreview } from '../src/client/cad-flange-section-preview.tsx'
import { FlangeEdit } from '../src/client/cad-flange-edit.tsx'
import { FlangeWorkspace } from '../src/client/cad-flange-workspace.tsx'
import { button, click, first, jobId, recipe, workspaceApi } from './cad-flange-workspace.fixture.ts'

const inspect = workspaceApi()
const api = {
  async cadDrawing(request: unknown) {
    if (request && typeof request === 'object' && 'action' in request && request.action === 'rating-read') {
      return { drawingId: jobId, rating: null }
    }
    return inspect(request)
  },
}
const extra = {
  id: 'g2', holeCount: 6, holeDiameter: 8, pitchDiameter: 110, startAngleDegrees: 30, direction: 'clockwise' as const,
  blindHole: { face: 'back' as const, depth: 8, tipDepth: 2 },
}
const model: FlangeRecipe = {
  ...recipe, boreDiameter: 60, thickness: 20, holeDiameter: 12, pitchDiameter: 160, additionalGroups: [extra],
}
const current = { ...first, flange: { drawingId: jobId, recipe: model } }

function characteristic(prefix: string, parameter: string, dimension: string, name: string, nominal: number): InspectionItem {
  const id = jobId + (prefix ? '/g2/' : '/') + parameter
  const positions = holesOf(model).filter(hole => Boolean(hole.group) === Boolean(prefix)).map(hole => ({
    id: id + '/' + hole.id, instanceId: hole.id, holeId: hole.id, label: hole.label,
  }))
  return {
    id, name, nominal, featureId: prefix + 'holes', dimensionId: prefix + dimension + '-dimension',
    positions: dimension === 'pitch' ? [{ id: id + '/group', instanceId: null, label: '孔组' }] : positions,
    statement: name + ' ' + String(nominal) + ' mm', unit: 'mm', reference: false, views: ['端视图'],
    designation: null, review: '待工程复核', lowerLimit: null, upperLimit: null, toleranceSource: null, readback: null,
    source: { path: parameter, original: null, status: '待核对原始要求' },
  }
}

function open() {
  const sheet: InspectionSheet = {
    part: 'flange', versionId: jobId, drawingId: jobId, ruleVersion: 'flange-section/1',
    characteristics: [
      characteristic('', 'holeDiameter', 'hole', '孔径', 12),
      characteristic('g2-', 'holeDiameter', 'hole', 'G2 盲孔直径', 8),
      characteristic('g2-', 'blindHole.depth', 'blind-depth', 'G2 盲孔圆柱深', 8),
      characteristic('g2-', 'pitchDiameter', 'pitch', 'G2 分度圆直径', 110),
    ],
  }
  inspect.mockResolvedValue(sheet)
  render(<FlangeWorkspace api={api} sessionId="demo" initial={current} versions={[current]} />)
  click('查看图纸')
}

it('keeps angular IDs, group-local numbering and machining faces across pitch circles', async () => {
  const holes = holesOf(model)
  expect(holes).toHaveLength(10)
  expect(holes[2]?.id).toBe('hole-1-of-2')
  expect(holes[4]?.id).toBe('g2-hole-0-of-1')
  expect(holes[4]?.center[1]).toBeCloseTo(27.5)
  expect(holes[5]?.center[1]).toBeCloseTo(-27.5)
  expect(holesOf({ ...model, holeCount: 8 })[9]?.id).toBe('g2-hole-1-of-6')
  open()
  await screen.findByRole('button', { name: 'G2 盲孔 2' })
  expect(document.querySelectorAll('circle[data-feature-id="holes"][r="6"]')).toHaveLength(4)
  expect(document.querySelectorAll('circle[data-layer="HOLES_REAR"][r="4"][stroke-dasharray="4 2"]')).toHaveLength(6)
  expect(button('G2 盲孔 2').style.width).toBe('4%')
  click('G2 盲孔 2')
  expect(screen.getByText('G2 盲孔 2 / 6')).toBeDefined()
  expect(screen.getByText('G2 · 背面 · 圆柱深 8 mm')).toBeDefined()
  expect(document.querySelector('[data-entity-id="g2-detail-section"] polygon')).toBeTruthy()
  expect(screen.getByText('Ø110 mm')).toBeDefined()
  expect(screen.getByText('6 孔 · 顺时针 · 30°')).toBeDefined()
  expect(screen.getByText('背面（端视图虚线）')).toBeDefined()
  expect(screen.getByText('2 mm')).toBeDefined()
})

it('switches groups in both directions and keeps depth tied to the selected instance', async () => {
  open()
  fireEvent.click(await screen.findByRole('tab', { name: '检验特性' }))
  await screen.findByText('孔径 12 mm')
  click('下一项')
  expect(button('G2 盲孔 1').getAttribute('aria-pressed')).toBe('true')
  expect(screen.getByRole('combobox', { name: '检验特性' }).textContent).toContain('G2 盲孔直径')
  click('下一项')
  click('G2 盲孔 2')
  expect(screen.getByText('G2 盲孔圆柱深 8 mm')).toBeDefined()
  expect(screen.getByRole('combobox', { name: '测点' }).textContent).toContain('G2 盲孔 2')
  const active = () => document.querySelector('circle[data-feature-id][stroke-width="3"]')
  expect(active()?.getAttribute('data-hole-id')).toBe('g2-hole-1-of-6')
  click('下一项')
  expect(active()?.getAttribute('data-entity-id')).toBe('g2-pitch-circle')
  expect(active()?.getAttribute('r')).toBe('55')
  click('通孔 3')
  expect(screen.getByText('孔径 12 mm')).toBeDefined()
  expect(active()?.getAttribute('data-hole-id')).toBe('hole-1-of-2')
  click('G2 盲孔 4')
  expect(screen.getByText('G2 盲孔直径 8 mm')).toBeDefined()
  expect(active()?.getAttribute('data-hole-id')).toBe('g2-hole-1-of-2')
})

it('从 G2 检验特性打开改版，切换图上选孔保留当前组和输入', async () => {
  open()
  fireEvent.click(await screen.findByRole('tab', { name: '检验特性' }))
  await screen.findByText('孔径 12 mm')
  click('下一项')
  click('下一项')
  expect(screen.getByText('G2 盲孔圆柱深 8 mm')).toBeDefined()
  click('修改孔组')
  const group = () => screen.getByRole('combobox', { name: '编辑孔组' }).textContent
  const depth = () => screen.getByRole('spinbutton', { name: '盲孔圆柱深 (mm)' })
  expect(group()).toContain('G2')
  expect(depth()).toHaveProperty('value', '8')
  fireEvent.change(depth(), { target: { value: '9' } })
  click('通孔 3')
  expect(button('通孔 3').getAttribute('aria-pressed')).toBe('true')
  expect(group()).toContain('G2')
  expect(depth()).toHaveProperty('value', '9')
  click('取消')
  click('修改孔组')
  expect(group()).toContain('主孔组')
})

it('A-A 单区超出 128 顶点时提示并拦截提交，调整首孔角后恢复预览', () => {
  // 32 aligned flat bottoms add four vertices each to a single four-corner web.
  const additionalGroups = Array.from({ length: 32 }, (_, index) => ({
    ...extra, id: 'g' + String(index + 2), holeCount: 1, holeDiameter: 1,
    pitchDiameter: 68 + index * 2.4, startAngleDegrees: 0,
    blindHole: { ...extra.blindHole, tipDepth: 0 },
  }))
  const part = { ...model, startAngleDegrees: 20, additionalGroups }
  render(<FlangeEdit api={api} sessionId="demo" jobId={jobId} recipe={part} />)
  click('修改孔组')
  const angle = screen.getByRole('spinbutton', { name: '首孔角度 (°)' })
  fireEvent.change(angle, { target: { value: '0' } })
  expect(screen.getByRole('alert').textContent).toContain('超过 128 个顶点')
  expect(button('生成新版')).toHaveProperty('disabled', true)
  const form = angle.closest('form')
  if (!form) throw new Error('Missing flange revision form')
  fireEvent.submit(form)
  expect(inspect).not.toHaveBeenCalled()
  fireEvent.change(angle, { target: { value: '10' } })
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.getByRole('img', { name: 'A-A 全剖' })).toBeDefined()
  expect(button('生成新版')).toHaveProperty('disabled', false)
})

it('isolates the selected pattern and drill walls in A-A', () => {
  const aligned = { ...model, additionalGroups: [{ ...extra, startAngleDegrees: 0 }] }
  const view = render(<FlangeSectionPreview recipe={aligned} feature="g2-pitch" />)
  const path = () => view.container.querySelector('path[data-feature-id]')?.getAttribute('d')
  expect(path()).toContain('M55 ')
  expect(path()).not.toContain('M80 ')
  view.rerender(<FlangeSectionPreview recipe={aligned} feature="g2-holes" holeId="g2-hole-0-of-1" />)
  expect(path()).toContain('51 ')
  expect(path()).toContain('59 ')
  expect(path()).not.toContain('-51 ')
  view.rerender(<FlangeSectionPreview recipe={model} feature="g2-holes" holeId="g2-hole-0-of-1" />)
  expect(path()).toBeUndefined()
})
