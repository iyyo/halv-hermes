// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { inspectionSheet, type InspectionItem, type InspectionSheet } from '../src/cad-inspection-contract.ts'
import { stemInspection, stemRecipe } from '../src/cad-stem-manifest.ts'
import { InspectionFields } from '../src/client/cad-inspection-fields.tsx'
import { workspaceApi } from './cad-flange-workspace.fixture.ts'

workspaceApi()
afterEach(cleanup)

const stem = stemRecipe.parse({ units: 'mm', segments: [
  { diameter: 30, length: 50, thread: {
    kind: 'internal', diameter: 8, pitch: 1.25, grade: '6H', hand: 'right', length: 12,
    drillDiameter: 6.8, drillDepth: 16, tipDepth: 2, original: '左端内螺纹M8×1.25-6H右旋',
  } },
  { diameter: 40, length: 90, designation: 'k6' },
  { diameter: 24, length: 40, thread: {
    kind: 'external', diameter: 24, pitch: 2, grade: '6g6g', hand: 'left', length: 16,
    rootDiameter: 21, original: '右端外螺纹M24×2-6g6g左旋',
  } },
] })

function inspection(legacy: boolean) {
  const manifest = stemInspection(stem, 'stem', undefined, legacy)
  const characteristics = manifest.characteristics.map(row => ({
    ...row, readback: null, toleranceSource: null, views: ['主视图'],
    positions: row.positions.map(point => ({ ...point, label: row.name })),
  }))
  return inspectionSheet.parse({ ...manifest, part: 'stem', characteristics })
}

function panel(sheet: InspectionSheet, item: InspectionItem) {
  return <InspectionFields sheet={sheet} item={item} stem={stem} position={item.positions[0]}
    onItem={vi.fn()} onPosition={vi.fn()} />
}

function detail(label: string) {
  return screen.getByText(label, { selector: 'dt' }).nextElementSibling?.textContent
}

it.each([true, false])('内外螺纹独立尺寸与螺距按来源区分，历史清单=%s', (legacy) => {
  const sheet = inspection(legacy)
  const original = structuredClone(sheet)
  const view = render(<></>)
  const dimensions = sheet.characteristics.filter(row => row.source.path.includes('.thread.'))
  expect(dimensions).toHaveLength(10)
  for (const item of dimensions) {
    const internal = item.featureId.endsWith('-internal')
    const grade = internal ? '6H' : '6g6g'
    view.rerender(panel(sheet, item))
    expect(detail('公差')).toBe('待核')
    if (item.source.path.endsWith('.pitch')) {
      expect(detail('螺纹等级')).toBe(grade)
      expect(detail('标注方式')).toBe('螺纹代号标注')
      expect(screen.queryByText('待回读')).toBeNull()
      expect(screen.getByText(item.statement).textContent).toContain(internal ? 'M8×1.25-6H 右旋' : 'M24×2-6g6g 左旋')
    } else {
      expect(item.designation).toBe(legacy ? grade : null)
      expect(screen.queryByText('螺纹等级')).toBeNull()
      expect(view.container.textContent).not.toContain(grade)
      expect(view.container.textContent).toContain(item.name + ' ' + String(item.nominal) + ' mm')
    }
  }
  expect(sheet).toEqual(original)
})

it('旧底孔仍可查原注法，切到轴径保留 k6 和极限尺寸', () => {
  const sheet = inspection(true)
  const drill = sheet.characteristics.find(row => row.source.path.endsWith('.thread.drillDiameter'))
  const shaft = sheet.characteristics.find(row => row.designation === 'k6')
  if (!drill || !shaft) throw new Error('缺少底孔或轴径')
  const view = render(panel(sheet, drill))
  fireEvent.click(screen.getByRole('button', { name: '来源依据' }))
  expect(detail('原注法')).toBe(drill.source.original)
  expect(detail('公差')).toBe('待核')
  view.rerender(panel(sheet, shaft))
  expect(detail('公差')).toContain('k6')
  expect(detail('下限')).toBe('40.002 mm')
  expect(detail('上限')).toBe('40.018 mm')
})
