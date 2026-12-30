// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { FlangeRecipe } from '../src/cad-flange.ts'
import { flangeSectionViews } from '../src/client/cad-flange-section-preview.tsx'
import { FlangeSketch, holesOf } from '../src/client/cad-flange-sketch.tsx'
import { button, click, recipe, workspaceApi } from './cad-flange-workspace.fixture.ts'

workspaceApi()
const primary = 'hole-0-of-1'
const secondary = 'g2-hole-0-of-1'
const base = { ...recipe, boreDiameter: 50, thickness: 20, pitchDiameter: 160, holeDiameter: 10 }
const extra = { id: 'g2', holeCount: 4, holeDiameter: 12, startAngleDegrees: 0, direction: 'clockwise' as const }

function opposed(pitchDiameter: number): FlangeRecipe {
  return {
    ...base, blindHole: { face: 'front', depth: 6, tipDepth: 0 },
    additionalGroups: [{ ...extra, pitchDiameter, blindHole: { face: 'back', depth: 6, tipDepth: 0 } }],
  }
}

function sketch(part: FlangeRecipe) {
  return { recipe: part, holes: holesOf(part), sectionView: flangeSectionViews(part).current, selected: primary, zoom: 1 }
}

function endView(container: HTMLElement) {
  const svg = container.querySelector('.halv-flange-part > svg')
  if (!svg) throw new Error('缺少端视图')
  return svg
}

function before(first: Element | null, second: Element | null) {
  if (!first || !second) throw new Error('缺少端视图图元')
  expect(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
}

it.each([160, 168])('背面大盲孔 PCD %i 与正面小孔同轴或交叠时，先清空腔再绘制全部孔边', (pitch) => {
  const props = sketch(opposed(pitch))
  const { container } = render(<FlangeSketch {...props} selected="" />)
  const svg = endView(container)
  expect(screen.getByRole('img', { name: '改图预览 · 端视图' }).contains(svg)).toBe(true)
  expect(screen.queryByRole('toolbar')).toBeNull()
  expect(screen.queryByRole('button')).toBeNull()
  const cavities = svg.querySelectorAll('g[fill="var(--dsw-alias-bg-layer-1)"][stroke="none"] > circle')
  expect(cavities).toHaveLength(props.holes.length)
  props.holes.forEach(({ center: [x, y], diameter }, index) => {
    const circle = cavities.item(index)
    expect([circle.getAttribute('cx'), circle.getAttribute('cy'), circle.getAttribute('r')])
      .toEqual([String(x), String(-y), String(diameter / 2)])
  })
  before(svg.querySelector('circle[data-feature-id="g2-pitch"]'), cavities.item(0))
  before(svg.querySelector('line[stroke-dasharray]'), cavities.item(0))
  const edges = svg.querySelectorAll('circle[data-hole-id]')
  expect(edges).toHaveLength(props.holes.length)
  for (const edge of edges) {
    before(cavities.item(cavities.length - 1), edge)
    expect(edge.closest('[fill]')?.getAttribute('fill')).toBe('none')
  }
  expect(edges.item(0).getAttribute('r')).toBe('5')
  expect(edges.item(0).hasAttribute('stroke-dasharray')).toBe(false)
  expect(edges.item(4).getAttribute('r')).toBe('6')
  expect(edges.item(4).getAttribute('stroke-dasharray')).toBe('4 2')
})

it('正背沉孔大径部分交叠时保留虚线、两侧通孔及对比高亮', () => {
  const props = sketch({
    ...base, holeDiameter: 6, counterbore: { diameter: 16, depth: 5, face: 'front' },
    additionalGroups: [{ ...extra, pitchDiameter: 134, holeDiameter: 6,
      counterbore: { diameter: 16, depth: 5, face: 'back' } }],
  })
  const { container } = render(<FlangeSketch {...props} compareTo={new Set([primary])} />)
  const svg = endView(container)
  const front = svg.querySelector('circle[data-feature-id="counterbores"]')
  const rear = svg.querySelector('circle[data-layer="RECESS_REAR"]')
  before(svg.querySelector('g[fill-opacity="0.2"]'), front)
  expect(front?.getAttribute('r')).toBe('8')
  expect(rear?.getAttribute('stroke-dasharray')).toBe('4 2')
  expect(svg.querySelectorAll('circle[data-hole-id][r="3"]')).toHaveLength(8)
  expect(svg.querySelectorAll('circle[data-hole-id][fill]')).toHaveLength(0)
})

it('同轴孔各自保留选孔按钮和特性高亮，区域选择时禁止切换', () => {
  const props = sketch(opposed(160))
  const onSelect = vi.fn()
  const view = render(<FlangeSketch {...props} onSelect={onSelect} />)
  expect(button('盲孔 1').getAttribute('aria-pressed')).toBe('true')
  click('G2 盲孔 1')
  click('盲孔 1')
  expect(onSelect.mock.calls).toEqual([[secondary], [primary]])
  view.rerender(<FlangeSketch {...props} selected={secondary} feature="g2-blind-depth" selecting onSelect={onSelect} />)
  const active = endView(view.container).querySelector('circle[stroke-width="3"]')
  expect(active?.getAttribute('data-hole-id')).toBe(secondary)
  expect(active?.getAttribute('stroke-dasharray')).toBe('4 2')
  click('盲孔 1')
  expect(onSelect).toHaveBeenCalledTimes(2)
})
