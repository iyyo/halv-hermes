// @vitest-environment jsdom
import { useCallback, useState } from 'react'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import { balloonCandidates } from '../src/cad-balloon-candidates.ts'
import type { BalloonMode, BalloonPlan, BalloonSource } from '../src/cad-balloon-contract.ts'
import { flangeInstanceId } from '../src/cad-flange.ts'
import type { InspectionItem, InspectionPosition } from '../src/cad-inspection-contract.ts'
import { measurementDesignOf, measurementRequest } from '../src/cad-measurement-contract.ts'
import type { BalloonDraft } from '../src/client/cad-balloon-draft.ts'
import { BalloonList } from '../src/client/cad-balloon-list.tsx'
import { BalloonWorkspace } from '../src/client/cad-balloon-workspace.tsx'
import { choose } from './cad-flange-group-controls.fixture.ts'
import { button, click, jobId, workspaceApi } from './cad-flange-workspace.fixture.ts'

const cadDrawing = workspaceApi()
const api = { cadDrawing }
const sessionId = 'balloon-measurement'
const scope = { operation: '钻孔', batch: 'B1', piece: '01' }
const parentId = randomUUID()
const onPlace = vi.fn()
const onWorkpiece = vi.fn()

function holes(count: number): InspectionItem {
  return {
    id: 'diameter', name: '通孔直径', featureId: 'holes', statement: '通孔 Ø18', nominal: 18, unit: 'mm',
    reference: false, designation: null, lowerLimit: null, upperLimit: null, toleranceSource: null,
    source: { path: 'flange.recipe.holeDiameter', original: null, status: '已确认' },
    review: '待工程复核', views: ['端视图'], dimensionId: 'hole-dimension', readback: null,
    positions: Array.from({ length: count }, (_, index): InspectionPosition => {
      const holeId = flangeInstanceId(index, count)
      const angle = index * 2 * Math.PI / count
      return { id: 'diameter/' + holeId, holeId, instanceId: holeId, label: '通孔 ' + String(index + 1),
        center: [75 * Math.cos(angle), 75 * Math.sin(angle)] }
    }),
  }
}

const pitch: InspectionItem = {
  ...holes(0), id: 'pitch', name: '分度圆直径', dimensionId: 'pitch-dimension', nominal: 150, statement: '分度圆 Ø150',
  positions: [{ id: 'pitch/group', label: '孔组', instanceId: null }],
}

function source(characteristics: InspectionItem[], versionId = jobId): BalloonSource {
  return {
    parentId: versionId === jobId ? parentId : null,
    sheet: { drawingId: parentId, versionId, part: 'flange', ruleVersion: 'flange-end-view/1', characteristics },
    scene: {
      box: { left: -130, bottom: -130, right: 130, top: 130 }, radius: 5, paths: [], texts: [], obstacles: [],
      anchors: { 'hole-dimension': [75, 20], 'pitch-dimension': [0, 95] },
    },
  }
}

function List({ draft }: { draft: BalloonDraft }) {
  const [selected, setSelected] = useState<{ key: string; point?: string | undefined }>({ key: draft.candidates[0]?.key ?? '' })
  const select = useCallback((key: string, point?: string) => { setSelected({ key, point }) }, [])
  return <BalloonList api={api} sessionId={sessionId} jobId={jobId} draft={draft} selected={selected.key}
    pointId={selected.point} onSelect={select} editable dirty={false} onPlace={onPlace} onWorkpiece={onWorkpiece} />
}

function fill(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
}

async function open(input: BalloonSource, mode: BalloonMode, parent?: BalloonPlan) {
  const current = { jobId, operation: scope.operation, mode, revision: 0, rows: [] }
  const draft = { source: input, mode, current, marks: [], parentUnavailable: undefined, ...balloonCandidates(input, mode, parent) }
  cadDrawing.mockImplementation((request) => {
    const parsed = measurementRequest.parse(request)
    const { action, sessionId: _sessionId, ...data } = parsed
    if (action === 'measurement-history') return Promise.resolve({ ...data, total: 0, rows: [] })
    const item = input.sheet.characteristics.find(row => row.id === data.itemId)
    const point = item?.positions.find(row => row.id === data.positionId)
    if (!item || !point) throw new Error('实测位置不存在')
    return Promise.resolve({
      ...data, id: randomUUID(), operatorId: '12', reason: 'UNKNOWN_CALIBRATION',
      createdAt: '2026-12-27T09:00:00Z', design: measurementDesignOf(input.sheet, item, point),
    })
  })
  render(<List draft={draft} />)
  click('实测记录')
  expect(await screen.findByLabelText('工序')).toHaveProperty('readOnly', true)
  fill('批次', scope.batch)
  fill('件号', scope.piece)
  click('查看测点')
}

async function at(item: InspectionItem, index: number, number: number) {
  const point = item.positions[index]
  if (!point) throw new Error('缺少预期测点')
  const target = { sessionId, jobId, itemId: item.id, positionId: point.id, scope }
  await waitFor(() => {
    expect(cadDrawing).toHaveBeenLastCalledWith({ action: 'measurement-history', page: 1, ...target })
  })
  expect(await screen.findByLabelText('实测值 (mm)')).toHaveProperty('value', '')
  const title = String(number).padStart(2, '0') + ' ' + item.name + ' · ' + point.label + ' · 名义值 ' + String(item.nominal) + ' mm'
  expect(screen.getByText(title)).toBeDefined()
  return target
}

async function advance(item: InspectionItem, index: number, number: number, sameRow = false) {
  const target = await at(item, index, number)
  fill('量具', '三坐标')
  fill('量具编号', 'G-05')
  fill('实测值 (mm)', String(item.nominal))
  click(sameRow ? '保存并转下一测点' : '保存并转下一项')
  expect(cadDrawing).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'measurement-save', ...target }))
}

function lastPoint() {
  expect(screen.queryByRole('button', { name: /保存并转/u })).toBeNull()
  expect(screen.getByRole('button', { name: '保存' })).toBeDefined()
}

it('按组重选气泡或清单保留当前测点，切回逐孔仍可改选其他孔', async () => {
  const item = holes(4)
  cadDrawing.mockResolvedValueOnce(source([item]))
  render(<BalloonWorkspace api={api} sessionId={sessionId} jobId={jobId}
    initialItem={item.id} initialPoint={item.positions[3]?.id} />)
  click('检验气泡图')
  const position = await screen.findByRole('combobox', { name: '实测位置' })
  expect(position.textContent).toContain('通孔 4')
  click('气泡 01')
  expect(position.textContent).toContain('通孔 4')
  fireEvent.click(screen.getByRole('button', { name: /01\s+通孔直径/u }))
  expect(position.textContent).toContain('通孔 4')
  await choose('编号方式', '逐孔')
  expect(button('气泡 04').getAttribute('aria-pressed')).toBe('true')
  click('气泡 02')
  await choose('编号方式', '按组')
  expect(screen.getByRole('combobox', { name: '实测位置' }).textContent).toContain('通孔 2')
})

it('窄窗逐孔定位按可用高度放大，手动缩小一步后可回全图并再次定位', async () => {
  const item = holes(32)
  const input = source([item])
  input.scene.flange = { center: [0, 0], radius: 100 }
  input.scene.radius = 12
  cadDrawing.mockResolvedValueOnce(input)
  render(<BalloonWorkspace api={api} sessionId={sessionId} jobId={jobId}
    initialItem={item.id} initialPoint={item.positions[31]?.id} />)
  click('检验气泡图')
  const canvas = await screen.findByRole('group', { name: '检验气泡图' })
  const viewport = canvas.parentElement
  if (!viewport) throw new Error('缺少图纸滚动区')
  Object.defineProperties(viewport, { clientWidth: { value: 300 }, clientHeight: { value: 80 } })
  await choose('编号方式', '逐孔')
  expect(button('气泡 32').getAttribute('aria-pressed')).toBe('true')
  expect(canvas.getAttribute('width')).toBe('700%')
  click('缩小')
  expect(canvas.getAttribute('width')).toBe('675%')
  click('查看全图')
  expect(canvas.getAttribute('width')).toBe('100%')
  click('放大选中')
  expect(canvas.getAttribute('width')).toBe('700%')
})

it('四孔改八孔按继承的气泡号推进，经过分度圆后再测新增孔，末泡停止', async () => {
  const original = balloonCandidates(source([holes(4), pitch], parentId), 'hole')
  const parent: BalloonPlan = {
    jobId: parentId, operation: scope.operation, mode: 'hole', revision: 1,
    rows: original.candidates.map(({ key, number, signature }) => ({
      key, number, signature, center: null, locked: false, retired: false,
    })),
  }
  const eight = holes(8)
  await open(source([eight, pitch]), 'hole', parent)
  await advance(eight, 0, 1)
  await advance(eight, 2, 2)
  await advance(eight, 4, 3)
  await advance(eight, 6, 4)
  await advance(pitch, 0, 5)
  await advance(eight, 1, 6)
  await advance(eight, 3, 7)
  await advance(eight, 5, 8)
  await at(eight, 7, 9)
  lastPoint()
})

it('按组先逐孔，跳过无测点气泡，跨视图重复特性只测一次', async () => {
  const pair = holes(2)
  const empty = { ...pitch, id: 'empty', positions: [] }
  await open(source([pair, empty, pitch, { ...pair, views: ['全剖视图'] }]), 'group')
  await advance(pair, 0, 1, true)
  await advance(pair, 1, 1)
  await at(pitch, 0, 3)
  lastPoint()
})
