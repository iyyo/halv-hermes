// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import { expect, it, vi } from 'vitest'
import { flangeInstanceId } from '../src/cad-flange-groups.ts'
import type { InspectionItem, InspectionSheet } from '../src/cad-inspection-contract.ts'
import { measurementDesignOf, measurementRequest } from '../src/cad-measurement-contract.ts'
import { MeasurementEntry } from '../src/client/cad-measurement-entry.tsx'
import { buildMeasurement, emptyMeasurement } from '../src/client/cad-measurement-fields.tsx'
import { button, click, jobId, workspaceApi } from './cad-flange-workspace.fixture.ts'

const cadDrawing = workspaceApi()
const reading = '实测值 (mm)'
const next = '保存并转下一测点'

function fill(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
}

async function open(groupId: string, parameter = 'position.tolerance') {
  const prefix = groupId === 'g1' ? '' : groupId + '-'
  const id = jobId + '/' + (prefix ? groupId + '/' : '') + parameter
  const controlled = parameter === 'position.tolerance'
  const name = controlled ? groupId.toUpperCase() + ' 孔组位置度' : '通孔直径'
  function point(index: number) {
    const holeId = prefix + flangeInstanceId(index, 2)
    return { id: id + '/' + holeId, instanceId: holeId, holeId, label: '通孔 ' + String(index + 1) }
  }
  const position = point(0)
  const item: InspectionItem = {
    id, name, featureId: prefix + 'holes', nominal: controlled ? 0.1 : 18, unit: 'mm',
    statement: controlled ? name + ' Ø0.1 mm · A 基体正面 · B 内孔轴线' : '2 个 Ø18 通孔',
    dimensionId: controlled ? 'position-dimension' : 'hole-dimension', positions: [position, point(1)],
    source: { path: 'flange.recipe.' + parameter, original: null, status: '待核对原始要求' },
    reference: false, designation: null, lowerLimit: null, upperLimit: null, toleranceSource: null,
    review: '待工程复核', views: ['端视图'], readback: null,
  }
  const sheet: InspectionSheet = {
    drawingId: jobId, versionId: jobId, part: 'flange', ruleVersion: 'flange-section/1', characteristics: [item],
  }
  cadDrawing.mockImplementation(async raw => {
    const { action, sessionId: _session, ...target } = measurementRequest.parse(raw)
    if (action === 'measurement-history') return { ...target, total: 0, rows: [] }
    return { ...target, id: randomUUID(), design: measurementDesignOf(sheet, item, position),
      operatorId: '12', createdAt: '2026-12-27T09:00:00Z', reason: 'UNKNOWN_CALIBRATION' }
  })
  render(<MeasurementEntry api={{ cadDrawing }} sessionId="flange" sheet={sheet}
    item={item} position={position} onAdvance={vi.fn()} />)
  click('实测记录')
  await screen.findByLabelText('工序')
  fill('工序', '钻孔')
  fill('批次', 'B-1')
  fill('件号', '01')
  click('查看测点')
  await screen.findByLabelText(reading)
  fill('量具', '三坐标测量机')
  fill('量具编号', 'C-01')
  return { itemId: id, positionId: position.id }
}

it.each(['g1', 'g7'])('%s 孔组位置度在保存前拦截负值，改为 0 后按原值保存', async groupId => {
  const target = await open(groupId)
  expect(screen.queryByRole('combobox', { name: '记录方式' })).toBeNull()
  for (const invalid of ['-0.01', '-0.000000000001', '1e3']) {
    fill(reading, invalid)
    expect(screen.getByRole('alert').textContent).toContain('位置度实测值须为非负十进制数，可填 0')
    expect(screen.getByLabelText(reading).getAttribute('aria-invalid')).toBe('true')
    for (const action of ['保存', next]) {
      expect(button(action)).toHaveProperty('disabled', true)
      click(action)
    }
    expect(cadDrawing).toHaveBeenCalledTimes(1)
  }
  fill(reading, '0')
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.getByLabelText(reading).getAttribute('aria-invalid')).toBe('false')
  expect(button(next)).toHaveProperty('disabled', false)
  click('保存')
  await screen.findByText('实测已保存')
  expect(cadDrawing).toHaveBeenLastCalledWith(expect.objectContaining({
    action: 'measurement-save', ...target, input: expect.objectContaining({ reading: { kind: 'NUMBER', value: '0' } }),
  }))
})

it('位置度保留零值符号和正数尾零，仅接受数值记录', () => {
  const draft = { ...emptyMeasurement, instrument: '三坐标测量机', gaugeId: 'C-01' }
  for (const value of ['0.000', '-0.00', '+0.1230']) {
    expect(buildMeasurement({ ...draft, value }, true)?.reading).toEqual({ kind: 'NUMBER', value })
  }
  expect(buildMeasurement({ ...draft, kind: 'GAUGE', go: true, noGo: false }, true)).toBeUndefined()
})

it('同组孔径仍可输入带负号的原始读数并选择记录方式', async () => {
  await open('g1', 'holeDiameter')
  fill(reading, '-0.010')
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.getByRole('combobox', { name: '记录方式' })).toHaveProperty('disabled', false)
  expect(button('保存')).toHaveProperty('disabled', false)
})
