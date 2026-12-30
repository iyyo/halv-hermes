// @vitest-environment jsdom
import { useState } from 'react'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { buildMeasurement, emptyMeasurement, MeasurementFields } from '../src/client/cad-measurement-fields.tsx'
import { workspaceApi } from './cad-flange-workspace.fixture.ts'

workspaceApi()
const needsAnimate = !('animate' in Element.prototype)
beforeEach(() => {
  if (needsAnimate) Object.defineProperty(Element.prototype, 'animate', { configurable: true, value() {
    const animation = {
      onfinish: null as (() => void) | null, playState: 'finished', finished: Promise.resolve(),
      cancel() { animation.onfinish = null },
      finish() { animation.onfinish?.() },
    }
    queueMicrotask(() => { animation.finish() })
    return animation
  } })
})
afterEach(() => {
  if (needsAnimate) Reflect.deleteProperty(Element.prototype, 'animate')
  vi.useRealTimers()
})

const sample = { ...emptyMeasurement, instrument: '外径千分尺', gaugeId: 'Q-03', value: '+40.0020' }

function Entry({ disabled = false }: { disabled?: boolean }) {
  const [draft, setDraft] = useState(emptyMeasurement)
  const input = buildMeasurement(draft)
  return <>
    <MeasurementFields value={draft} onChange={setDraft} unit="mm" disabled={disabled} />
    <output aria-label="待保存记录">{input && JSON.stringify(input)}</output>
  </>
}

function fill(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
}

async function select(name: string, label: string) {
  const picker = screen.getByRole('combobox', { name })
  fireEvent.click(picker)
  const option = await screen.findByRole('option', { name: label })
  fireEvent.pointerDown(option, { pointerType: 'mouse', button: 0 })
  fireEvent.click(option, { detail: 1 })
  await waitFor(() => {
    expect(picker.textContent, name).toContain(label)
    expect(picker.getAttribute('aria-expanded'), name).toBe('false')
    // A refocused Base UI picker keeps hidden options mounted for typeahead.
    expect(screen.queryByRole('listbox'), name).toBeNull()
  })
}

it('录入保留正负号、前导零和尾零，可选项显式为空', () => {
  for (const value of ['+40.0020', '-000.01000', '0', '-0.00', '+123456789012.123456789012']) {
    expect(buildMeasurement({ ...sample, value, instrument: ' 外径千分尺 ', gaugeId: ' Q-03 ', environment: '  ' }))
      .toEqual({ instrument: '外径千分尺', gaugeId: 'Q-03', validUntil: null, environment: null, reading: { kind: 'NUMBER', value } })
  }
})

it('拒绝空量具、无编号、超长字段、无效日期与非法十进制原值', () => {
  expect(buildMeasurement(emptyMeasurement)).toBeUndefined()
  for (const patch of [{ instrument: '  ' }, { gaugeId: '' }, { instrument: '尺'.repeat(65) }, { gaugeId: 'A'.repeat(65) },
    { environment: 'a'.repeat(257) }, { validUntil: '2026-02-29' }, { validUntil: '2026-1-1' }]) {
    expect(buildMeasurement({ ...sample, ...patch })).toBeUndefined()
  }
  for (const value of ['', ' ', '1.', '.1', '1e3', '+', ' 10', '1,50', '1234567890123', '-1.1234567890123']) {
    expect(buildMeasurement({ ...sample, value })).toBeUndefined()
  }
})

it('通端和止端各须选择，两个不通过也保留为实测结果', () => {
  const gauge = { ...sample, kind: 'GAUGE' as const, value: '1e3' }
  expect(buildMeasurement({ ...gauge, go: false })).toBeUndefined()
  expect(buildMeasurement({ ...gauge, noGo: true })).toBeUndefined()
  expect(buildMeasurement({ ...gauge, go: false, noGo: false })?.reading).toEqual({ kind: 'GAUGE', go: false, noGo: false })
})

it('按北京时间提示过期，有效期当天及缺失时均可记录', () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-27T16:00:00Z'))
  render(<Entry />)
  fill('量具', sample.instrument)
  fill('量具编号', sample.gaugeId)
  fill('测量环境', ' 温度 20 °C ')
  fill('实测值 (mm)', sample.value)
  const output = screen.getByLabelText('待保存记录')
  expect(screen.getByText(/未填写有效期/u)).toBeDefined()
  expect(output.textContent).toContain('"validUntil":null')
  fill('有效期至', '2026-12-27')
  expect(screen.getByText(/量具已过期/u)).toBeDefined()
  expect(output.textContent).toContain('"validUntil":"2026-12-27"')
  expect(output.textContent).toContain('"environment":"温度 20 °C"')
  fill('有效期至', '2026-12-28')
  expect(screen.queryByText(/量具已过期/u)).toBeNull()
  expect(output.textContent).toContain('"value":"+40.0020"')
  expect(screen.queryByText(/合格/u)).toBeNull()
})

it('切换方式保留草稿，只提交当前方式完整的读数，忙时禁用全部控件', async () => {
  const view = render(<Entry />)
  const output = screen.getByLabelText('待保存记录')
  fill('量具', '螺纹塞规')
  fill('量具编号', 'G-01')
  fill('实测值 (mm)', '1e3')
  expect(output.textContent).toBe('')
  expect(screen.getByRole('alert').textContent).toContain('十进制')
  fill('实测值 (mm)', '-0.0500')
  expect(screen.queryByRole('alert')).toBeNull()
  expect(output.textContent).toContain('"value":"-0.0500"')
  await select('记录方式', '通止规')
  expect(screen.queryByLabelText('实测值 (mm)')).toBeNull()
  expect(screen.getAllByText('请选择')).toHaveLength(2)
  expect(output.textContent).toBe('')
  await select('通端', '通过')
  expect(output.textContent).toBe('')
  await select('止端', '不通过')
  expect(output.textContent).toContain('"reading":{"kind":"GAUGE","go":true,"noGo":false}')
  expect(output.textContent).not.toContain('-0.0500')
  await select('记录方式', '数值')
  expect(screen.getByLabelText('实测值 (mm)')).toHaveProperty('value', '-0.0500')
  expect(output.textContent).not.toContain('noGo')
  await select('记录方式', '通止规')
  expect(screen.getByLabelText('止端').textContent).toContain('不通过')
  view.rerender(<Entry disabled />)
  for (const label of ['量具', '量具编号', '有效期至', '测量环境', '记录方式', '通端', '止端']) {
    expect(screen.getByLabelText(label)).toHaveProperty('disabled', true)
  }
})

it('按图纸传入的单位标识锁定中的数值', () => {
  render(<MeasurementFields value={sample} disabled unit="°" onChange={vi.fn()} />)
  expect(screen.getByLabelText('实测值 (°)')).toHaveProperty('disabled', true)
})
