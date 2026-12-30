// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { inspectionSheet } from '../src/cad-inspection-contract.ts'
import { stemInspection, type StemRecipe } from '../src/cad-stem-manifest.ts'
import { inspectionProjection } from '../src/client/cad-stem-inspection-geometry.ts'
import { StemInspectionView } from '../src/client/cad-stem-inspection-view.tsx'

afterEach(cleanup)

const square = { side: 14, length: 18, angleDegrees: 0 }
const slot = { width: 8, totalLength: 36, depth: 4, offset: 20, face: 'front' as const }
const left = { diameter: 30, length: 50, square }
const guide = { id: 'guide', diameter: 40, length: 90, designation: 'k6', slot }
const right = {
  diameter: 24, length: 40,
  thread: {
    kind: 'internal', hand: 'right', diameter: 8, pitch: 1.25, grade: '6H', length: 12,
    drillDepth: 16, drillDiameter: 6.8, tipDepth: 2,
  },
} as const
const sample: StemRecipe = { units: 'mm', segments: [left, guide, right] }

function selection(dimensionId: string, recipe = sample, index = 0) {
  const sheet = stemInspection(recipe, 'stem')
  const target = sheet.characteristics.find(item => item.dimensionId === dimensionId)
  if (!target) throw new Error('缺少检验特性 ' + dimensionId)
  const name = sheet.features.find(feature => feature.id === target.featureId)?.name
  const positions = target.positions.map(point => ({
    ...point, label: 'angleDegrees' in point ? `对边 ${String(point.angleDegrees)}°` : name,
  }))
  const item = inspectionSheet.shape.characteristics.element.parse({
    ...target, positions, readback: null, toleranceSource: null, views: ['主视图'],
  })
  return { recipe, item, position: item.positions[index], onSegment: vi.fn() }
}

function segment(index: number) {
  return screen.getByRole('button', { name: '轴段 ' + String(index) })
}

function measurement() {
  const points = screen.getByRole('img').querySelector('polyline[stroke-width="2"]')?.getAttribute('points')
  if (!points) throw new Error('未定位尺寸')
  return points.split(' ').map(pair => pair.split(',').map(Number))
}

it('复用出图轮廓、槽端圆弧及内螺纹钻尖，支持点击与键盘逐段选择', async () => {
  const onSegment = vi.fn()
  const { container } = render(<StemInspectionView recipe={sample} item={undefined} position={undefined} onSegment={onSegment} />)
  const svg = screen.getByRole('group', { name: '阀杆检验投影' })
  expect(svg.getAttribute('width')).toBe('100%')
  expect(svg.getAttribute('height')).toBe('100%')
  expect(container.querySelector('[data-entity-id="stem-profile"]')?.getAttribute('points'))
    .toContain('0,7 18,7 18,15 50,15 50,20 140,20 140,12 180,12')
  expect(container.querySelectorAll('path')).toHaveLength(2)
  expect(container.querySelector('path')?.getAttribute('d')).toContain('A 4 4 0 0 1')
  expect(container.querySelector('polyline[data-layer="HIDDEN"]')?.getAttribute('points')).toContain('162,0')
  expect(segment(1).getAttribute('points')).toContain('0,7 18,7 18,15')
  expect(screen.queryByRole('img')).toBeNull()
  fireEvent.click(segment(3))
  segment(1).focus()
  fireEvent.keyDown(segment(1), { key: 'Enter' })
  fireEvent.keyDown(segment(1), { key: 'ArrowRight' })
  await waitFor(() => { expect(document.activeElement).toBe(segment(2)) })
  fireEvent.keyDown(segment(2), { key: ' ' })
  fireEvent.keyUp(segment(2), { key: ' ' })
  expect(onSegment.mock.calls).toEqual([[2], [0], [1]])
})

it('按稳定 ID 定位避开键槽的轴径、段长与参考总长，旧图无需回读值', () => {
  const props = selection('segment-guide-diameter')
  const { rerender } = render(<StemInspectionView {...props} />)
  expect(segment(2).getAttribute('aria-pressed')).toBe('true')
  expect(screen.getByRole('img').getAttribute('data-position-id')).toBe(props.position?.id)
  expect(measurement()[0]).toEqual([123, -20])
  expect(measurement().at(-1)).toEqual([123, 20])
  expect(screen.queryByText(/40|回读/u)).toBeNull()
  rerender(<StemInspectionView {...selection('segment-guide-length')} />)
  expect(measurement()).toEqual([[50, -20], [50, -30], [140, -30], [140, -20]])
  rerender(<StemInspectionView {...selection('total-length')} />)
  expect(measurement()).toEqual([[0, -7], [0, -40], [180, -40], [180, -12]])
  expect(screen.queryByRole('button', { pressed: true })).toBeNull()
  expect(screen.getByRole('img').hasAttribute('data-position-id')).toBe(false)
})

it('外圆粗糙度只高亮圆轴上缘，避开两端方头、台阶和外螺纹', () => {
  const roughness = { parameter: 'Ra', value: 1.6, unit: 'μm', removal: 'required' } as const
  const recipe: StemRecipe = { units: 'mm', segments: [
    { ...left, roughness }, { ...guide, roughness }, { ...left, length: 40, roughness },
  ] }
  const first = selection('segment-1-roughness', recipe)
  expect(first.item.positions).toHaveLength(1)
  const { rerender } = render(<StemInspectionView {...first} />)
  expect(measurement()).toEqual([[18, 15], [50, 15]])
  const mark = screen.getByRole('img', { name: first.item.name })
  expect(mark.querySelector('circle')).toBeNull()
  expect(mark.querySelectorAll('line')).toHaveLength(9)
  expect(mark.querySelector('text')?.textContent).toBe('Ra 1.6')
  expect(screen.queryByText(first.item.name)).toBeNull()
  expect(segment(1).getAttribute('fill-opacity')).toBe('0')
  const middle = selection('segment-guide-roughness', recipe)
  rerender(<StemInspectionView {...middle} />)
  expect(segment(2).getAttribute('aria-pressed')).toBe('true')
  expect(screen.getByRole('img').getAttribute('data-position-id')).toBe(middle.position?.id)
  expect(measurement()).toEqual([[50, 20], [140, 20]])
  rerender(<StemInspectionView {...selection('segment-3-roughness', recipe)} />)
  expect(measurement()).toEqual([[140, 15], [162, 15]])
  const threaded: StemRecipe = { units: 'mm', segments: [left, guide, {
    ...right, roughness,
    thread: { kind: 'external', diameter: 24, pitch: 2, hand: 'right', grade: '6g', length: 16, rootDiameter: 21 },
  }] }
  rerender(<StemInspectionView {...selection('segment-3-roughness', threaded)} />)
  expect(measurement()).toEqual([[140, 12], [164, 12]])
  rerender(<StemInspectionView {...selection('segment-3-diameter', threaded)} />)
  expect(screen.queryByText('Ra 1.6')).toBeNull()
  expect(screen.getByRole('img').querySelector('line')).toBeNull()
  rerender(<StemInspectionView {...middle} recipe={sample} />)
  expect(screen.queryByRole('img')).toBeNull()
  expect(screen.queryByRole('button', { pressed: true })).toBeNull()
})

it('两组方头测点在端视中相互垂直，右端按沿 +X 的角度定义镜像', () => {
  const props = selection('stem-detail-1-square-side-dimension')
  const { rerender } = render(<StemInspectionView {...props} />)
  const horizontal = measurement()
  expect(horizontal[1]![0]! - horizontal[0]![0]!).toBe(14)
  expect(horizontal[1]![1]).toBe(horizontal[0]![1])
  rerender(<StemInspectionView {...props} position={props.item.positions[1]} />)
  expect(screen.getByRole('img', { name: '对边 90°' })).toBeDefined()
  const vertical = measurement()
  expect(vertical[1]![0]).toBeCloseTo(vertical[0]![0]!)
  expect(vertical[1]![1]! - vertical[0]![1]!).toBe(14)
  const rotated = { ...left, square: { ...square, angleDegrees: 30 } }
  rerender(<StemInspectionView {...selection('stem-detail-2-square-side-dimension', {
    units: 'mm', segments: [guide, rotated],
  })} />)
  const mirrored = measurement()
  expect(mirrored[1]![0]! - mirrored[0]![0]!).toBeCloseTo(-7 * Math.sqrt(3))
  expect(mirrored[1]![1]! - mirrored[0]![1]!).toBeCloseTo(7)
})

it('槽端参考半径从右半圆圆心高亮到箭头点，切换槽宽后取消高亮', () => {
  const props = selection('stem-detail-2-slot-radius-dimension')
  const view = inspectionProjection(sample).views.find(row => row.id === props.item.featureId)
  const radius = view?.entities.find(row => row.type === 'radius_dimension')
  if (!radius) throw new Error('缺少槽端半径标注')
  const { rerender } = render(<StemInspectionView {...props} />)
  const detail = screen.getByRole('img', { name: '槽端半径' })
  expect(segment(2).getAttribute('aria-pressed')).toBe('true')
  expect(detail.hasAttribute('data-position-id')).toBe(false)
  const line = measurement()
  expect(line).toEqual([radius.center, radius.point])
  const [x, y] = line[1]!
  expect(Math.hypot(x! - radius.center[0], y! - radius.center[1])).toBeCloseTo(4, 9)
  expect(x).toBeGreaterThanOrEqual(radius.center[0])
  const right = 'path[data-entity-id="stem-detail-2-slot-right-arc-plan"]'
  const left = 'path[data-entity-id="stem-detail-2-slot-left-arc-plan"]'
  expect(detail.querySelector(right)?.hasAttribute('stroke')).toBe(true)
  expect(detail.querySelector(left)?.hasAttribute('stroke')).toBe(false)
  rerender(<StemInspectionView {...selection('stem-detail-2-slot-width-dimension')} />)
  expect(screen.getByRole('img').querySelector(right)?.hasAttribute('stroke')).toBe(false)
  expect(measurement()).toHaveLength(4)
})

it('槽深定位到横剖，切换到内螺纹有效长度和钻尖时分别取自己的尺寸线', () => {
  const { rerender } = render(<StemInspectionView {...selection('stem-detail-2-slot-depth-dimension')} />)
  expect(screen.getByRole('img').querySelector('path[data-layer="SECTION"]')?.getAttribute('d')).toContain('A 20 20 0 1 1')
  const depth = measurement()
  expect(depth[2]![0]! - depth[1]![0]!).toBe(4)
  for (const [field, length] of [['length', 12], ['drillDepth', 16], ['tipDepth', 2]] as const) {
    rerender(<StemInspectionView {...selection(`stem-detail-3-thread-${field}-dimension`)} />)
    expect(segment(3).getAttribute('aria-pressed')).toBe('true')
    const line = measurement()
    expect(line[1]![0]! - line[2]![0]!).toBe(length)
  }
  rerender(<StemInspectionView {...selection('stem-detail-3-thread-note-1')} />)
  expect(screen.getByRole('img').querySelector('polyline[stroke-width="2"]')).toBeNull()
})

it('改版重算轴肩与外螺纹小径，旧版内螺纹测点不会落到外螺纹上', () => {
  const old = selection('stem-detail-3-thread-length-dimension')
  const revised: StemRecipe = { units: 'mm', segments: [left, { ...guide, length: 100, diameter: 42 }, {
    diameter: 24, length: 40,
    thread: { kind: 'external', diameter: 24, pitch: 2, hand: 'left', grade: '6g', length: 16, rootDiameter: 21 },
  }] }
  const { rerender, container } = render(<StemInspectionView {...old} />)
  rerender(<StemInspectionView {...old} recipe={revised} />)
  expect(screen.queryByRole('img')).toBeNull()
  expect(container.querySelector('[data-entity-id="stem-profile"]')?.getAttribute('points')).toContain('150,21 150,12 190,12')
  expect(container.querySelector('[data-layer="HIDDEN"]')).toBeNull()
  expect(container.querySelector('[data-layer="THREAD"]')?.getAttribute('x2')).toBe('174')
  rerender(<StemInspectionView {...selection('stem-detail-3-thread-rootDiameter-dimension', revised)} />)
  const root = measurement()
  expect(root[2]![1]! - root[1]![1]!).toBe(21)
})
