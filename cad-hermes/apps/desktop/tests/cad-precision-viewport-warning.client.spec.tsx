// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { projectionId, type PrecisionReview } from '../src/cad-precision-contract.ts'
import { PrecisionInspection, type InspectionOperation } from '../src/client/cad-precision-inspection.tsx'
import { PrecisionSheetPreview } from '../src/client/cad-precision-sheet-preview.tsx'
import { button, click } from './cad-flange-workspace.fixture.ts'
import { cadDrawing, first, hotspot, preview, props, review, second, secondLabel } from './cad-precision-sheet-preview.fixture.ts'
import './cad-flange-group-controls.fixture.ts'

const exportSheet = '导出气泡图与检验表'
const exportExcel = '导出 Excel 检验表'
const sheet = { ...preview, targets: [first] }

function openInspection() {
  type Match = NonNullable<PrecisionReview['viewMatches']>[number]
  const side: Match['projections'][number] = {
    insertPath: ['A0'], viewName: '侧视图', edgeHandles: ['91', '92'], axis: 'x',
  }
  const match = { insertPath: ['98'], circleHandle: '96', diameter: 8, viewName: '端视图', projections: [side] }
  const saved: PrecisionReview = {
    ...review, viewMatches: [match], viewDecisions: [{ id: projectionId(match, side), status: 'same' }],
    inspectionItems: review.inspectionItems?.slice(0, 1), inspectionNumbers: { [first.id]: first.number },
    inspectionEvidence: { links: [], paired: false, incomplete: false },
    titleEvidence: { dwg: [
      { field: 'number', value: 'FV', handle: '1' }, { field: 'revision', value: '02', handle: '2' },
    ], pdf: [] },
  }
  const run = (operation: InspectionOperation) => operation().then(() => true, () => false)
  render(<PrecisionInspection {...props} review={saved} run={run} dimensionsDirty={false} />)
  click('外图检验特性')
}

it('视口待核时保留定位，暂停拖动和导出，同版重试后恢复且保留缩放', async () => {
  const onIssues = vi.fn()
  const onPosition = vi.fn()
  const warning = '卖鱼佬视口待核，视口数量不符。'
  const pending = Promise.withResolvers<unknown>()
  cadDrawing.mockResolvedValueOnce({ ...preview, viewportWarning: warning }).mockReturnValueOnce(pending.promise)
  render(<PrecisionSheetPreview {...props} onPosition={onPosition} onIssues={onIssues} />)
  expect((await screen.findByRole('alert')).textContent).toContain(warning)
  expect(onIssues).toHaveBeenCalledExactlyOnceWith(4, preview.targets.map(target => target.id))
  expect(screen.queryByText(/拖动气泡锁定位置/u)).toBeNull()
  click('放大')
  click('定位源圆')
  fireEvent.click(hotspot(secondLabel))
  expect(props.onSelect).toHaveBeenCalledWith(second.id)
  click('重试')
  expect(document.activeElement).toBe(screen.getByRole('region', { name: '检验气泡预览' }))
  expect(await screen.findByText('正在读取气泡图')).toBeTruthy()
  expect(onIssues).toHaveBeenCalledOnce()
  await act(async () => { pending.resolve(preview); await pending.promise })
  expect(await screen.findByText('150%')).toBeTruthy()
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.getByText(/拖动气泡锁定位置/u)).toBeTruthy()
  expect(onIssues).toHaveBeenLastCalledWith(4, [])
  expect(onPosition).not.toHaveBeenCalled()
})

it('气泡预览视口待核时同时禁用图纸和 Excel，收起后保留限制，重查成功再放开', async () => {
  openInspection()
  cadDrawing.mockResolvedValueOnce({ ...sheet, viewportWarning: '视口数量不符。' }).mockResolvedValueOnce(sheet)
  click('预览气泡图')
  await screen.findByText(/视口数量不符/u)
  expect(button(exportSheet)).toHaveProperty('disabled', true)
  expect(button(exportExcel)).toHaveProperty('disabled', true)
  click('收起气泡图')
  expect(button(exportExcel)).toHaveProperty('disabled', true)
  click('预览气泡图')
  await screen.findByRole('img', { name: '检验气泡图' })
  expect(button(exportSheet)).toHaveProperty('disabled', false)
  expect(button(exportExcel)).toHaveProperty('disabled', false)
})

it.each([true, false])('读取视口期间禁止导出，清空上次导出结果（成功 %s）', async (success) => {
  openInspection()
  if (success) cadDrawing.mockResolvedValueOnce({ saved: true })
  else cadDrawing.mockRejectedValueOnce(new Error('failed'))
  click(exportExcel)
  const message = success ? /已导出 Excel/u : /导出失败/u
  await screen.findByText(message)
  const pending = Promise.withResolvers<unknown>()
  cadDrawing.mockReturnValueOnce(pending.promise)
  click('预览气泡图')
  await screen.findByText('正在读取气泡图')
  expect(screen.queryByText(message)).toBeNull()
  for (const name of [exportSheet, exportExcel]) {
    expect(button(name)).toHaveProperty('disabled', true)
    fireEvent.click(button(name))
  }
  expect(cadDrawing).toHaveBeenCalledTimes(2)
  click('收起气泡图')
  expect(button(exportExcel)).toHaveProperty('disabled', false)
  await act(async () => { pending.resolve({ ...sheet, viewportWarning: '迟到的旧警告' }); await pending.promise })
  expect(button(exportSheet)).toHaveProperty('disabled', false)
})
