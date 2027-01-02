// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { PrecisionReview } from '../src/cad-precision-contract.ts'
import { PrecisionParts } from '../src/client/cad-precision-parts.tsx'
import { choose } from './cad-flange-group-controls.fixture.ts'
import { button, click, workspaceApi } from './cad-flange-workspace.fixture.ts'

type Evidence = NonNullable<PrecisionReview['partEvidence']>
type Row = Evidence['partRows'][number]
type Leader = Evidence['leaderCandidates'][number]
const cadDrawing = workspaceApi()
const sessionId = 'assembly-review'
const jobId = 'a'.repeat(64)
const request = { action: 'precision-image', sessionId, jobId, pageId: '2' }
const image = { mediaType: 'image/png', data: 'AAAA', width: 1000, height: 1000 }
const pageName = '原图预览 · 第 2 页'
const candidate = { page: 2, status: 'candidate', needsConfirmation: true } as const
const body: Row = {
  ...candidate, serial: '1', name: '阀体', material: 'WCB', quantity: 1, evidenceFingerprint: 'b'.repeat(64),
  tokens: [
    { page: 2, text: '阀体', x: 70, y: 30, originRatio: [0.7, 0.7] },
    { page: 2, text: '1', x: 60, y: 30, originRatio: [0.6, 0.7] },
  ],
}
const stem: Row = {
  ...candidate, serial: '2', name: '阀杆', material: null, quantity: null, evidenceFingerprint: 'c'.repeat(64),
  tokens: [{ page: 2, text: '2', x: 60, y: 20, originRatio: [0.6, 0.8] }],
}
const bodyLeader: Leader = {
  ...candidate, serial: '1', evidenceFingerprint: 'd'.repeat(64),
  token: { page: 2, text: '1', x: 10, y: 80, originRatio: [0.1, 0.2] },
  textEnd: [10, 80], bend: [15, 80], arrowEnd: [30, 60], arrowOriginRatio: [0.3, 0.4],
}
const stemLeader: Leader = {
  ...candidate, serial: '2', evidenceFingerprint: 'e'.repeat(64),
  token: { page: 2, text: '2', x: 20, y: 90, originRatio: [0.2, 0.1] },
  textEnd: [20, 90], bend: [25, 90], arrowEnd: [40, 50], arrowOriginRatio: [0.4, 0.5],
}

function openParts(leaderCandidates: Leader[], partRows = [body, stem]) {
  vi.stubGlobal('dshDesktop', { cadDrawing })
  cadDrawing.mockResolvedValue(image)
  const evidence: Evidence = {
    ...candidate, evidenceFingerprint: 'f'.repeat(64), partRows, leaderCandidates, closedContours: [],
  }
  render(<PrecisionParts sessionId={sessionId} jobId={jobId} evidence={evidence} zh />)
  const title = '装配明细 · 2 项'
  expect(button(title).getAttribute('aria-expanded')).toBe('false')
  click(title)
}

function expectMarker(label: string, left: number, top: number) {
  const marker = screen.getByRole('img', { name: '当前来源位置框 · ' + label })
  expect(parseFloat(marker.style.left)).toBeCloseTo(left)
  expect(parseFloat(marker.style.top)).toBeCloseTo(top)
}

function expectRowOnly() {
  expect(screen.getByText('未找到唯一引线，请对照明细行')).toBeTruthy()
  expect(button('明细行')).toHaveProperty('disabled', false)
  for (const label of ['图上序号', '箭头落点']) {
    expect(button(label)).toHaveProperty('disabled', true)
    expect(button(label).getAttribute('aria-pressed')).toBe('false')
  }
}

it('切换明细行更新材料、数量和引线提示，查看明细时不读取原图', async () => {
  openParts([bodyLeader])
  expect(screen.getByText('PDF 第 2 页')).toBeTruthy()
  expect(screen.getByRole('combobox', { name: '部件序号' }).textContent).toContain('1 · 阀体')
  expect(screen.getByText('材料 WCB')).toBeTruthy()
  expect(screen.getByText('数量 1')).toBeTruthy()
  await choose('部件序号', '2 · 阀杆')
  expect(screen.getByText('材料 待核对')).toBeTruthy()
  expect(screen.getByText('数量 待核对')).toBeTruthy()
  expectRowOnly()
  await choose('部件序号', '1 · 阀体')
  expect(screen.getByText('引线与部件轮廓待核对')).toBeTruthy()
  expect(button('图上序号')).toHaveProperty('disabled', false)
  expect(button('箭头落点')).toHaveProperty('disabled', false)
  expect(cadDrawing).not.toHaveBeenCalled()
})

it('唯一引线按序号匹配，明细行、图上序号和箭头在同一页切换定位，再次点击收起预览', async () => {
  openParts([stemLeader, bodyLeader])
  click('明细行')
  await screen.findByRole('img', { name: pageName })
  expect(button('明细行').getAttribute('aria-pressed')).toBe('true')
  expectMarker('1 · 阀体 · 明细行', 58.5, 68)
  click('图上序号')
  expect(button('明细行').getAttribute('aria-pressed')).toBe('false')
  expect(button('图上序号').getAttribute('aria-pressed')).toBe('true')
  expectMarker('1 · 阀体 · 图上序号', 8.5, 18)
  click('箭头落点')
  expect(button('图上序号').getAttribute('aria-pressed')).toBe('false')
  expect(button('箭头落点').getAttribute('aria-pressed')).toBe('true')
  expectMarker('1 · 阀体 · 箭头落点', 28.5, 38)
  await choose('部件序号', '2 · 阀杆')
  expectMarker('2 · 阀杆 · 箭头落点', 38.5, 48)
  click('箭头落点')
  expect(button('箭头落点').getAttribute('aria-pressed')).toBe('false')
  expect(screen.queryByRole('region', { name: '原图预览' })).toBeNull()
  expect(cadDrawing).toHaveBeenCalledExactlyOnceWith(request)
})

const otherStemLeader: Leader = {
  ...stemLeader, evidenceFingerprint: '9'.repeat(64), arrowEnd: [55, 75], arrowOriginRatio: [0.55, 0.25],
}
it.each([
  { reason: '无引线', leaders: [bodyLeader] },
  { reason: '同序号多条引线', leaders: [bodyLeader, stemLeader, otherStemLeader] },
])('切换到$reason的明细行后移除旧箭头预览，仍可对照当前明细行', async ({ leaders }) => {
  openParts(leaders)
  click('箭头落点')
  await screen.findByRole('img', { name: pageName })
  expectMarker('1 · 阀体 · 箭头落点', 28.5, 38)
  await choose('部件序号', '2 · 阀杆')
  expectRowOnly()
  expect(screen.queryByRole('region', { name: '原图预览' })).toBeNull()
  click('明细行')
  await screen.findByRole('img', { name: pageName })
  expectMarker('2 · 阀杆 · 明细行', 58.5, 78)
})

it('同序号两行即使只有一条引线也只允许按各自的明细行定位', async () => {
  const sameSerial: Row = {
    ...stem, serial: '1', tokens: [{ page: 2, text: '1', x: 60, y: 20, originRatio: [0.6, 0.8] }],
  }
  openParts([bodyLeader], [body, sameSerial])
  expectRowOnly()
  click('明细行')
  await screen.findByRole('img', { name: pageName })
  expectMarker('1 · 阀体 · 明细行', 58.5, 68)
  await choose('部件序号', '1 · 阀杆')
  expectRowOnly()
  expect(screen.getByText('材料 待核对')).toBeTruthy()
  expectMarker('1 · 阀杆 · 明细行', 58.5, 78)
  expect(cadDrawing).toHaveBeenCalledExactlyOnceWith(request)
})

it('原图读取失败后重试同一页，等待期间切换明细行只显示当前部件的图上序号', async () => {
  openParts([bodyLeader, stemLeader])
  const pending = Promise.withResolvers<unknown>()
  cadDrawing.mockRejectedValueOnce(new Error('missing PDF')).mockReturnValueOnce(pending.promise)
  click('图上序号')
  expect(await screen.findByText(/无法预览原 PDF/u)).toBeTruthy()
  click('重试')
  expect(screen.getByText('正在读取原图')).toBeTruthy()
  await choose('部件序号', '2 · 阀杆')
  pending.resolve(image)
  await screen.findByRole('img', { name: pageName })
  expectMarker('2 · 阀杆 · 图上序号', 18.5, 8)
  expect(screen.queryByRole('img', { name: /阀体/u })).toBeNull()
  expect(cadDrawing.mock.calls).toEqual([[request], [request]])
})
