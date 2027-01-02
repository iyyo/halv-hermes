import { fireEvent, render, screen, within } from '@testing-library/react'
import { expect } from 'vitest'
import { balloonCandidates } from '../src/cad-balloon-candidates.ts'
import { balloonRequest, type BalloonPlan, type BalloonSource } from '../src/cad-balloon-contract.ts'
import type { InspectionItem } from '../src/cad-inspection-contract.ts'
import { BalloonWorkspace } from '../src/client/cad-balloon-workspace.tsx'
import { FlangeWorkspace } from '../src/client/cad-flange-workspace.tsx'
import { click, first, jobId, workspaceApi } from './cad-flange-workspace.fixture.ts'

export const cadDrawing = workspaceApi()
export const sessionId = 'balloon-flange'
export const target = { jobId, operation: '精车', mode: 'group' as const }

function diameter(featureId: string, name: string, nominal: number): InspectionItem {
  const id = jobId + '/' + featureId
  return {
    id, name, featureId, statement: name + ' Ø' + String(nominal), nominal, unit: 'mm',
    reference: false, designation: null, lowerLimit: null, upperLimit: null, toleranceSource: null,
    source: { path: 'flange.recipe.' + featureId + 'Diameter', original: null, status: '已确认' },
    review: '待工程复核', views: ['端视图'], dimensionId: featureId + '-dimension', readback: null,
    positions: [{ id: id + '/1', instanceId: null, label: name }],
  }
}

const outer = diameter('outer', '外径', 200)
export const source: BalloonSource = {
  parentId: null,
  sheet: {
    drawingId: jobId, versionId: jobId, part: 'flange', ruleVersion: 'flange-end-view/1',
    characteristics: [outer, diameter('bore', '内孔直径', 100)],
  },
  scene: {
    box: { left: -130, bottom: -130, right: 130, top: 130 }, radius: 5, paths: [], texts: [], obstacles: [],
    anchors: { 'outer-dimension': [0, 70], 'bore-dimension': [0, -70] },
  },
}
export const current: BalloonPlan = {
  ...target, revision: 2,
  rows: balloonCandidates(source, target.mode).candidates.map(({ key, number, signature }) => ({
    key, number, signature, center: [25, number === 1 ? 70 : -70], locked: false, retired: false,
  })),
}
const api = {
  async cadDrawing(request: unknown) {
    if (request && typeof request === 'object' && 'action' in request) {
      if (request.action === 'rating-read') return { drawingId: jobId, rating: null }
      if (request.action === 'inspection-read') return source.sheet
    }
    return cadDrawing(request)
  },
}

export function operation(value: string) {
  fireEvent.change(screen.getByLabelText('工序'), { target: { value } })
  click('载入工序')
}

/**
 * @param entry 返回图纸的用例从法兰页进入，其他用例直接使用相同的气泡工作区入口。
 * @returns 仅在气泡弹窗内按名称查找按钮，避免反复遍历底层图纸。
 */
export async function open(entry: 'drawing' | 'balloon' = 'balloon') {
  cadDrawing.mockResolvedValueOnce(source).mockResolvedValueOnce({ current, parent: null })
  if (entry === 'drawing') {
    render(<FlangeWorkspace api={api} sessionId={sessionId} initial={first} versions={[first]} />)
    click('查看图纸')
    fireEvent.click(await screen.findByRole('tab', { name: '检验特性' }))
  } else {
    render(<BalloonWorkspace api={api} sessionId={sessionId} jobId={jobId}
      initialItem={outer.id} initialPoint={outer.positions[0]?.id} />)
  }
  fireEvent.click(await screen.findByRole('button', { name: '检验气泡图' }))
  const editor = within(await screen.findByRole('dialog', { name: '检验气泡图' }))
  const control = (name: string) => editor.getByRole('button', { name })
  await editor.findByLabelText('工序')
  expect(cadDrawing).toHaveBeenCalledExactlyOnceWith({ action: 'balloon-source', sessionId, jobId })
  expect(editor.queryByRole('button', { name: '锁定位置' })).toBeNull()
  operation('  精车  ')
  await editor.findByText('精车 · 修订 2')
  expect(cadDrawing).toHaveBeenLastCalledWith({ action: 'balloon-read', sessionId, ...target })
  expect(control('保存草稿')).toHaveProperty('disabled', true)
  return control
}

export function submission(value: unknown) {
  const request = balloonRequest.parse(value)
  if (request.action !== 'balloon-save') throw new Error('预期保存气泡草稿')
  return request
}

export function saveReceipt(request: unknown) {
  const { rows, revision } = submission(request)
  return Promise.resolve({ ...target, rows, revision: revision + 1 })
}
