// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { balloonCandidates } from '../src/cad-balloon-candidates.ts'
import type { BalloonCandidate, BalloonLine, BalloonPlan } from '../src/cad-balloon-contract.ts'
import { reportRequest } from '../src/cad-report-contract.ts'
import type { BalloonDraft } from '../src/client/cad-balloon-draft.ts'
import { BalloonWorkspace } from '../src/client/cad-balloon-workspace.tsx'
import { ReportDialog } from '../src/client/cad-report-dialog.tsx'
import { button, click, jobId, ticketId, workspaceApi } from './cad-flange-workspace.fixture.ts'
import './cad-flange-group-controls.fixture.ts'

const cadDrawing = workspaceApi()
const scope = { operation: '钻孔', batch: 'B1', piece: '01' }
const target = { jobId, operation: scope.operation, mode: 'group' as const }

function candidate(number: number, change: BalloonCandidate['change'], points = 1): BalloonCandidate {
  const id = jobId + '/hole-' + String(number)
  const positions = Array.from({ length: points }, (_, index) => ({
    id: id + '/' + String(index), label: '通孔 ' + String(index + 1), instanceId: null,
  }))
  return {
    key: JSON.stringify([id, null]), signature: id, number, change, positions, anchor: [number, 10],
    item: {
      id, positions, name: '孔径', featureId: id, dimensionId: id + '-dimension', statement: '孔径 Ø18',
      nominal: 18, unit: 'mm', reference: false, designation: null, lowerLimit: null, upperLimit: null,
      source: { path: 'flange.recipe.holeDiameter', original: null, status: '已确认' },
      review: '待工程复核', toleranceSource: null, views: ['端视图'], readback: null,
    },
  }
}

const recheck = candidate(2, 'recheck', 4)
const same = candidate(3, 'same')
const added = candidate(105, 'new', 2)
const retired: BalloonLine = { key: 'old', number: 1, signature: 'old', center: null, locked: false, retired: true }

function report(candidates = [recheck, same, added], removed = [retired]) {
  const marks = candidates.map(({ key, number, signature, anchor }) => ({
    key, number, signature, center: anchor, locked: false, retired: false, issue: null,
  }))
  const plan: BalloonPlan = { ...target, revision: 2, rows: [...marks, ...removed] }
  const draft: BalloonDraft = {
    source: {
      parentId: ticketId,
      sheet: {
        drawingId: ticketId, versionId: jobId, part: 'flange', ruleVersion: 'flange-end-view/1',
        characteristics: candidates.map(row => row.item),
      },
      scene: {
        box: { left: -200, bottom: -200, right: 200, top: 200 }, radius: 5,
        paths: [], texts: [], obstacles: [], anchors: {},
      },
    },
    mode: plan.mode, current: plan, parentUnavailable: undefined, candidates, retired: removed, issues: [], marks,
  }
  return { api: { cadDrawing }, sessionId: 'reports', jobId, plan, draft, dirty: false, disabled: false, scope }
}

async function open() {
  click('导出检验表')
  await screen.findByLabelText('批次')
}

async function closed() {
  await waitFor(() => { expect(screen.queryByLabelText('批次')).toBeNull() })
}

it('按活动气泡汇总测点，定位新增和待复验号后保留工件及图上焦点，普通关闭恢复入口焦点', async () => {
  const locate = vi.fn<(key: string) => void>()
  const view = render(<>
    <svg><g tabIndex={0} aria-label="图上气泡" /></svg>
    <ReportDialog {...report()} onLocate={locate} />
  </>)
  const mark = view.container.querySelector('g')
  locate.mockImplementation(() => { mark?.focus() })
  const trigger = button('导出检验表')
  await open()
  expect(screen.getByText('本次导出 · 3 个气泡 · 7 个测点')).toBeDefined()
  expect(within(screen.getByRole('region', { name: '新增气泡' })).getByText('1 个气泡 · 2 个测点')).toBeDefined()
  expect(within(screen.getByRole('region', { name: '待复验气泡' })).getByText('1 个气泡 · 4 个测点')).toBeDefined()
  const removed = within(screen.getByRole('region', { name: '已停用气泡' }))
  expect(removed.getByText('1 个气泡 · 不计入本表')).toBeDefined()
  expect(removed.getByText('01')).toBeDefined()
  expect(removed.queryByRole('button')).toBeNull()
  expect(screen.queryByText('03')).toBeNull()
  fireEvent.change(screen.getByLabelText('批次'), { target: { value: 'B2' } })
  fireEvent.change(screen.getByLabelText('件号'), { target: { value: '08' } })
  for (const [label, row] of [['定位新增气泡 105', added], ['定位待复验气泡 02', recheck]] as const) {
    button(label).focus()
    click(label)
    await closed()
    expect(locate).toHaveBeenLastCalledWith(row.key)
    expect(document.activeElement).toBe(mark)
    await open()
    expect(screen.getByLabelText('批次')).toHaveProperty('value', 'B2')
    expect(screen.getByLabelText('件号')).toHaveProperty('value', '08')
  }
  click('关闭')
  await closed()
  expect(document.activeElement).toBe(trigger)
  expect(locate).toHaveBeenCalledTimes(2)
  expect(cadDrawing).not.toHaveBeenCalled()
})

it('从已保存工序的导出表单返回工作区，焦点随选中的 SVG 编号切换', async () => {
  const { draft: { source }, api, sessionId } = report([recheck, added], [])
  source.scene.anchors = { [recheck.item.dimensionId]: [0, 70], [added.item.dimensionId]: [0, -70] }
  const rows = balloonCandidates(source, target.mode).candidates.map(({ key, number, signature }): BalloonLine => ({
    key, number, signature, center: [25, number === 1 ? 70 : -70], locked: false, retired: false,
  }))
  const current = { ...target, revision: 2, rows }
  const parent = { ...target, jobId: ticketId, revision: 1, rows: rows.slice(0, 1).map(row => ({ ...row, signature: 'old' })) }
  cadDrawing.mockResolvedValueOnce(source).mockResolvedValueOnce({ current, parent })
  render(<BalloonWorkspace api={api} sessionId={sessionId} jobId={jobId}
    initialItem={recheck.item.id} initialPoint={undefined} />)
  fireEvent.click(screen.getByText('检验气泡图'))
  fireEvent.change(await screen.findByLabelText('工序'), { target: { value: target.operation } })
  fireEvent.click(screen.getByText('载入工序'))
  await screen.findByText('钻孔 · 修订 2')
  const trigger = screen.getByText('导出检验表')
  for (const [label, number] of [['新增', '02'], ['待复验', '01']] as const) {
    fireEvent.click(trigger)
    fireEvent.click(await screen.findByLabelText('定位' + label + '气泡 ' + number))
    await closed()
    const mark = screen.getByLabelText('气泡 ' + number)
    await waitFor(() => { expect(document.activeElement).toBe(mark) })
    expect(mark.getAttribute('aria-pressed')).toBe('true')
  }
  expect(cadDrawing).toHaveBeenCalledTimes(2)
})

it('密集图各组独立分页，跨页定位按原始气泡键且不提交表单', async () => {
  const rows = Array.from({ length: 148 }, (_, index) => candidate(100 + index, 'new'))
  const locate = vi.fn()
  render(<ReportDialog {...report([recheck, ...rows])} onLocate={locate} />)
  await open()
  expect(screen.getByText('148 个气泡 · 148 个测点')).toBeDefined()
  expect(screen.getAllByRole('button', { name: /^定位新增气泡/u })).toHaveLength(8)
  expect(button('新增上一页')).toHaveProperty('disabled', true)
  click('新增下一页')
  expect(screen.queryByText('100')).toBeNull()
  expect(button('定位待复验气泡 02')).toBeDefined()
  click('定位新增气泡 108')
  await closed()
  expect(locate).toHaveBeenCalledExactlyOnceWith(rows[8]?.key)
  expect(cadDrawing).not.toHaveBeenCalled()
})

it('未接入定位时显示只读号，初版和未变项不标为改版', async () => {
  const view = render(<ReportDialog {...report()} />)
  await open()
  expect(screen.getByText('105')).toBeDefined()
  expect(screen.getByText('02')).toBeDefined()
  expect(screen.queryByRole('button', { name: /定位/u })).toBeNull()
  view.rerender(<ReportDialog {...report([candidate(1, 'initial'), same], [])} />)
  expect(screen.getByText('本次导出 · 2 个气泡 · 2 个测点')).toBeDefined()
  expect(screen.queryByRole('region')).toBeNull()
})

it('生成期间禁用定位，回执与旧报告只显示自身测点记录，已测满额保留复核提示', async () => {
  const locate = vi.fn()
  render(<ReportDialog {...report()} onLocate={locate} />)
  await open()
  const pending = Promise.withResolvers<unknown>()
  cadDrawing.mockReturnValueOnce(pending.promise)
  click('生成作业表')
  expect(button('定位待复验气泡 02')).toHaveProperty('disabled', true)
  click('定位新增气泡 105')
  const request = reportRequest.parse(cadDrawing.mock.lastCall?.[0])
  if (request.action !== 'report-create') throw new Error('预期生成作业表')
  const meta = {
    ...target, ...scope, revision: 2, requestId: request.requestId, id: ticketId,
    createdAt: '2026-12-27T09:00:00Z', pointCount: 7, measuredCount: 7,
  }
  pending.resolve(meta)
  await screen.findByText('已测 7 / 7 个测点')
  expect(screen.getByText(/复核结论另行确认/u)).toBeDefined()
  expect(screen.queryByText('待复验')).toBeNull()
  cadDrawing.mockResolvedValueOnce({ total: 1, rows: [{ ...meta, revision: 1, pointCount: 9, measuredCount: 3 }] })
  click('历史作业表')
  await screen.findByText('已测 3 / 9 个测点')
  expect(screen.getByText('修订 1')).toBeDefined()
  expect(screen.queryByText(/本次导出|新增|待复验|已停用|复核通过/u)).toBeNull()
  expect(locate).not.toHaveBeenCalled()
})
