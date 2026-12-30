// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it } from 'vitest'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import { flangeInstanceId } from '../src/cad-flange.ts'
import type { InspectionItem, InspectionSheet } from '../src/cad-inspection-contract.ts'
import { measurementDesignOf, measurementRequest, type MeasurementRecord } from '../src/cad-measurement-contract.ts'
import { FlangeWorkspace } from '../src/client/cad-flange-workspace.tsx'
import { button, click, first, jobId, recipe, workspaceApi } from './cad-flange-workspace.fixture.ts'

const measurements = workspaceApi()
const sessionId = 'flange-inspection'
const itemId = jobId + '/holeDiameter'
const scope = { operation: '钻孔', batch: 'B-1', piece: '01' }
const reading = '实测值 (mm)'

function point(index: number) {
  const holeId = flangeInstanceId(index, recipe.holeCount)
  return { id: itemId + '/' + holeId, instanceId: holeId, holeId, label: '通孔 ' + String(index + 1) }
}

const hole: InspectionItem = {
  id: itemId, name: '通孔直径', featureId: 'holes', statement: '4 个 Ø18 通孔', unit: 'mm', nominal: 18,
  reference: false, designation: null, lowerLimit: null, upperLimit: null, toleranceSource: null,
  source: { path: 'flange.recipe.holeDiameter', original: null, status: '待核对原始要求' },
  review: '待工程复核', views: ['端视图'], dimensionId: 'hole-dimension', readback: null,
  positions: Array.from({ length: recipe.holeCount }, (_, index) => point(index)),
}
const sheet: InspectionSheet = {
  drawingId: jobId, versionId: jobId, part: 'flange', ruleVersion: 'flange-end-view/1', characteristics: [hole],
}
const api = {
  async cadDrawing(request: unknown) {
    if (request && typeof request === 'object' && 'action' in request) {
      if (request.action === 'rating-read') return { drawingId: jobId, rating: null }
      if (request.action === 'inspection-read') return sheet
    }
    return measurements(request)
  },
}

function target(piece: string, index: number) {
  return { jobId, itemId, positionId: point(index).id, scope: { ...scope, piece } }
}

function history(piece: string, index: number, rows: MeasurementRecord[] = []) {
  return { ...target(piece, index), page: 1, total: rows.length, rows }
}

function receipt(request: unknown): MeasurementRecord {
  const parsed = measurementRequest.parse(request)
  if (parsed.action !== 'measurement-save') throw new Error('预期保存实测记录')
  const { action: _action, sessionId: _sessionId, ...submission } = parsed
  return {
    ...submission, id: randomUUID(), design: measurementDesignOf(sheet, hole, point(0)), operatorId: '12',
    createdAt: '2026-12-27T09:00:00Z', reason: 'EXPIRED',
  }
}

function fill(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
}

function observe(value: string) {
  fill('量具', '内径表')
  fill('量具编号', 'G-05')
  fill('有效期至', '2025-01-01')
  fill('测量环境', '20℃')
  fill(reading, value)
}

async function open() {
  measurements.mockResolvedValueOnce(history('01', 0))
  render(<FlangeWorkspace api={api} sessionId={sessionId} initial={first} versions={[first]} />)
  click('查看图纸')
  fireEvent.click(await screen.findByRole('tab', { name: '检验特性' }))
  fireEvent.click(await screen.findByRole('button', { name: '实测记录' }))
  await screen.findByLabelText('工序')
  fill('工序', scope.operation)
  fill('批次', scope.batch)
  fill('件号', scope.piece)
  expect(measurements).not.toHaveBeenCalled()
  click('查看测点')
  await screen.findByLabelText(reading)
  expect(measurements).toHaveBeenCalledExactlyOnceWith({ action: 'measurement-history', sessionId, ...target('01', 0), page: 1 })
}

it('切换工件只读取新件，保存后沿用工件进入下一通孔的空表', async () => {
  await open()
  measurements.mockResolvedValueOnce(history('02', 0))
    .mockImplementationOnce(request => Promise.resolve(receipt(request)))
    .mockResolvedValueOnce(history('02', 1))
  click('切换工件')
  fill('件号', '02')
  click('查看测点')
  await screen.findByLabelText(reading)
  expect(measurements).toHaveBeenCalledTimes(2)
  expect(measurements).toHaveBeenLastCalledWith({ action: 'measurement-history', sessionId, ...target('02', 0), page: 1 })
  observe('+18.0050')
  click('保存并转下一测点')
  await screen.findByText('上一测点已保存，待复核')
  await screen.findByLabelText(reading)
  expect(measurements.mock.calls[2]?.[0]).toMatchObject({
    action: 'measurement-save', sessionId, ...target('02', 0), previousId: null,
    input: { instrument: '内径表', gaugeId: 'G-05', validUntil: '2025-01-01', environment: '20℃',
      reading: { kind: 'NUMBER', value: '+18.0050' } },
  })
  expect(measurements).toHaveBeenCalledTimes(4)
  expect(measurements).toHaveBeenLastCalledWith({ action: 'measurement-history', sessionId, ...target('02', 1), page: 1 })
  expect(screen.getByText('通孔直径 · 通孔 2 · 名义值 18 mm')).toBeDefined()
  expect(screen.getByText('钻孔 · 批次 B-1 · 件号 02')).toBeDefined()
  for (const label of ['量具', '量具编号', '有效期至', '测量环境', reading]) {
    expect(screen.getByLabelText(label)).toHaveProperty('value', '')
  }
  expect(button('保存')).toHaveProperty('disabled', true)
})

it('保存失败后刷新发现新记录，先放弃旧草稿返回历史，再按最新记录复测', async () => {
  await open()
  measurements.mockRejectedValueOnce(new Error('已有其他实测记录，请刷新。'))
  observe('18.0020')
  click('保存')
  await screen.findByText('已有其他实测记录，请刷新。')
  const failed = receipt(measurements.mock.calls[1]?.[0])
  const newer: MeasurementRecord = {
    ...failed, requestId: randomUUID(), operatorId: '35',
    input: { ...failed.input, reading: { kind: 'NUMBER', value: '18.0030' } },
  }
  measurements.mockResolvedValueOnce(history('01', 0, [newer]))
    .mockImplementationOnce(request => Promise.resolve(receipt(request)))
  click('刷新')
  await screen.findByText('已有新记录，请返回历史核对后再复测。')
  expect(screen.getByLabelText(reading)).toHaveProperty('value', '18.0020')
  expect(button('保存')).toHaveProperty('disabled', true)
  expect(button('保存并转下一测点')).toHaveProperty('disabled', true)
  click('返回历史')
  click('放弃并返回')
  expect(screen.getByText('18.0030 mm')).toBeDefined()
  expect(measurements).toHaveBeenCalledTimes(3)
  click('新增复测')
  expect(screen.getByLabelText(reading)).toHaveProperty('value', '')
  observe('18.0040')
  click('保存')
  await screen.findByText('实测已保存')
  const saved = receipt(measurements.mock.calls[3]?.[0])
  expect(saved.previousId).toBe(newer.id)
  expect(saved.requestId).not.toBe(failed.requestId)
  const rows = screen.getAllByRole('article')
  expect(rows).toHaveLength(2)
  expect(rows[0]?.textContent).toContain('复测18.0040 mm待复核')
  expect(rows[1]?.textContent).toContain('首测18.0030 mm待复核')
})

it('未保存时可继续录入，明确放弃后才切件或关闭', async () => {
  await open()
  fill(reading, '18.01')
  click('切换工件')
  expect(screen.getByRole('alert').textContent).toContain('未保存')
  click('继续录入')
  expect(screen.getByLabelText(reading)).toHaveProperty('value', '18.01')
  click('切换工件')
  click('放弃并切换')
  expect(screen.getByLabelText('件号')).toHaveProperty('value', '01')
  click('取消')
  expect(screen.getByLabelText(reading)).toHaveProperty('value', '')
  fill(reading, '18.02')
  click('关闭')
  click('放弃并关闭')
  await screen.findByRole('button', { name: '实测记录' })
  expect(screen.queryByLabelText(reading)).toBeNull()
  expect(measurements).toHaveBeenCalledTimes(1)
})
