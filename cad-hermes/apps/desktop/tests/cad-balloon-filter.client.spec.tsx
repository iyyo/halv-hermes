// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect, it } from 'vitest'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import { balloonCandidates } from '../src/cad-balloon-candidates.ts'
import type { BalloonLine, BalloonPlan, BalloonSource } from '../src/cad-balloon-contract.ts'
import type { InspectionItem } from '../src/cad-inspection-contract.ts'
import { measurementDesignOf, measurementRequest } from '../src/cad-measurement-contract.ts'
import { BalloonWorkspace } from '../src/client/cad-balloon-workspace.tsx'
import { cadDrawing, operation, sessionId, target } from './cad-balloon-workspace.fixture.tsx'
import { button, click, jobId } from './cad-flange-workspace.fixture.ts'
import './cad-flange-group-controls.fixture.ts'

function item(id: string, name: string, nominal: number, count = 1): InspectionItem {
  return {
    id, name, nominal, featureId: id, dimensionId: id, statement: name + ' Ø' + String(nominal), unit: 'mm',
    reference: false, designation: null, lowerLimit: null, upperLimit: null, toleranceSource: null,
    source: { path: 'flange.recipe.' + id, original: null, status: '已确认' },
    review: '待工程复核', views: ['端视图'], readback: null,
    positions: Array.from({ length: count }, (_, index) => ({
      id: id + '/' + String(index + 1), label: name + ' ' + String(index + 1), instanceId: null,
    })),
  }
}

const parentId = randomUUID()
const characteristics = [
  item('outer', '外径', 200), item('hole', '通孔直径', 18, 2), item('bore', '内孔直径', 100),
  item('pitch', '分度圆直径', 150), item('recess', '沉孔直径', 30), item('depth', '沉孔深度', 8),
]
const source: BalloonSource = {
  parentId,
  sheet: { drawingId: parentId, versionId: jobId, part: 'flange', ruleVersion: 'flange-section/1', characteristics },
  scene: {
    box: { left: -130, bottom: -130, right: 130, top: 130 }, radius: 5, paths: [], texts: [], obstacles: [],
    anchors: { outer: [0, 90], hole: [0, 60], bore: [0, 30], pitch: [0, 0], recess: [0, -60], depth: [0, -90] },
  },
}

const retired: BalloonLine = { key: 'old', number: 5, signature: 'old', center: null, locked: false, retired: true }
const rows = balloonCandidates(source, target.mode).candidates.map(({ key, signature, number }): BalloonLine => {
  const inherited = number > 4 ? number + 1 : number
  return {
    key, signature, number: inherited, locked: number === 2, retired: false,
    center: [number === 4 ? 0 : 25, 120 - inherited * 30],
  }
})
const current: BalloonPlan = { ...target, revision: 2, rows: [...rows, retired] }
const parent: BalloonPlan = {
  ...target, jobId: parentId, revision: 1,
  rows: [...rows.slice(0, 4).map((row) => {
    if (row.number === 2 || row.number === 4) return { ...row, signature: 'previous' }
    return row
  }), { ...retired, retired: false }],
}

async function open() {
  cadDrawing.mockResolvedValueOnce(source).mockResolvedValueOnce({ current, parent })
  render(<BalloonWorkspace api={{ cadDrawing }} sessionId={sessionId} jobId={jobId}
    initialItem="outer" initialPoint="outer/1" />)
  click('检验气泡图')
  await screen.findByLabelText('工序')
  click('工序与清单')
  operation(target.operation)
  await screen.findByText('精车 · 修订 2')
}

function selected(number: string) {
  expect(button('气泡 ' + number).getAttribute('aria-pressed')).toBe('true')
  return screen.getByRole('button', { name: new RegExp('^' + number + '\\s', 'u'), pressed: true })
}

it('筛选按气泡数定位首项，清单和图面互选，跨范围选中时恢复全部', async () => {
  await open()
  expect(screen.getByText('检验特性 · 6')).toBeDefined()
  expect(screen.getByText('已停用 · 1')).toBeDefined()
  expect(screen.getByText('05')).toBeDefined()
  click('新增 2')
  expect(selected('06').textContent).toContain('新增')
  expect(screen.queryByRole('button', { name: /02\s+通孔直径/u })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: /07\s+沉孔深度/u }))
  selected('07')
  click('待复验 2')
  expect(selected('02').textContent).toContain('待复验')
  expect(selected('02').textContent).toContain('已锁定')
  click('气泡 04')
  expect(selected('04').textContent).toContain('待调整')
  expect(button('待复验 2').getAttribute('aria-pressed')).toBe('true')
  click('待调整 1')
  expect(selected('04').textContent).toContain('待复验')
  expect(screen.queryByRole('button', { name: /02\s+通孔直径/u })).toBeNull()
  click('气泡 01')
  selected('01')
  click('气泡 04')
  expect(button('待调整 1').getAttribute('aria-pressed')).toBe('false')
  click('新增 2')
  click('查看全部')
  selected('06')
  expect(screen.getByRole('button', { name: /01\s+外径/u })).toBeDefined()
})

it('窄窗键盘移动筛选焦点时保留选中项，激活筛选后仍展开清单', async () => {
  await open()
  const shortcut = button('新增 2')
  act(() => { shortcut.focus() })
  fireEvent.keyDown(shortcut, { key: 'ArrowRight' })
  const recheck = button('待复验 2')
  await waitFor(() => { expect(document.activeElement).toBe(recheck) })
  selected('01')
  fireEvent.click(recheck, { detail: 0 })
  selected('02')
  expect(document.activeElement).toBe(recheck)
  expect(button('收起清单').getAttribute('aria-expanded')).toBe('true')
})

it('同一气泡切换工序时清除旧筛选', async () => {
  await open()
  click('新增 2')
  cadDrawing.mockResolvedValueOnce({ current: { ...current, operation: '磨削' }, parent: { ...parent, operation: '磨削' } })
  operation('磨削')
  await screen.findByText('磨削 · 修订 2')
  expect(button('新增 2').getAttribute('aria-pressed')).toBe('false')
  expect(screen.getByRole('button', { name: /01\s+外径/u })).toBeDefined()
})

it('父版不可用时隐藏清单和选中区的改版结果，仍可处理排布问题', async () => {
  await open()
  click('待复验 2')
  cadDrawing.mockResolvedValueOnce({ current: { ...current, rows: parent.rows }, parent: null, parentUnavailable: true })
  click('重新读取')
  await screen.findByText(/上版归档不可用/u)
  expect(screen.queryAllByText(/新增|待复验|已停用/u)).toHaveLength(0)
  expect(selected('02').textContent).toContain('已锁定')
  click('待调整 1')
  selected('04')
})

function fill(name: string, value: string) {
  fireEvent.change(screen.getByLabelText(name), { target: { value } })
}

it('复验先完成同泡测点，再跳过未变项，最后一泡停止并同步定位', async () => {
  await open()
  cadDrawing.mockImplementation((request) => {
    const { action, sessionId: _session, ...data } = measurementRequest.parse(request)
    if (action === 'measurement-history') return Promise.resolve({ ...data, total: 0, rows: [] })
    const row = characteristics.find(entry => entry.id === data.itemId)
    const point = row?.positions.find(entry => entry.id === data.positionId)
    if (!row || !point) throw new Error('测点不存在')
    return Promise.resolve({
      ...data, id: randomUUID(), operatorId: '12', reason: 'UNKNOWN_CALIBRATION',
      createdAt: '2026-12-27T09:00:00Z', design: measurementDesignOf(source.sheet, row, point),
    })
  })
  click('待复验 2')
  click('实测记录')
  await screen.findByLabelText('批次')
  fill('批次', 'B1')
  fill('件号', '01')
  click('查看测点')
  for (const [positionId, action] of [['hole/1', '保存并转下一测点'], ['hole/2', '保存并转下一项']] as const) {
    await screen.findByLabelText('实测值 (mm)')
    expect(cadDrawing).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'measurement-history', positionId }))
    fill('量具', '三坐标')
    fill('量具编号', 'G-05')
    fill('实测值 (mm)', '18')
    click(action)
    expect(cadDrawing).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'measurement-save', positionId }))
    await screen.findByText(/上一测点 02/u)
  }
  await screen.findByLabelText('实测值 (mm)')
  expect(cadDrawing).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'measurement-history', positionId: 'pitch/1' }))
  expect(screen.queryByRole('button', { name: /保存并转/u })).toBeNull()
  click('关闭')
  await screen.findByRole('button', { name: '实测记录' })
  selected('04')
  expect(button('待复验 2').getAttribute('aria-pressed')).toBe('true')
})
