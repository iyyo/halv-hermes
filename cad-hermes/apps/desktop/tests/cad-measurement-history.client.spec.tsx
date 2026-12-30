// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { measurementPage, type MeasurementRecord } from '../src/cad-measurement-contract.ts'
import { MeasurementHistory } from '../src/client/cad-measurement-history.tsx'

afterEach(cleanup)

const target = {
  jobId: 'cf05a601-0cb8-4b73-968b-aa1bb4f25f74',
  itemId: 'stem/segment-2-diameter', positionId: 'stem/segment-2-diameter/segment-2',
  scope: { operation: '精车', batch: 'B-1', piece: 'P-2' },
}
const first: MeasurementRecord = {
  ...target, id: '60e69c6e-c328-427c-aa3f-99f7db1477a5', previousId: null,
  requestId: 'a8546c6b-8325-4eb0-b600-4d380511808c', operatorId: '1024',
  createdAt: '2026-12-27T16:00:01.105Z', reason: 'EXPIRED',
  input: {
    instrument: '外径千分尺', gaugeId: 'G-12', validUntil: '2026-12-27', environment: '20 °C',
    reading: { kind: 'NUMBER', value: '+40.00200' },
  },
  design: {
    drawingId: 'b34673a3-58e7-4e88-a319-fe886b243345', part: 'stem', ruleVersion: 'stem-profile/1',
    featureId: 'segment-2', dimensionId: 'segment-2-diameter', name: '轴径', positionLabel: '轴段 2',
    statement: '轴段 2轴径 Ø40 k6 mm', unit: 'mm', nominal: 40, lowerLimit: 40.002, upperLimit: 40.018,
    cadValue: 39.99999999999999, handle: 'A2',
  },
}
const repeated: MeasurementRecord = {
  ...first, id: 'beda4277-0589-45fe-ab84-20c19dcc13ea', previousId: first.id,
  requestId: '5def59ef-7490-4ae1-b766-b576c2df7802', operatorId: '1025',
  createdAt: '2026-12-27T16:10:00Z', reason: 'RULE_PENDING',
  input: { ...first.input, validUntil: '2027-01-01', reading: { kind: 'NUMBER', value: '40.018000' } },
}

function history(rows: MeasurementRecord[], page = 1, total = rows.length) {
  return measurementPage.parse({ ...target, page, total, rows })
}

it('按服务端顺序展示复测与首测，临界值保留正号和尾零，按当次记录显示复核原因', () => {
  render(<MeasurementHistory page={history([repeated, first])} onPage={vi.fn()} disabled={false} />)
  const rows = screen.getAllByRole('article')
  expect(rows).toHaveLength(2)
  expect(rows[0]?.textContent).toContain('复测40.018000 mm')
  expect(rows[0]?.textContent).toContain('判定规则待签核')
  expect(rows[0]?.textContent).toContain('测量人 1025')
  expect(rows[1]?.textContent).toContain('首测+40.00200 mm')
  expect(rows[1]?.textContent).toContain('量具已过期')
  expect(rows[1]?.textContent).toContain('外径千分尺 · 编号 G-12 · 有效期至 2026-12-27')
  expect(rows[1]?.textContent).toContain('测量人 1024')
  expect(rows[1]?.textContent).toContain('测量环境 20 °C')
  expect(rows[1]?.textContent).toContain('北京时间 2026/12/28 00:00:01')
  expect(rows[1]?.querySelector('time')?.dateTime).toBe(first.createdAt)
  expect(screen.getAllByText('待复核')).toHaveLength(2)
  expect(screen.queryByText(/合格/u)).toBeNull()
  expect(screen.queryByRole('button', { name: '下一页' })).toBeNull()
})

it('图纸依据按记录独立展开，展示原版设计极限、规则和未修约的 CAD 读数', () => {
  render(<MeasurementHistory page={history([repeated, first])} onPage={vi.fn()} disabled={false} />)
  const firstRow = screen.getByText('首测').closest('article')
  if (!firstRow) throw new Error('缺少首测记录')
  const row = within(firstRow)
  expect(row.getByText('名义值 40 mm · CAD 回读 40 mm')).toBeDefined()
  fireEvent.click(row.getByRole('button', { name: '图纸依据' }))
  expect(row.getByText('轴段 2轴径 Ø40 k6 mm · 轴段 2')).toBeDefined()
  expect(row.getByText('下限 40.002 mm')).toBeDefined()
  expect(row.getByText('上限 40.018 mm')).toBeDefined()
  expect(row.getByText('回读原值 39.99999999999999 mm')).toBeDefined()
  expect(row.getByText('句柄 A2')).toBeDefined()
  expect(screen.getAllByText('规则版本 stem-profile/1')).toHaveLength(1)
})

it('阀杆外圆粗糙度的 TEXT 读数显示为图纸标注值，实测值独立保留尾零', () => {
  const dimensionId = 'segment-2-roughness'
  const itemId = first.design.drawingId + '/' + dimensionId
  const point = { ...target, itemId, positionId: itemId + '/segment-2' }
  const record: MeasurementRecord = {
    ...first, ...point,
    input: { ...first.input, instrument: '粗糙度仪', reading: { kind: 'NUMBER', value: '1.420' } },
    design: {
      ...first.design, dimensionId, name: '轴段 2 外圆粗糙度 Ra', statement: '轴段 2 外圆粗糙度 Ra 1.6 μm',
      unit: 'μm', nominal: 1.6, lowerLimit: null, upperLimit: null, cadValue: 1.6, handle: '0A71',
    },
  }
  const page = measurementPage.parse({ ...point, page: 1, total: 1, rows: [record] })
  render(<MeasurementHistory page={page} onPage={vi.fn()} disabled={false} />)
  expect(screen.getByText('名义值 1.6 μm · 图纸标注值 1.6 μm')).toBeDefined()
  expect(screen.getByText('1.420 μm')).toBeDefined()
  expect(screen.queryByText(/CAD 回读/u)).toBeNull()
})

it('分别显示通端和止端的布尔结果，缺少有效期、CAD 回读时仍待复核', () => {
  const record: MeasurementRecord = {
    ...first, reason: 'UNKNOWN_CALIBRATION', design: { ...first.design, cadValue: null, handle: null },
    input: { instrument: '环规', gaugeId: 'R-10', validUntil: null, environment: null,
      reading: { kind: 'GAUGE', go: false, noGo: true } },
  }
  render(<MeasurementHistory page={history([record])} onPage={vi.fn()} disabled={false} />)
  expect(screen.getByText('通端 不通过 · 止端 通过')).toBeDefined()
  expect(screen.getByText('量具有效期未填写')).toBeDefined()
  expect(screen.getByText('名义值 40 mm · CAD 回读 待回读')).toBeDefined()
  expect(screen.getByText('待复核')).toBeDefined()
  expect(screen.queryByText(/合格|过期|测量环境/u)).toBeNull()
})

it('每页十条，按当前页请求相邻页，加载期间锁定翻页', () => {
  const onPage = vi.fn()
  const props = { page: history([repeated], 1, 11), disabled: false, onPage }
  const view = render(<MeasurementHistory {...props} />)
  const previous = screen.getByRole('button', { name: '上一页' })
  const next = screen.getByRole('button', { name: '下一页' })
  expect(previous).toHaveProperty('disabled', true)
  expect(screen.getByText('1 / 2')).toBeDefined()
  fireEvent.click(next)
  expect(onPage).toHaveBeenCalledExactlyOnceWith(2)
  view.rerender(<MeasurementHistory {...props} disabled />)
  fireEvent.click(next)
  expect(onPage).toHaveBeenCalledTimes(1)
  view.rerender(<MeasurementHistory {...props} page={history([first], 2, 11)} />)
  expect(screen.getByText('2 / 2')).toBeDefined()
  expect(next).toHaveProperty('disabled', true)
  expect(screen.getByText('首测')).toBeDefined()
  fireEvent.click(previous)
  expect(onPage).toHaveBeenLastCalledWith(1)
})

it('空页保留未测含义，隐藏历史和翻页操作', () => {
  render(<MeasurementHistory page={history([])} onPage={vi.fn()} disabled={false} />)
  expect(screen.getByText('暂无实测记录')).toBeDefined()
  expect(screen.queryByRole('article')).toBeNull()
  expect(screen.queryByRole('button')).toBeNull()
  expect(screen.queryByText(/待复核|合格/u)).toBeNull()
})
