// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { entityBounds } from '../src/cad-sheet-bounds.ts'
import { stemModel, type StemRecipe } from '../src/cad-stem-model.ts'
import { stemProjection } from '../src/cad-stem-views.ts'
import { CenterHolePreview, StemFeaturePreview } from '../src/client/cad-stem-inspection-view.tsx'

afterEach(cleanup)

const square = { diameter: 30, length: 50, square: { side: 14, length: 18, angleDegrees: 30 } }
const guide = { diameter: 40, length: 90 }
const slot = { width: 8, totalLength: 36, depth: 4, offset: 20, face: 'front' as const }
const internal = {
  diameter: 24, length: 40,
  thread: {
    kind: 'internal', hand: 'right', diameter: 8, pitch: 1.25, grade: '6H', length: 12,
    drillDepth: 16, drillDiameter: 6.8, tipDepth: 2,
  },
} as const
const recipe: StemRecipe = { units: 'mm', segments: [square, { ...guide, slot }, internal] }

function checkDetail(sample: StemRecipe, index: number, name: string) {
  const svg = screen.getByRole('img', { name })
  const view = stemProjection(stemModel(sample)).views.find(row => row.index === index)!
  const entities = view.entities.filter(row => view.detailIds.includes(row.id) &&
    row.type !== 'text' && row.type !== 'linear_dimension' && row.type !== 'radius_dimension')
  expect(Array.from(svg.querySelectorAll('[data-entity-id]'), node => node.getAttribute('data-entity-id')))
    .toEqual(entities.map(row => row.id))
  const [x, y, width, height] = svg.getAttribute('viewBox')!.split(' ').map(Number)
  for (const entity of entities) {
    const [left, bottom, right, top] = entityBounds(entity)!
    expect(left).toBeGreaterThan(x!)
    expect(-top).toBeGreaterThan(y!)
    expect(right).toBeLessThan(x! + width!)
    expect(-bottom).toBeLessThan(y! + height!)
  }
  expect(svg.querySelector('[data-inspection-focus], [data-segment-id]')).toBeNull()
  return (suffix: string) => svg.querySelector(`[data-entity-id="stem-detail-${index + 1}-${suffix}"]`)!
}

it('正面键槽轴向双圆弧与横剖共用出图比例，编辑宽度后同步重绘', () => {
  const { rerender } = render(<StemFeaturePreview recipe={recipe} index={1} />)
  const name = '正面键槽轴向详图与横剖预览'
  const entity = checkDetail(recipe, 1, name)
  expect(entity('slot-right-arc-plan').getAttribute('d')).toContain('A 4 4 0 0 1')
  expect(entity('slot-rim').getAttribute('d')).toContain('A 20 20 0 1 1')
  expect(entity('slot-material').getAttribute('data-layer')).toBe('HATCH')
  expect(entity('slot-material').getAttribute('fill')).toMatch(/^url\(#.+\)$/)
  const recess = entity('slot-recess').getAttribute('points')
  const changed: StemRecipe = { units: 'mm', segments: [square, { ...guide, slot: { ...slot, width: 10 } }, internal] }
  rerender(<StemFeaturePreview recipe={changed} index={1} />)
  const next = checkDetail(changed, 1, name)
  expect(next('slot-left-arc-plan').getAttribute('d')).toContain('A 5 5 0 0 1')
  expect(next('slot-recess').getAttribute('points')).not.toBe(recess)
})

it('左右方头端视按出图方向镜像，切回普通段清空预览', () => {
  const sample: StemRecipe = { units: 'mm', segments: [square, guide, square] }
  const { rerender } = render(<StemFeaturePreview recipe={sample} index={0} />)
  for (const index of [0, 2]) {
    rerender(<StemFeaturePreview recipe={sample} index={index} />)
    const entity = checkDetail(sample, index, (index ? '右端' : '左端') + '方头轴向详图与端视预览')
    const points = entity('square-face').getAttribute('points')!.split(' ').map(pair => Number(pair.split(',')[0]))
    expect(Math.sign(points[1]! - points[0]!)).toBe(index ? -1 : 1)
    expect(entity('square-back-plan').getAttribute('data-layer')).toBe('HIDDEN')
    expect(entity('square-angle').tagName).toBe('path')
  }
  rerender(<StemFeaturePreview recipe={sample} index={1} />)
  expect(screen.queryByRole('img')).toBeNull()
})

it('内螺纹显示钻尖和两侧终止线，切换外螺纹后使用整条终止线', () => {
  const { rerender } = render(<StemFeaturePreview recipe={recipe} index={2} />)
  const inner = checkDetail(recipe, 2, '右端内螺纹剖面预览')
  expect(inner('thread-section').getAttribute('points')!.split(' ')).toHaveLength(13)
  expect(inner('thread-limit-top-cut').getAttribute('data-layer')).toBe('SECTION')
  expect(inner('thread-limit-bottom-cut')).toBeTruthy()
  const sample: StemRecipe = { units: 'mm', segments: [{
    diameter: 24, length: 40,
    thread: { kind: 'external', diameter: 24, pitch: 2, hand: 'left', grade: '6g', length: 16, rootDiameter: 21 },
  }, guide] }
  rerender(<StemFeaturePreview recipe={sample} index={0} />)
  const outer = checkDetail(sample, 0, '左端外螺纹剖面预览')
  expect(outer('thread-limit-cut').getAttribute('data-layer')).toBe('SECTION')
  expect(outer('thread-root-top-cut').getAttribute('data-layer')).toBe('THREAD')
})

it('中心孔入口保留原标签和几何，旧入口不显示其余特征', () => {
  const centerHole = { form: 'B', diameter: 2.5, outerDiameter: 8, seatDiameter: 6.3, depth: 7, tipDepth: 0.75 } as const
  const sample: StemRecipe = { units: 'mm', segments: [{ diameter: 30, length: 50, centerHole }, guide] }
  const { container, rerender } = render(<CenterHolePreview recipe={sample} index={0} />)
  // React 重新挂载时生成独立图案 ID，逐次验证填充引用后比较几何。
  const markup = () => {
    const id = container.querySelector('pattern')?.id
    if (!id) throw new Error('中心孔缺少剖面线图案')
    expect(container.querySelector('[data-layer="HATCH"]')?.getAttribute('fill')).toBe('url(#' + id + ')')
    return container.innerHTML.replaceAll(id, 'section-hatch')
  }
  const previous = markup()
  rerender(<StemFeaturePreview recipe={sample} index={0} />)
  expect(markup()).toBe(previous)
  checkDetail(sample, 0, '左端中心孔剖面预览')
  rerender(<CenterHolePreview recipe={recipe} index={0} />)
  expect(screen.queryByRole('img')).toBeNull()
})
