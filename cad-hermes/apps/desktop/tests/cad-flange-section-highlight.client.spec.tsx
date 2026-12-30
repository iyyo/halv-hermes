// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect, it } from 'vitest'
import type { FlangeRecipe } from '../src/cad-flange.ts'
import type { InspectionItem, InspectionSheet } from '../src/cad-inspection-contract.ts'
import { FlangeSectionPreview, flangeSectionViews } from '../src/client/cad-flange-section-preview.tsx'
import { holesOf } from '../src/client/cad-flange-sketch.tsx'
import { FlangeWorkspace } from '../src/client/cad-flange-workspace.tsx'
import { click, first, jobId, recipe, workspaceApi } from './cad-flange-workspace.fixture.ts'

const cadDrawing = workspaceApi()
const base = { ...recipe, boreDiameter: 60, thickness: 20, holeDiameter: 12, pitchDiameter: 160 }
const group = {
  id: 'g2', holeCount: 6, holeDiameter: 8, pitchDiameter: 110, startAngleDegrees: 0, direction: 'clockwise' as const,
}
const drill = { face: 'back', depth: 8, tipDepth: 2 } as const
const model: FlangeRecipe = {
  ...base, blindHole: { ...drill, face: 'front' }, additionalGroups: [{ ...group, blindHole: drill }],
}
const firstHole = 'g2-hole-0-of-1'
const edge = () => document.querySelector('path[data-feature-id]')?.getAttribute('d')

it.each(['small', 'large'] as const)('锥销孔以 %s 端为基准时仅高亮实际剖到的端口', (datum) => {
  const taperPin = { face: 'back', datum, ratio: 10, specification: '按图' } as const
  const small = datum === 'small' ? 'g2-holes' : 'g2-taper-other'
  const large = datum === 'large' ? 'g2-holes' : 'g2-taper-other'
  function cut(feature: string, offset: number) {
    const extra = { ...group, taperPin, holeDiameter: datum === 'small' ? 8 : 10,
      startAngleDegrees: Math.asin(offset / 55) * 180 / Math.PI }
    return <FlangeSectionPreview recipe={{ ...base, additionalGroups: [extra] }} feature={feature} holeId={firstHole} />
  }
  const view = render(cut(small, 4.5))
  expect(edge()).toBeUndefined()
  view.rerender(cut(large, 4.5))
  expect(edge()?.match(/M/gu)).toHaveLength(1)
  view.rerender(cut(small, 4))
  expect(edge()).toBeUndefined()
  view.rerender(cut(small, 2))
  expect(edge()?.match(/M/gu)).toHaveLength(2)
})

it('偏切盲孔保留钻尖曲线，圆柱深仅显示两侧直壁', () => {
  const part = { ...base, additionalGroups: [{ ...group, startAngleDegrees: 2, blindHole: drill }] }
  const cut = (feature: string) => <FlangeSectionPreview recipe={part} feature={feature} holeId={firstHole} />
  const view = render(cut('g2-blind-tip-depth'))
  expect(edge()?.match(/L/gu)?.length).toBeGreaterThan(2)
  expect(edge()).not.toContain(' -200')
  view.rerender(cut('g2-blind-depth'))
  expect(edge()?.match(/M/gu)).toHaveLength(2)
  expect(edge()?.match(/L/gu)).toHaveLength(2)
  expect(edge()).toContain(' -200')
  expect(edge()).toContain(' -208')
})

it('未剖到的孔仅在局部详图高亮钻尖', () => {
  const view = flangeSectionViews(model, undefined, 'g2').current
  render(<FlangeSectionPreview recipe={model} view={view} feature="g2-blind-tip-depth" holeId="g2-hole-1-of-6" />)
  expect(edge()).toBeUndefined()
  const path = document.querySelector('[data-entity-id="g2-detail-section"] path')
  expect(path?.getAttribute('d')).toBe('M-4 -244L0 -246L4 -244')
})

function depthItem(prefix: string, tip: boolean): InspectionItem {
  const id = prefix + (tip ? 'blind-tip-depth' : 'blind-depth')
  const name = prefix + (tip ? '钻尖深' : '圆柱深')
  const positions = holesOf(model).filter(hole => Boolean(hole.group) === Boolean(prefix)).map(hole => ({
    id: id + '/' + hole.id, instanceId: hole.id, holeId: hole.id, label: hole.label,
  }))
  return {
    id, name, nominal: tip ? 2 : 8, featureId: prefix + 'holes', dimensionId: id + '-dimension', positions,
    statement: name, unit: 'mm', reference: false, views: ['端视图'], designation: null, review: '待工程复核',
    lowerLimit: null, upperLimit: null, toleranceSource: null, readback: null,
    source: { path: id, original: null, status: '待核对原始要求' },
  }
}

it('主组、G2 切换深度与同组换孔时，端视孔位及剖面分段同步', async () => {
  const sheet: InspectionSheet = {
    part: 'flange', versionId: jobId, drawingId: jobId, ruleVersion: 'flange-section/1',
    characteristics: ['', 'g2-'].flatMap(prefix => [depthItem(prefix, false), depthItem(prefix, true)]),
  }
  cadDrawing.mockImplementation(async (request) => {
    if (request && typeof request === 'object' && 'action' in request && request.action === 'inspection-read') return sheet
    return { drawingId: jobId, rating: null }
  })
  const current = { ...first, flange: { drawingId: jobId, recipe: model } }
  render(<FlangeWorkspace api={{ cadDrawing }} sessionId="highlight" initial={current} versions={[current]} />)
  click('查看图纸')
  click('盲孔 1')
  fireEvent.click(await screen.findByRole('tab', { name: '检验特性' }))
  const active = () => document.querySelector('circle[stroke-width="3"]')?.getAttribute('data-hole-id')
  await waitFor(() => { expect(edge()).toContain(' -220') })
  expect(edge()).not.toContain(' -210')
  click('下一项')
  expect(edge()).toContain('80 -210')
  expect(edge()).not.toContain(' -220')
  expect(active()).toBe('hole-0-of-1')
  click('下一项')
  expect(edge()).toContain(' -200')
  expect(edge()).not.toContain(' -210')
  click('下一项')
  expect(edge()).toContain('55 -210')
  expect(edge()).not.toContain(' -200')
  expect(active()).toBe(firstHole)
  click('G2 盲孔 4')
  expect(edge()).toContain('-55 -210')
  expect(active()).toBe('g2-hole-1-of-2')
})
