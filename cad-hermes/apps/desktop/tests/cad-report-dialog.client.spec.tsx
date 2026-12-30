// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect, it } from 'vitest'
import type { BalloonPlan } from '../src/cad-balloon-contract.ts'
import { reportRequest } from '../src/cad-report-contract.ts'
import type { BalloonDraft } from '../src/client/cad-balloon-draft.ts'
import { ReportDialog } from '../src/client/cad-report-dialog.tsx'
import { click, jobId, ticketId, workspaceApi } from './cad-flange-workspace.fixture.ts'

const cadDrawing = workspaceApi()
const target = { jobId, operation: '精车', mode: 'group' as const }
const scope = { operation: target.operation, batch: 'B1', piece: '01' }
const plan: BalloonPlan = {
  ...target, revision: 2,
  rows: [{ key: 'outer', number: 1, signature: 'outer', center: [25, 70], locked: false, retired: false }],
}
const draft: BalloonDraft = {
  source: {
    parentId: null,
    sheet: {
      drawingId: jobId, versionId: jobId, part: 'flange', ruleVersion: 'flange-end-view/1', characteristics: [],
    },
    scene: {
      box: { left: -130, bottom: -130, right: 130, top: 130 }, radius: 5,
      paths: [], texts: [], obstacles: [], anchors: {},
    },
  },
  mode: plan.mode, current: plan, parentUnavailable: undefined,
  candidates: [], retired: [], issues: [], marks: plan.rows.map(row => ({ ...row, issue: null })),
}
const props = { api: { cadDrawing }, sessionId: 'reports', jobId, plan, draft, dirty: false, disabled: false, scope }

async function openReport() {
  click('导出检验表')
  await screen.findByLabelText('批次')
}

async function closeReport() {
  click('关闭')
  await waitFor(() => { expect(screen.queryByLabelText('批次')).toBeNull() })
}

function selectPiece(batch: string, piece: string) {
  fireEvent.change(screen.getByLabelText('批次'), { target: { value: batch } })
  fireEvent.change(screen.getByLabelText('件号'), { target: { value: piece } })
}

function creation(input: unknown) {
  const request = reportRequest.parse(input)
  if (request.action !== 'report-create') throw new Error('预期生成作业表')
  return request
}

function receipt(input: unknown) {
  const { batch, piece, requestId, revision } = creation(input)
  return Promise.resolve({
    ...target, batch, piece, requestId, revision, id: ticketId,
    createdAt: '2026-12-27T09:04:00Z', pointCount: 1, measuredCount: 1,
  })
}

it('失败重开保留手填工件，实测工件变化后才重新预填', async () => {
  const view = render(<ReportDialog {...props} />)
  await openReport()
  expect(screen.getByLabelText('批次')).toHaveProperty('value', 'B1')
  selectPiece('B2', '02')
  cadDrawing.mockRejectedValueOnce(new Error('回执丢失'))
  click('生成作业表')
  await screen.findByText('回执丢失')
  await closeReport()
  view.rerender(<ReportDialog {...props} scope={{ ...scope }} />)
  await openReport()
  expect(screen.getByLabelText('批次')).toHaveProperty('value', 'B2')
  expect(screen.getByLabelText('件号')).toHaveProperty('value', '02')
  await closeReport()
  view.rerender(<ReportDialog {...props} scope={{ ...scope, piece: '03' }} />)
  await openReport()
  expect(screen.getByLabelText('批次')).toHaveProperty('value', 'B1')
  expect(screen.getByLabelText('件号')).toHaveProperty('value', '03')
})

it('跨批次生成后重试沿用原请求号，确认成功后重新生成使用新号', async () => {
  render(<ReportDialog {...props} />)
  await openReport()
  cadDrawing.mockRejectedValueOnce(new Error('回执丢失')).mockImplementation(receipt)
  click('生成作业表')
  await screen.findByText('回执丢失')
  const first = creation(cadDrawing.mock.lastCall?.[0])
  selectPiece('B2', '01')
  click('生成作业表')
  await screen.findByText('作业表已生成')
  expect(creation(cadDrawing.mock.lastCall?.[0]).requestId).not.toBe(first.requestId)
  click('重新生成')
  selectPiece(' B1 ', '01')
  click('生成作业表')
  await screen.findByText('作业表已生成')
  expect(cadDrawing).toHaveBeenLastCalledWith(first)
  click('重新生成')
  click('生成作业表')
  await screen.findByText('作业表已生成')
  expect(creation(cadDrawing.mock.lastCall?.[0]).requestId).not.toBe(first.requestId)
})

it('历史标题提示全部批次和修订，查询限定在当前图版、工序和编号方式', async () => {
  render(<ReportDialog {...props} />)
  await openReport()
  cadDrawing.mockResolvedValueOnce({ rows: [], total: 0 })
  click('历史作业表')
  await screen.findByText('历史作业表 · 全部批次和修订')
  expect(screen.getByText('精车 · 按组 · 草稿')).toBeDefined()
  expect(cadDrawing).toHaveBeenLastCalledWith({
    action: 'report-history', sessionId: props.sessionId, ...target, page: 1,
  })
})
