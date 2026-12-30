// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { inspectionSheet } from '../src/cad-inspection-contract.ts'
import { stemInspection, type StemRecipe } from '../src/cad-stem-manifest.ts'
import { inspectionProjection } from '../src/client/cad-stem-inspection-geometry.ts'
import { StemFeaturePreview, StemInspectionView } from '../src/client/cad-stem-inspection-view.tsx'

afterEach(cleanup)

const recipe: StemRecipe = { units: 'mm', segments: [
  { diameter: 24, length: 40, thread: {
    kind: 'external', diameter: 24, pitch: 2, grade: '6g6g', hand: 'left', length: 16, rootDiameter: 21,
  } },
  { diameter: 40, length: 90 },
  { diameter: 30, length: 50, thread: {
    kind: 'internal', diameter: 8, pitch: 1.25, grade: '6H', hand: 'right', length: 12,
    drillDiameter: 6.8, drillDepth: 16, tipDepth: 2,
  } },
] }

function selection(segment: number, parameter: string) {
  const sheet = stemInspection(recipe, 'stem')
  const prefix = 'stem-detail-' + String(segment) + '-thread-'
  const target = sheet.characteristics.find(row => row.featureId.startsWith(prefix) && row.parameter === parameter)
  if (!target) throw new Error('缺少螺纹特性 ' + parameter)
  const label = sheet.features.find(feature => feature.id === target.featureId)?.name
  const item = inspectionSheet.shape.characteristics.element.parse({
    ...target, positions: target.positions.map(point => ({ ...point, label })),
    readback: null, toleranceSource: null, views: ['主视图'],
  })
  return { recipe, item, position: item.positions[0], onSegment: vi.fn() }
}

it.each([
  [1, '轴段 1 · 左端外螺纹', 'M24×2-6g6g 左旋'],
  [3, '轴段 3 · 右端内螺纹', 'M8×1.25-6H 右旋'],
] as const)('轴段 %i 螺距直接使用本端 CAD 注法和插入点，切换后移除', (segment, title, spec) => {
  const props = selection(segment, 'pitch')
  const { rerender, container } = render(<StemInspectionView {...props} />)
  const image = screen.getByRole('img', { name: title + ' · 螺距 · ' + spec })
  const id = 'stem-detail-' + String(segment) + '-thread-note-1'
  const view = inspectionProjection(recipe).views.find(row => row.index === segment - 1)
  const note = view?.entities.find(row => row.id === id)
  if (note?.type !== 'text') throw new Error('未找到出图注法')
  const text = screen.getByText(spec)
  expect(image.contains(text)).toBe(true)
  expect(text.getAttribute('data-entity-id')).toBe(id)
  expect(text.getAttribute('data-layer')).toBe('NOTES')
  expect(text.textContent).toBe(note.text)
  expect(Number(text.getAttribute('x'))).toBe(note.insert[0])
  expect(-Number(text.getAttribute('y'))).toBe(note.insert[1])
  expect(text.getAttribute('transform')).toBe('scale(1 -1)')
  expect(image.querySelector('polyline[stroke-width="2"]')).toBeNull()
  expect(container.textContent?.split(spec)).toHaveLength(2)
  rerender(<StemInspectionView {...selection(segment, 'length')} />)
  expect(screen.queryByText(spec)).toBeNull()
  expect(screen.getByRole('img').querySelector('polyline[stroke-width="2"]')).toBeTruthy()
})

it.each([
  [1, 'diameter', '螺纹公称直径'], [1, 'length', '有效螺纹长度'], [1, 'rootDiameter', '外螺纹小径'],
  [3, 'diameter', '螺纹公称直径'], [3, 'length', '有效螺纹深度'], [3, 'drillDiameter', '底孔直径'],
  [3, 'drillDepth', '底孔圆柱深度'], [3, 'tipDepth', '钻尖深度'],
] as const)('轴段 %i 的 %s 定位标题明确标出 %s', (segment, parameter, name) => {
  const props = selection(segment, parameter)
  const title = segment === 1 ? '轴段 1 · 左端外螺纹' : '轴段 3 · 右端内螺纹'
  const label = title + ' · ' + name
  render(<StemInspectionView {...props} />)
  expect(screen.getByRole('img', { name: label }).getAttribute('data-dimension-id')).toBe(props.item.dimensionId)
  expect(screen.getByText(label)).toBeTruthy()
})

it('完整测点标题避免重复注法，编辑预览仍只绘制轮廓', () => {
  const props = selection(3, 'pitch')
  const label = '轴段 3 · 右端内螺纹 · 螺距 · M8×1.25-6H 右旋'
  const positions = props.item.positions.map(point => ({ ...point, label }))
  const { container, rerender } = render(<StemInspectionView {...props}
    item={{ ...props.item, positions }} position={positions[0]} />)
  expect(screen.getByRole('img', { name: label })).toBeTruthy()
  expect(container.textContent).toBe(label)
  rerender(<StemFeaturePreview recipe={recipe} index={2} />)
  expect(screen.getByRole('img', { name: '右端内螺纹剖面预览' }).querySelector('text')).toBeNull()
})
