// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { expect, it } from 'vitest'
import type { SourcePage } from '../src/cad-source-balloon-contract.ts'
import { SourceBalloonWorkspace } from '../src/client/cad-source-balloon-workspace.tsx'
import { choose } from './cad-flange-group-controls.fixture.ts'
import { button, click, workspaceApi } from './cad-flange-workspace.fixture.ts'

type Evidence = NonNullable<SourcePage['partEvidence']>
type Leader = Evidence['leaderCandidates'][number]
const cadDrawing = workspaceApi()
const file = { name: '总装图.pdf', id: 'sha256:' + 'a'.repeat(64) }
const source = { ...file, sessionId: 'assembly', page: 1 }
const title = '装配明细 · 2 项'
const bolt = '3 · 螺栓 M14X50'
const nut = '4 · 螺母 M14'
const candidate = { page: 1, status: 'candidate', needsConfirmation: true } as const

// PDF 原页 600 × 1000，原点在左下。预览图按两倍像素读取后横置。
function token(text: string, x: number, y: number): Leader['token'] {
  return { page: 1, text, x, y, originRatio: [x / 600, 1 - y / 1000] }
}

const leader: Leader = {
  ...candidate, evidenceFingerprint: 'a'.repeat(64), serial: '3', token: token('3', 120, 820),
  textEnd: [115, 830], bend: [115, 780], arrowEnd: [240, 750], arrowOriginRatio: [.4, .25],
  pathOriginRatios: [[115 / 600, .17], [115 / 600, .22], [.3, .23], [.4, .25]],
}
const partEvidence: Evidence = {
  ...candidate, evidenceFingerprint: 'b'.repeat(64), closedContours: [],
  partRows: [
    { ...candidate, serial: '3', name: '螺栓 M14X50', partCode: 'B-014', material: 'A193 B7', quantity: 8,
      evidenceFingerprint: '3'.repeat(64), tokens: [
        token('3', 210, 300), token('B-014', 210, 260), token('螺栓 M14X50', 210, 200), token('A193 B7', 210, 125), token('8', 210, 70),
      ] },
    { ...candidate, serial: '4', name: '螺母 M14', material: 'A194 2H', quantity: null,
      evidenceFingerprint: '4'.repeat(64), tokens: [
        token('4', 180, 300), token('螺母 M14', 180, 200), token('A194 2H', 180, 125),
      ] },
  ],
  leaderCandidates: [leader],
  sharedLeaderCandidates: [{
    ...candidate, evidenceFingerprint: 'c'.repeat(64), serial: '4', token: token('4', 150, 820),
    textEnd: [145, 830], bend: [145, 780], joinPoint: leader.bend,
    pathOriginRatios: [[145 / 600, .17], [145 / 600, .22], [115 / 600, .22]],
    sharedWithSerial: '3', leaderFingerprint: leader.evidenceFingerprint,
  }],
}

const inspected = {
  serial: 3, x: .3, y: .4, text: 'Ø80', original: 'Ø80', checked: true,
  inspection: { name: '直径', point: '内孔', count: 1, unit: 'mm', lowerLimit: '80.00', toleranceSource: '检验卡' },
} as const
const editable = { serial: 4, x: .7, y: .6, text: 'L 280', original: 'L 280', checked: false }
const sheet: SourcePage = {
  image: { width: 1200, height: 2000, data: 'iVBORw0KGgoAAA==' }, method: 'text', sideways: true,
  page: 1, pages: 1, revision: 3, incomplete: false, marks: [inspected, editable], partEvidence,
}

async function openSheet() {
  cadDrawing.mockResolvedValueOnce(sheet)
  render(<SourceBalloonWorkspace sessionId={source.sessionId} api={{ cadDrawing }} upload={file} choices={[]} />)
  click('生成气泡图')
  await screen.findByText('尺寸清单 · 2')
  expect(button('保存草稿')).toHaveProperty('disabled', true)
}

async function backToBalloons() {
  click('返回气泡')
  await waitFor(() => { expect(screen.queryByRole('dialog', { name: title })).toBeNull() })
  expect(screen.getByText('尺寸清单 · 2')).toBeTruthy()
  expect(screen.getByText(/已核对 1 项 · 1 个测点/u)).toBeTruthy()
  expect(cadDrawing).toHaveBeenCalledExactlyOnceWith({ action: 'source-balloon-read', ...source })
}

function expectFrame(label: string, left: number, right: number, y: number) {
  const marker = screen.getByRole('img', { name: label })
  const rect = marker.querySelector('rect[data-reading-focus]')
  expect.assert(rect)
  const x = Number(rect.getAttribute('x'))
  const top = Number(rect.getAttribute('y'))
  const width = Number(rect.getAttribute('width'))
  const height = Number(rect.getAttribute('height'))
  expect(x).toBeLessThanOrEqual(left)
  expect(x + width).toBeGreaterThanOrEqual(right)
  expect(top).toBeLessThanOrEqual(y)
  expect(top + height).toBeGreaterThanOrEqual(y)
  // 两个序号和两条明细行在横置图上分别相距 60 像素。
  expect(height).toBeLessThan(60)
}

function expectArrow(label: string) {
  const circle = screen.getByRole('img', { name: label }).querySelector('circle[data-reading-focus]')
  expect.assert(circle)
  expect(Number(circle.getAttribute('cx'))).toBeCloseTo(500)
  expect(Number(circle.getAttribute('cy'))).toBeCloseTo(720)
  return circle
}

function expectZoomOnArrow(paper: HTMLElement, circle: Element) {
  const viewport = paper.parentElement
  expect.assert(viewport)
  // jsdom 没有 SVG 布局。只为当前纸面提供等比例视口和箭头的屏幕边界。
  Object.defineProperties(viewport, { clientWidth: { value: 500 }, clientHeight: { value: 300 } })
  const scale = () => parseFloat(paper.getAttribute('width') ?? '') / 100 * 500 / 2000
  Object.assign(paper, { getScreenCTM: () => ({ a: scale(), d: scale(), e: 0, f: 0 }) })
  Object.assign(circle, { getBoundingClientRect() {
    const radius = Number(circle.getAttribute('r')) * scale()
    const x = Number(circle.getAttribute('cx')) * scale() - viewport.scrollLeft
    const y = Number(circle.getAttribute('cy')) * scale() - viewport.scrollTop
    return new DOMRect(x - radius, y - radius, 2 * radius, 2 * radius)
  } })
  click('查看全图')
  expect(paper.getAttribute('width')).toBe('100%')
  click('放大选中')
  expect(scale()).toBeGreaterThan(.25)
  expect(viewport.scrollLeft + 250).toBeCloseTo(500 * scale())
  expect(viewport.scrollTop + 150).toBeCloseTo(720 * scale())
}

it('横置外图分别定位明细和序号，4 号沿用 3 号箭头，返回后同号检验行保持已保存', async () => {
  await openSheet()
  click(title)
  const dialog = await screen.findByRole('dialog', { name: title })
  const paper = within(dialog).getByRole('group', { name: '装配明细原图' })
  expect(paper.getAttribute('viewBox')).toBe('0 0 2000 1200')
  expect(paper.querySelector('image')?.getAttribute('transform')).toBe('translate(0 1200) rotate(-90)')
  expect(screen.getByRole('combobox', { name: '部件序号' }).textContent).toContain(bolt)
  expect(screen.getByText('数量 8')).toBeTruthy()
  expect(screen.getByText('代号 B-014')).toBeTruthy()
  expectFrame(bolt + ' · 明细行', 1400, 1860, 780)
  click('图上序号')
  expectFrame(bolt + ' · 图上序号', 360, 360, 960)
  click('箭头落点')
  expectArrow(bolt + ' · 箭头落点')

  click('定位缺失数量 · 1')
  expect(button('定位缺失数量 · 1')).toHaveProperty('disabled', true)
  expect(screen.queryByText('代号 B-014')).toBeNull()
  expectFrame(nut + ' · 明细行', 1400, 1860, 840)
  await choose('部件序号', bolt)
  await choose('部件序号', nut)
  expect(screen.getByText('数量 待核对')).toBeTruthy()
  expect(screen.getByText(/与 3 号共用引线/u)).toBeTruthy()
  expect(within(dialog).queryByRole('button', { name: '箭头落点' })).toBeNull()
  click('明细行')
  expectFrame(nut + ' · 明细行', 1400, 1750, 840)
  click('图上序号')
  expectFrame(nut + ' · 图上序号', 360, 360, 900)
  click('共用箭头')
  expect(button('共用箭头').getAttribute('aria-pressed')).toBe('true')
  const arrow = expectArrow(nut + ' · 共用箭头')
  const points = paper.querySelector('polyline')?.getAttribute('points')?.split(' ').map(pair => pair.split(',').map(Number))
  expect(points?.map(point => point.map(Math.round))).toEqual([[340, 910], [440, 910], [440, 970], [460, 840], [500, 720]])
  expectZoomOnArrow(paper, arrow)
  await backToBalloons()
  expect(button('气泡 03 Ø80').getAttribute('aria-pressed')).toBe('true')
  expect(button('测点 · 1')).toBeTruthy()
  expect(button('保存草稿')).toHaveProperty('disabled', true)
  click('返回图纸')
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
})

it('查看装配明细保留未保存读数，保存仅提交原检验行和本次尺寸修改', async () => {
  await openSheet()
  click('气泡 04 L 280')
  const reading = '气泡 04 · 尺寸读数'
  fireEvent.change(screen.getByLabelText(reading), { target: { value: 'L 281' } })
  expect(screen.getByText('有未保存的修改')).toBeTruthy()
  click(title)
  await screen.findByRole('dialog', { name: title })
  click('下一项')
  click('共用箭头')
  await backToBalloons()
  expect(screen.getByLabelText(reading)).toHaveProperty('value', 'L 281')
  expect(button('保存草稿')).toHaveProperty('disabled', false)
  const marks = [inspected, { ...editable, text: 'L 281' }]
  cadDrawing.mockResolvedValueOnce({ revision: 4, marks })
  click('保存草稿')
  await screen.findByText('草稿已保存')
  expect(cadDrawing).toHaveBeenLastCalledWith({ action: 'source-balloon-save', ...source, marks, revision: 3 })
})

it('密排 DWG 只框选中行，整表无数量时不逐行提示跳转', async () => {
  const partRows = Array.from({ length: 14 }, (_, index) => {
    const serial = String(index + 1)
    const y = 500 + index * 6
    return { ...candidate, serial, name: '阀件', material: 'WCB', quantity: null,
      evidenceFingerprint: index.toString(16).repeat(64),
      tokens: [token(serial, 400, y), token('阀件', 440, y), token('WCB', 490, y)] }
  })
  const evidence = { ...partEvidence, partRows, leaderCandidates: [], sharedLeaderCandidates: [] }
  cadDrawing.mockResolvedValueOnce({ ...sheet, method: 'cad', sideways: false, partEvidence: evidence })
  render(<SourceBalloonWorkspace sessionId={source.sessionId} api={{ cadDrawing }} upload={{ ...file, name: '总装.dwg' }} choices={[]} />)
  click('生成气泡图')
  await screen.findByText('尺寸清单 · 2')
  click('装配明细 · 14 项')
  await screen.findByRole('dialog', { name: '装配明细 · 14 项' })
  await choose('部件序号', '8 · 阀件')
  const frame = screen.getByRole('img', { name: '8 · 阀件 · 明细行' }).querySelector('rect')
  expect.assert(frame)
  const height = Number(frame.getAttribute('height'))
  expect(height).toBeLessThan(12)
  expect(Number(frame.getAttribute('y')) + height / 2).toBeCloseTo(916)
  expect(screen.queryByRole('button', { name: /定位缺失数量/u })).toBeNull()
})
