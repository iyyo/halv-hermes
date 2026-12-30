// @vitest-environment jsdom
import { randomUUID } from 'node:crypto'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { inspectionSheet } from '../src/cad-inspection-contract.ts'
import { measurementDesignOf, measurementPage, type MeasurementRecord } from '../src/cad-measurement-contract.ts'
import { stemInspection, stemRecipe } from '../src/cad-stem-manifest.ts'
import { MeasurementHistory } from '../src/client/cad-measurement-history.tsx'

afterEach(cleanup)

const recipe = stemRecipe.parse({ units: 'mm', segments: [
  { diameter: 30, length: 50, thread: {
    kind: 'internal', diameter: 8, pitch: 1.25, grade: '6H', hand: 'right', length: 12,
    drillDiameter: 6.8, drillDepth: 16, tipDepth: 0,
  } },
  { diameter: 24, length: 40, thread: {
    kind: 'external', diameter: 24, pitch: 2, grade: '6g6g', hand: 'left', length: 16, rootDiameter: 21,
  } },
] })

function saved(kind: 'internal' | 'external', parameter = 'pitch'): MeasurementRecord {
  const manifest = stemInspection(recipe, randomUUID(), undefined, true)
  const characteristics = manifest.characteristics.map(row => ({
    ...row, readback: null, toleranceSource: null, views: ['主视图'],
    positions: row.positions.map(point => ({ ...point, label: row.name })),
  }))
  const sheet = inspectionSheet.parse({ ...manifest, part: 'stem', characteristics })
  const item = sheet.characteristics.find(row => row.featureId.endsWith('-' + kind)
    && row.source.path.endsWith('.thread.' + parameter))
  const position = item?.positions[0]
  if (!item || !position) throw new Error('缺少螺纹测点')
  return {
    jobId: randomUUID(), itemId: item.id, positionId: position.id,
    scope: { operation: '检验', batch: 'B-1', piece: 'P-1' },
    id: randomUUID(), requestId: randomUUID(), previousId: null, operatorId: '1024',
    createdAt: '2026-12-27T09:00:00Z', reason: 'RULE_PENDING',
    design: measurementDesignOf(sheet, item, position),
    input: {
      instrument: kind === 'internal' ? '螺纹塞规' : '螺纹环规', gaugeId: 'T-007',
      validUntil: '2027-01-01', environment: null, reading: { kind: 'GAUGE', go: true, noGo: false },
    },
  }
}

function history(first: MeasurementRecord, repeat?: MeasurementRecord) {
  const { jobId, itemId, positionId, scope } = first
  const rows = repeat ? [repeat, first] : [first]
  const page = measurementPage.parse({ jobId, itemId, positionId, scope, rows, page: 1, total: rows.length })
  return <MeasurementHistory page={page} onPage={vi.fn()} disabled={false} />
}

it.each([
  ['internal', 'M8×1.25-6H 右旋', '螺纹塞规'],
  ['external', 'M24×2-6g6g 左旋', '螺纹环规'],
] as const)('%s 螺距沿用当次代号，通止结果不推断合格', (kind, specification, instrument) => {
  const first = saved(kind)
  const { design } = first
  render(history(first))
  expect(screen.getByText('螺距 ' + String(design.nominal) + ' mm · 螺纹代号标注 ' + specification)).toBeDefined()
  expect(screen.queryByText(/CAD 回读|待回读|合格/u)).toBeNull()
  expect(screen.getByText('通端 通过 · 止端 不通过')).toBeDefined()
  expect(screen.getByText(instrument + ' · 编号 T-007 · 有效期至 2027-01-01')).toBeDefined()
  expect(screen.getByText('待复核')).toBeDefined()
  expect(screen.getByText('判定规则待签核')).toBeDefined()
  fireEvent.click(screen.getByRole('button', { name: '图纸依据' }))
  expect(screen.getByText(design.statement + ' · ' + design.positionLabel)).toBeDefined()
  expect(screen.getByText('规则版本 ' + design.ruleVersion)).toBeDefined()
})

it('量具已含完整规格时仅显示一次，保留原始量具记录及两个不通过', () => {
  const first = saved('internal')
  first.input.instrument = '螺纹塞规 M8×1.25-6H 右旋'
  first.input.reading = { kind: 'GAUGE', go: false, noGo: false }
  render(history(first))
  expect(screen.getByText('螺距 1.25 mm · 螺纹代号标注')).toBeDefined()
  expect(screen.getAllByText(/M8×1\.25-6H 右旋/u)).toHaveLength(1)
  expect(screen.getByText('螺纹塞规 M8×1.25-6H 右旋 · 编号 T-007 · 有效期至 2027-01-01')).toBeDefined()
  expect(screen.getByText('通端 不通过 · 止端 不通过')).toBeDefined()
  expect(screen.getByText('待复核')).toBeDefined()
})

it('复测按各自快照展开，保留旧量具名称、编号和相反的通止结果', () => {
  const first = saved('internal')
  first.input.instrument = '车间塞规 A'
  const repeat: MeasurementRecord = {
    ...first, id: randomUUID(), requestId: randomUUID(), previousId: first.id, reason: 'EXPIRED',
    createdAt: '2026-12-28T10:00:00Z',
    design: { ...first.design, statement: first.design.statement.replace('右旋', '左旋'), ruleVersion: 'stem/2' },
    input: { ...first.input, instrument: '螺纹塞规', gaugeId: 'T-008', validUntil: '2026-12-27',
      reading: { kind: 'GAUGE', go: false, noGo: true } },
  }
  render(history(first, repeat))
  const [later, earlier] = screen.getAllByRole('article')
  if (!later || !earlier) throw new Error('缺少首测或复测')
  expect(earlier.textContent).toContain('车间塞规 A · 编号 T-007')
  expect(earlier.textContent).toContain('M8×1.25-6H 右旋')
  expect(earlier.textContent).toContain('通端 通过 · 止端 不通过')
  expect(later.textContent).toContain('螺纹塞规 · 编号 T-008')
  expect(later.textContent).toContain('M8×1.25-6H 左旋')
  expect(later.textContent).toContain('通端 不通过 · 止端 通过')
  expect(later.textContent).toContain('量具已过期')
  fireEvent.click(within(later).getByRole('button', { name: '图纸依据' }))
  expect(later.textContent).toContain(repeat.design.statement)
  expect(earlier.textContent).not.toContain('stem/2')
  expect(screen.getAllByText('待复核')).toHaveLength(2)
  expect(screen.queryByText(/合格/u)).toBeNull()
})

it('旧底孔直径的说明含螺纹代号时仍显示独立 CAD 尺寸和实测尾零', () => {
  const first = saved('internal', 'drillDiameter')
  first.design.cadValue = 6.8
  first.input.reading = { kind: 'NUMBER', value: '6.8010' }
  first.input.instrument = '内径千分尺'
  render(history(first))
  expect(screen.getByText('名义值 6.8 mm · CAD 回读 6.8 mm')).toBeDefined()
  expect(screen.getByText('6.8010 mm')).toBeDefined()
  expect(screen.queryByText(/螺纹代号标注/u)).toBeNull()
})
